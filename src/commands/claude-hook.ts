import { realpathSync } from "node:fs";
import { Flags } from "@oclif/core";
import {
  findSessionForPath,
  getAgentSessions,
  isSessionBlocking,
  toRealPath,
} from "../lib/agent.js";
import { BaseCommand } from "../lib/base-command.js";
import {
  parseHookInput,
  readHookStdin,
  resolveWorktreeName,
} from "../lib/claude-hook-input.js";
import { run } from "../lib/cli.js";
import { copyEnvFilesFromRootPath } from "../lib/env.js";
import {
  DETACHED_LABEL,
  findWorktreeByTarget,
  gitCreateWorktree,
  gitFetch,
  gitFindBranchCheckout,
  gitGetAbsoluteWorktreesPath,
  gitGetLocalBranches,
  gitGetRootPath,
  gitGetWorktreeList,
  gitNukeWorktreeCmd,
  hasLiveAgent,
  losesNothingOnRemove,
  toGitReason,
} from "../lib/git.js";
import { runInstall } from "../lib/install.js";
import {
  ensurePostCreateApproved,
  getTeamConfigValue,
  loadProjectConfig,
} from "../lib/project-config.js";
import { InvalidValueError, MissingValueError } from "../lib/prompt.js";
import type { WorktreeListEntry } from "../lib/types.js";

export default class ClaudeHook extends BaseCommand {
  static override description =
    `The command behind Claude Code's WorktreeCreate and WorktreeRemove hooks: reads the hook's JSON from stdin and creates or removes a worktree.

WorktreeCreate reads "name" from stdin, plus --source from the command line.
It creates the branch "name" like \`worktree branch\` without its prompts,
issue lookup and opener, or reopens the worktree that name already has.
Stdout is the worktree's real path, one line, and empty on failure; the
spinner, the env-file report and everything else go to stderr.

WorktreeRemove reads "worktree_path" and "session_id". It removes only a
worktree git lists for this repository under <root>.worktrees/, and only
when nothing would be lost: no uncommitted or untracked changes, no commits
that exist nowhere else, no other agent session working in it (the caller's
own session does not count). Then it deletes the worktree and its branch.
Anything else is kept and the reason is on stderr, with the \`worktree remove
<branch> -f\` that discards it. Stdout is always empty.

Exit codes:
0 created, reopened, removed, or the directory was already gone
1 create: git, copy or install failed (a worktree that was made is kept and
its path named on stderr). remove: not a worktree of this repository, would
lose work, or git refused
2 bad input, a --source that is not a commit, an unapproved postCreate, or a
name taken by a branch with no worktree or a checkout elsewhere`;
  static override examples = [
    "<%= config.bin %> <%= command.id %> --source HEAD",
  ];

  static override flags = {
    source: Flags.string({
      char: "s",
      description:
        "Ref to create the worktree from (default: branch's default)",
    }),
  };

  public async run(): Promise<void> {
    const { flags } = await this.parse(ClaudeHook);
    const input = parseHookInput(await readHookStdin(process.stdin));
    if (input.event === "WorktreeRemove") {
      await this.removeWorktree(input.worktreePath, input.sessionId);
      return;
    }

    const name = input.name;
    resolveWorktreeName(name, await gitGetAbsoluteWorktreesPath());

    const existing = await this.findExistingWorktree(name);
    if (existing) {
      this.log(existing);
      return;
    }

    // One fetch, before the project file is read from origin/HEAD and before a
    // --source such as origin/x can be looked up.
    await gitFetch();
    const project = await loadProjectConfig();
    for (const warning of project.warnings) {
      this.warn(warning);
    }

    const source = await this.resolveSource(flags.source);
    try {
      await ensurePostCreateApproved({});
    } catch (error) {
      // The stock message advises `--no-install`, a flag this command does not
      // have; the settings command line cannot answer a prompt either.
      if (error instanceof MissingValueError) {
        throw new InvalidValueError(
          "This project's postCreate steps in .worktree.yml are not approved. Approve them once in a terminal with `worktree config --approve`, then retry.",
        );
      }
      throw error;
    }

    const projectPath = await gitCreateWorktree(name, source, { fetch: false });
    try {
      await copyEnvFilesFromRootPath(projectPath, {
        report: "stderr",
        copy: project.status === "loaded" ? project.config.copy : undefined,
      });
    } catch (error) {
      this.error(
        `Copying the gitignored files failed (${error instanceof Error ? error.message : String(error)}). The worktree was created at ${projectPath} and kept. Copy them there, or run \`worktree remove ${name} -f\` and re-run.`,
        { exit: 1 },
      );
    }

    const installed = await runInstall(projectPath, undefined);
    if (installed.ran && !installed.ok) {
      this.error(
        `\`${installed.command}\` failed (${installed.reason}). The worktree was created at ${projectPath} and kept. Fix the install there, or run \`worktree remove ${name} -f\` and re-run.`,
        { exit: 1 },
      );
    }

    this.log(realpathSync(projectPath));
  }

