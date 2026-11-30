import { realpathSync } from "node:fs";
import { Flags } from "@oclif/core";
import { BaseCommand } from "../lib/base-command.js";
import {
  parseHookInput,
  readHookStdin,
  resolveWorktreeName,
} from "../lib/claude-hook-input.js";
import { run } from "../lib/cli.js";
import { copyEnvFilesFromRootPath } from "../lib/env.js";
import {
  gitCreateWorktree,
  gitFetch,
  gitFindBranchCheckout,
  gitGetAbsoluteWorktreesPath,
  gitGetLocalBranches,
} from "../lib/git.js";
import { runInstall } from "../lib/install.js";
import {
  ensurePostCreateApproved,
  getTeamConfigValue,
  loadProjectConfig,
} from "../lib/project-config.js";
import { InvalidValueError, MissingValueError } from "../lib/prompt.js";

export default class ClaudeHook extends BaseCommand {
  // D9: kept out of `worktree --help` until its docs land (Phase 4).
  static override hidden = true;
  static override description =
    `The command behind Claude Code's WorktreeCreate hook: reads the hook's JSON from stdin and creates a worktree.

WorktreeCreate reads "name" from stdin, plus --source from the command line.
It creates the branch "name" like \`worktree branch\` without its prompts,
issue lookup and opener, or reopens the worktree that name already has.
Stdout is the worktree's real path, one line, and empty on failure; the
spinner, the env-file report and everything else go to stderr.

Exit codes:
0 created, or reopened
1 git, copy or install failed (a worktree that was made is kept and its path
named on stderr)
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
    if (input.event !== "WorktreeCreate") {
      // Phase 2 adds remove; until then it is refused like an unknown event.
      throw new InvalidValueError(
        `The ${input.event} hook event is not supported yet.`,
      );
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
    await copyEnvFilesFromRootPath(projectPath, {
      report: "stderr",
      copy: project.status === "loaded" ? project.config.copy : undefined,
    });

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