  /**
   * D5 and D6: only a worktree git lists under `<root>.worktrees/`, and only
   * when nothing would be lost. The list is gathered with the current worktree
   * kept, since the hook usually runs inside the one it removes, and git is
   * run from the main checkout, since that directory is about to go.
   */
  private async removeWorktree(
    worktreePath: string,
    sessionId: string | undefined,
  ) {
    const root = await gitGetRootPath();
    const worktrees = await gitGetWorktreeList({
      includeCurrent: true,
      includeAgents: true,
    });
    const worktree = findWorktreeByTarget(worktrees, worktreePath);
    if (!worktree) {
      this.error(
        `${worktreePath} is not a worktree of this repository under ${root}.worktrees/, so nothing was removed. Check the path Claude Code passed, or list this repository's worktrees with \`worktree list\`.`,
        { exit: 1 },
      );
    }

    // Nothing is left to delete; the record and branch are for `remove` and
    // `cleanup` to clear.
    if (!worktree.pathExists && !worktree.prunable) {
      return;
    }

    const target =
      worktree.branchName === DETACHED_LABEL
        ? worktree.path
        : worktree.branchName;
    const risks = describeRisks(worktree, sessionId);
    // The entry holds one session, and when that is the caller's own another
    // blocking one may sit behind it (D6): look again without the caller's.
    if (
      risks.length === 0 &&
      sessionId !== undefined &&
      worktree.agent?.sessionId === sessionId
    ) {
      const others = (await getAgentSessions()).filter(
        (session) => session.sessionId !== sessionId,
      );
      const other = findSessionForPath(others, await toRealPath(worktree.path));
      if (other && isSessionBlocking(other)) {
        risks.push(`another session (${other.name}) is working in it`);
      }
    }
    if (risks.length > 0) {
      this.error(
        `Kept the worktree ${target} at ${worktree.path}: ${risks.join("; ")}. Nothing was removed. If that work is not needed, run \`worktree remove ${target} -f\`.`,
        { exit: 1 },
      );
    }

    try {
      await gitNukeWorktreeCmd(worktree, { cwd: root });
    } catch (error) {
      // The removal runs `worktree remove` (or `prune`) and then `branch -D`.
      // When the branch is no longer checked out anywhere, the first step went
      // through and only the branch is left, so `worktree remove` is no answer.
      // Asked from the main checkout like the removal: in this very case the
      // process's own cwd, the worktree, is gone (#392 review). A lookup that
      // fails says nothing either way, so it keeps the old message.
      const branchFreed =
        worktree.branchName !== DETACHED_LABEL &&
        (await run("git", ["worktree", "list", "--porcelain"], {
          cwd: root,
        }).then(
          (listing) =>
            !listing
              .split("\n")
              .includes(`branch refs/heads/${worktree.branchName}`),
          () => false,
        ));
      if (branchFreed) {
        this.error(
          `Removed the worktree at ${worktree.path}, but git did not delete its branch ${worktree.branchName}: ${toGitReason(error)}. Delete it with \`git branch -D ${worktree.branchName}\`.`,
          { exit: 1 },
        );
      }
      this.error(
        `Git refused to remove the worktree ${target} at ${worktree.path}: ${toGitReason(error)}. Fix that, or run \`worktree remove ${target} -f\` to discard it.`,
        { exit: 1 },
      );
    }
  }

  /**
   * D3: a name that already has a worktree under `<root>.worktrees/` is
   * reopened — its path is the answer and nothing is copied or installed. The
   * other states of a taken name are refused with `branch`'s messages.
   */
  private async findExistingWorktree(name: string) {
    const checkout = await gitFindBranchCheckout(name);

    if (!checkout) {
      if ((await gitGetLocalBranches()).includes(name)) {
        throw new InvalidValueError(
          `Branch "${name}" already exists but has no worktree. Choose another name, or delete the branch with \`git branch -d ${name}\`.`,
        );
      }
      return undefined;
    }
    if (!checkout.inWorktreesRoot) {
      throw new InvalidValueError(
        `Branch "${name}" is already checked out at ${checkout.path}, outside the worktrees directory. Choose another name.`,
      );
    }
    if (!checkout.pathExists) {
      throw new InvalidValueError(
        `Branch "${name}" has a worktree record at ${checkout.path}, but that directory no longer exists. Run \`git worktree prune\` to clear it, then re-run.`,
      );
    }
    return realpathSync(checkout.path);
  }

  /** D2: `--source` must be a commit; without it, `branch`'s own default. */
  private async resolveSource(source: string | undefined) {
    if (source === undefined) {
      return (await getTeamConfigValue("defaultSourceBranch")) || "origin/main";
    }
    try {
      await run("git", [
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        `${source}^{commit}`,
      ]);
    } catch {
      throw new InvalidValueError(`--source "${source}" is not a commit.`);
    }
    return source;
  }
}

/** Why `losesNothingOnRemove` says no, in words; empty when it says yes. */
function describeRisks(worktree: WorktreeListEntry, sessionId?: string) {
  if (losesNothingOnRemove(worktree, sessionId)) {
    return [];
  }
  const risks: string[] = [];
  if (worktree.uncommittedChanges === undefined) {
    risks.push("its uncommitted changes could not be counted");
  } else if (worktree.uncommittedChanges > 0) {
    risks.push(
      `it has ${worktree.uncommittedChanges} uncommitted or untracked change${worktree.uncommittedChanges > 1 ? "s" : ""}`,
    );
  }
  if (worktree.ahead === undefined && !worktree.mergedInto) {
    risks.push(
      `its unpushed commits could not be counted${worktree.aheadUnknownReason ? ` (${worktree.aheadUnknownReason})` : ""}`,
    );
  } else if (worktree.ahead && !worktree.mergedInto) {
    risks.push(
      `it is ${worktree.ahead} commit${worktree.ahead > 1 ? "s" : ""} ahead of its base and not merged`,
    );
  }
  if (
    hasLiveAgent(worktree) &&
    worktree.agent &&
    worktree.agent.sessionId !== sessionId
  ) {
    risks.push(`another session (${worktree.agent.name}) is working in it`);
  }
  return risks;
}
