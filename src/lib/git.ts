import fs from "node:fs";
import { EOL } from "node:os";
import path from "node:path";
import Process from "cli-progress";
import {
  findSessionForPath,
  getAgentSessions,
  isSessionBlocking,
  isSessionInteractive,
  isSessionLive,
  isSessionWaiting,
  toRealPath,
} from "./agent.js";
import { run, runCapturing } from "./cli.js";
import { gitGetConfigValue } from "./config.js";
import { isNonInteractive } from "./interaction.js";
import { gatherIssueLinks } from "./issue-link.js";
import { createSpinner, isProgressEnabled } from "./progress.js";
import { askConfirm, InvalidValueError } from "./prompt.js";
import {
  createRemovalWatcher,
  measureAbsentTree,
  measureTree,
  type TreeMeasurement,
} from "./removal-progress.js";
import type {
  AgentSession,
  WorktreeAgent,
  WorktreeChurn,
  WorktreeListBaseEntry,
  WorktreeListEntry,
} from "./types.js";
import { strToNum } from "./utils.js";

async function gitCmdShowTopLevel() {
  return run("git", ["rev-parse", "--show-toplevel"]);
}

async function gitCmdGitPath() {
  return run("git", ["rev-parse", "--absolute-git-dir"]);
}

// D5: a fetch that waits on a remote's socket is bounded, and a hung one says
// which call hung. A kill leaves no exit code, so `code === null` is what
// separates it from a maxBuffer overflow; anything else passes through.
const GIT_FETCH_TIMEOUT_MS = 60_000;

async function runGitFetch(args: string[], cwd?: string) {
  try {
    return await run("git", args, {
      cwd,
      timeout: GIT_FETCH_TIMEOUT_MS,
      // Without a terminal a credential prompt can never be answered. The
      // interactive path keeps git's own default, so a human is still asked.
      env: isNonInteractive() ? { GIT_TERMINAL_PROMPT: "0" } : undefined,
    });
  } catch (error) {
    const timedOut =
      error instanceof Error &&
      "killed" in error &&
      error.killed === true &&
      "code" in error &&
      error.code === null;
    if (!timedOut) {
      throw error;
    }
    throw new Error(
      `Git: ${["git", ...args].join(" ")} did not answer within ${GIT_FETCH_TIMEOUT_MS / 1000}s.`,
      { cause: error },
    );
  }
}

export async function gitFetch() {
  return runGitFetch(["fetch", "--prune"]);
}

export async function gitGetRootPath() {
  try {
    const topLevelPath = await gitCmdShowTopLevel();
    if (!topLevelPath.includes(".worktrees/")) {
      return topLevelPath;
    }
    const gitPathResult = await gitCmdGitPath();
    // The linked worktree's git dir is `<root>/.git/worktrees/<name>`. Cut at
    // the last `/.git/`, since a parent directory such as `.github` or `.git`
    // can sit earlier in the path. A main checkout under a `.worktrees/` path
    // reaches here too, and its git dir is `<root>/.git` with nothing after.
    const gitDirIndex = gitPathResult.endsWith("/.git")
      ? gitPathResult.length - "/.git".length
      : gitPathResult.lastIndexOf("/.git/");
    return gitDirIndex === -1
      ? gitPathResult
      : gitPathResult.slice(0, gitDirIndex);
  } catch {
    throw new Error(
      `Git: Unable find the root path. Are you in a git repository?`,
    );
  }
}

function parseGetBranchesResult(result: string) {
  return result
    .split(EOL)
    .map((branch) => branch.trim())
    .filter(Boolean)
    .map((branch) => branch.replace(/^[*+]\s+/, ""))
    .filter((branch) => !branch.includes(" -> "));
}

export async function gitGetLocalBranches() {
  const res = await run("git", ["--no-pager", "branch"]);
  return parseGetBranchesResult(res);
}

// `fetch: false` is for a caller that has already fetched this run (D7).
export async function gitGetRemoteBranches({
  fetch = true,
}: {
  fetch?: boolean;
} = {}) {
  if (fetch) {
    await gitFetch();
  }
  const res = await run("git", ["--no-pager", "branch", "-r"]);
  return parseGetBranchesResult(res);
}

export async function getCurrentBranchName() {
  return await run("git", ["branch", "--show-current"]);
}

export async function gitGetAbsoluteWorktreesPath() {
  const gitRootPath = await gitGetRootPath();
  return `${gitRootPath}.worktrees`;
}

// The ref an ahead count is taken against when a worktree has no upstream to
// count against. `origin/HEAD` is the repository's own answer to "what is the
// default branch", so it is asked first; `defaultSourceBranch` answers for a
// clone made before git started recording that ref, and gitGetConfigValue (config.ts)
// already returns "" when the key is unset. An empty result means no base
// resolved — which callers must read as "not counted", never as zero. See
// UNPUSHED-COMMIT-GUARD-PLAN §3 D2, GitHub issue #63.
//
// Deliberately not the config key first: it answers a different question —
// where to branch from — so someone who sets it to `origin/develop` would
// otherwise silently change what counts as unpushed work.
export async function gitGetComparisonBase() {
  const originHead = await gitResolveOriginHead();
  if (originHead) {
    return originHead;
  }
  // Git-only: the personal key as it always was. Layering the project file in
  // would change what counts as unpushed work for a repository that sets it.
  return await gitGetConfigValue("defaultSourceBranch");
}

// `origin/HEAD` as git resolves it, for the callers that need the repository's
// own answer to "what is the default branch". "" when it is unset, or there is
// no origin at all; the caller decides what that means.
export async function gitResolveOriginHead() {
  try {
    return await run("git", [
      "symbolic-ref",
      "--short",
      "refs/remotes/origin/HEAD",
    ]);
  } catch {
    // Unset, or no origin at all: both read as "git has no answer".
    return "";
  }
}

export type GitBlob =
  | { status: "found"; content: string }
  | { status: "absent-path" }
  | { status: "absent-ref" };

// Both a path missing at a ref and a ref that does not resolve exit 128; only
// stderr tells them apart. Any other failure is thrown rather than read as an
// absence, since "the file is not there" is a conclusion the caller acts on.
const ABSENT_PATH_STDERR = /does not exist in|exists on disk, but not in/;
const ABSENT_REF_STDERR = /invalid object name|unknown revision|bad revision/;

export async function gitReadBlobAtRef(
  ref: string,
  filePath: string,
): Promise<GitBlob> {
  // Untrimmed: the caller cites line numbers in the file as committed.
  const { stdout, stderr, exitCode } = await runCapturing(
    "git",
    ["show", `${ref}:${filePath}`],
    { trim: false },
  );
  if (exitCode === 0) {
    return { status: "found", content: stdout };
  }
  if (ABSENT_PATH_STDERR.test(stderr)) {
    return { status: "absent-path" };
  }
  if (ABSENT_REF_STDERR.test(stderr)) {
    return { status: "absent-ref" };
  }
  throw new Error(`Git: git show ${ref}:${filePath} failed: ${stderr}`);
}

export async function gitHasOriginRemote() {
  const { exitCode } = await runCapturing("git", [
    "remote",
    "get-url",
    "origin",
  ]);
  return exitCode === 0;
}

export async function gitGetTopLevelPath() {
  return gitCmdShowTopLevel();
}

// The base defaults to `@{u}`, which is what every caller wanted while an
// upstream was the only thing ever counted against. It is a parameter so
// gitGetWorktreeList can pass gitGetComparisonBase()'s answer for a worktree
// that has no upstream — `@{u}` does not resolve there and run() rejects.
export async function gitGetCommitsAheadCount(
  branchPath: string | undefined,
  base = "@{u}",
  rev = "HEAD",
) {
  // An empty base is gitGetComparisonBase() saying nothing resolved, and git
  // does not refuse it: `rev-list --count ..HEAD` exits 0 and prints 0. That
  // zero is indistinguishable from a real count, which is the fabricated zero
  // D1 rejects — worse than undefined, because a predicate can be taught to
  // see a hole and cannot see a lie. Not counted stays undefined.
  if (!base) {
    return undefined;
  }
  const countStr = await run(
    "git",
    ["rev-list", "--count", `${base}..${rev}`],
    branchPath === undefined ? undefined : { cwd: branchPath },
  );
  if (countStr) {
    return strToNum(countStr);
  }
}

export async function gitGetCommitsBehindCount(
  branchPath: string,
  base = "@{u}",
) {
  // Same trap in the other direction: `rev-list --count HEAD..` is also 0 at
  // exit 0.
  if (!base) {
    return undefined;
  }
  const countStr = await run("git", ["rev-list", "--count", `HEAD..${base}`], {
    cwd: branchPath,
  });
  if (countStr) {
    return strToNum(countStr);
  }
}

export async function gitGetUncommittedChangesCount(branchPath: string) {
  const result = await run("git", ["status", "-s"], { cwd: branchPath });
  return result ? result.split(EOL).length : 0;
}

export async function gitGetLocalBranchesTracking() {
  // A space separates the two names because git-check-ref-format(1) forbids one
  // in a ref name, so the first space is always the boundary. "<-" was no such
  // boundary: a ref may contain "<". The format is one argv element, so no
  // shell quoting is involved either.
  const res = await run("git", [
    "for-each-ref",
    "--format=%(refname:short) %(upstream:short)",
    "refs/heads",
  ]);
  return res.split(EOL).map((branch) => {
    const line = branch.trim();
    const boundary = line.indexOf(" ");

    return {
      local: boundary === -1 ? line : line.slice(0, boundary),
      remote: boundary === -1 ? "" : line.slice(boundary + 1).trim(),
    };
  });
}

interface GitGetWorktreesOptions {
  includeCurrent?: boolean;
}

// What a detached worktree is listed as. Every one carries the same label, so
// it names a kind of worktree rather than one worktree. Git forbids a space in
// a ref name, so it can never collide with a real branch.
export const DETACHED_LABEL = "(detached HEAD)";

// Reads the records of `git worktree list --porcelain` (git-worktree(1)
// "Porcelain Format"): one `label value` line per attribute, a blank line after
// each record. A path is everything after the first space of its line, so lines
// are never trimmed. A record on neither a branch nor a detached HEAD, such as
// the `bare` one, has no branch to report and is dropped. `prunable` marks a
// record git can no longer use, such as a directory that lost its `.git` file
// (#368); the directory may still be on disk.
function parseWorktreeRecords(porcelain: string): Array<{
  path: string;
  branchName: string;
  prunable: boolean;
  head?: string;
}> {
  const entries: Array<{
    path: string;
    branchName: string;
    prunable: boolean;
    head?: string;
  }> = [];

  for (const record of porcelain.split("\n\n")) {
    let path: string | undefined;
    let branchName: string | undefined;
    let prunable = false;
    let head: string | undefined;

    for (const line of record.split("\n")) {
      if (line.startsWith("worktree ")) {
        path = line.slice("worktree ".length);
      } else if (line.startsWith("HEAD ")) {
        head = line.slice("HEAD ".length);
      } else if (line.startsWith("branch ")) {
        branchName = line.slice("branch ".length).replace(/^refs\/heads\//, "");
      } else if (line === "detached") {
        branchName = DETACHED_LABEL;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        prunable = true;
      }
    }

    if (path !== undefined && branchName !== undefined) {
      entries.push({ path, branchName, prunable, head });
    }
  }

  return entries;
}

export async function gitGetWorktrees({
  includeCurrent = false,
}: GitGetWorktreesOptions = {}): Promise<WorktreeListBaseEntry[]> {
  const currentBranch = await getCurrentBranchName();
  const worktreesRootPath = await gitGetAbsoluteWorktreesPath();
  const result = await run("git", ["worktree", "list", "--porcelain"]);
  // A detached HEAD has no branch to match, so `--show-current` prints nothing
  // and the current worktree is told by its path instead. Without this, the
  // worktree you are standing in is offered for removal like any other.
  const currentPath = currentBranch ? undefined : await gitCmdShowTopLevel();

  return (
    parseWorktreeRecords(result)
      .map(({ path, branchName, prunable, head }) => {
        const onDisk = fs.existsSync(path);
        // Git marks a record `prunable` both when its directory is gone and
        // when the directory is still there without its `.git` file. Only the
        // second is new here (#368): it has no usable checkout, because git
        // searches the parents of a directory with no `.git` and runs every
        // probe in the wrong repository, or none. No probe runs in it; its
        // commits are counted from the repository instead, and `remove` and
        // `cleanup` prune it, leaving the directory as is. A directory that is
        // gone keeps the verdict it always had, so it is not marked.
        const kept = prunable && onDisk;
        return {
          path,
          branchName,
          ...(kept ? { prunable: true, head } : {}),
          pathExists: !prunable && onDisk,
          isCurrent: currentBranch
            ? branchName === currentBranch
            : path === currentPath,
        };
      })
      // Filter out any branches that are not worktree branches, and also skip the current branch.
      // The trailing separator keeps a sibling such as `<root>.worktrees-old` out.
      .filter(
        ({ path, isCurrent }) =>
          path.startsWith(`${worktreesRootPath}/`) &&
          (includeCurrent || !isCurrent),
      )
  );
}

export interface BranchCheckout {
  path: string;
  pathExists: boolean;
  inWorktreesRoot: boolean;
}

// Where a branch name is already checked out, from git's own listing and never
// a path computed from the name. Unlike gitGetWorktrees it keeps the main
// checkout, anything outside `<root>.worktrees/` and the current worktree, and
// reports where the match sits instead of filtering on it. A detached record carries
// DETACHED_LABEL, which no real branch name can equal.
export async function gitFindBranchCheckout(
  branchName: string,
): Promise<BranchCheckout | undefined> {
  const worktreesRootPath = await gitGetAbsoluteWorktreesPath();
  const result = await run("git", ["worktree", "list", "--porcelain"]);

  const match = parseWorktreeRecords(result).find(
    (record) => record.branchName === branchName,
  );
  if (match === undefined) {
    return undefined;
  }

  return {
    path: match.path,
    pathExists: fs.existsSync(match.path),
    inWorktreesRoot: match.path.startsWith(`${worktreesRootPath}/`),
  };
}

// Somebody is working in this worktree — a dispatched agent or a human's own
// terminal, which D5 treats alike. Fails safe on an absent marker: an entry that
// records a session without saying whether it finished counts as live, so a
// hand-built entry and a runtime that renamed its state field both block removal
// rather than being waved through. A runtime `done` only marks a session
// finished when no process is running behind it (#73). See AGENT-MODE-PLAN §3
// D5/D6.
//
// A session that is only idle does not count (#89): it holds nothing back, and
// `cleanup` closes the pane with the worktree. `blocks` fails the same way
// `live` does, so an entry that does not say blocks.
export function hasLiveAgent(wt: WorktreeListEntry): boolean {
  return !!wt.agent && wt.agent.live !== false && wt.agent.blocks !== false;
}

// The distinction this whole feature rests on: a count of zero is not the same
// fact as a count that was never taken, and only the first one makes a worktree
// disposable. `ahead === undefined` means nobody ever asked, so it answers
// false — unknown is never safe. See UNPUSHED-COMMIT-GUARD-PLAN §3 D1, #63.
//
// Both remove-permitting clauses below close over this, so the rule exists once
// rather than being spelled out twice and drifting.
//
// **A non-zero count is not the same fact as work at risk**, which is the half
// #63 got wrong. `ahead` compares shas, and a squash merge lands a branch as
// one new commit with a new sha while a rebase rewrites every sha it touches —
// so on any repository that squash-merges its pull requests, every merged
// branch keeps reporting the commits it was merged from. `mergedInto` is the
// answer to the question `ahead` was standing in for: is what this branch
// carries already applied in the base, whatever shas it wears. Where it is,
// the worktree holds nothing that exists nowhere else, which is the only thing
// this predicate ever wanted to know.
//
// `behind` is deliberately not consulted. It is undefined for every worktree
// without an upstream (D4), so requiring it to be falsy would be trusting the
// very unknown this function refuses to trust — and being behind loses nothing
// on removal: it is staleness, not work at risk.
function carriesNoKnownWork(wt: WorktreeListEntry): boolean {
  return wt.ahead === 0 || !!wt.mergedInto;
}

export function isSafeToRemove(wt: WorktreeListEntry): boolean {
  if (!wt.pathExists && !wt.prunable) {
    // Worktree is defined but doesn't exist in the filesystem. Tested first, and
    // before the agent clause too: a directory that is already gone holds
    // nothing to lose, whoever the session listing still believes is in it.
    // A prunable record whose directory is still on disk is not let through
    // here (#368): its branch can carry commits that exist nowhere else, and
    // `branch -D` would drop them, so it answers the clauses below on the count
    // taken from the repository. A gone directory is not marked `prunable`.
    return true;
  }
  if (hasLiveAgent(wt)) {
    // Deleting a directory somebody is working in is the worst failure mode in
    // this flow, so it outranks every reason below — including uncommitted work,
    // which is the same judgement made about a smaller loss.
    return false;
  }
  if (wt.uncommittedChanges) {
    // Uncommitted work disqualifies a worktree whatever its remote looks like.
    // See CLEANUP-DATA-LOSS-PLAN §3 D2.
    return false;
  }
  if (wt.remote && !wt.remoteExists) {
    // Tracking a remote branch that no longer exists. Disposable only if
    // nothing local outlives the branch that is gone.
    return carriesNoKnownWork(wt);
  }
  if (!wt.remote) {
    // Not tracking anything. This clause used to read
    // `!wt.remote && !wt.ahead && !wt.behind`, and its last two conjuncts could
    // never be anything but true when the first one was: no remote forced
    // `remoteExists` false, which is what left both counts uncounted. It read
    // as "no remote and no work" and meant "no remote". That is the incident.
    return carriesNoKnownWork(wt);
  }
  // D4: the one clause a tracker may change. A canceled issue is the tracker's
  // opinion, not a git fact, so it counts only where every commit the branch
  // carries is on its live remote — `ahead` here is a count against `@{u}` —
  // and the remote itself reported that tip, because `fetch --prune` refreshes
  // one remote and a tracking ref on another can be stale.
  // `behind` is not consulted: commits only the remote has are not lost.
  return (
    wt.ahead === 0 &&
    wt.issue?.state === "canceled" &&
    wt.issue.remoteConfirmed === true
  );
}

/**
 * Plan #279 D6: the verdict behind Claude Code's `WorktreeRemove` hook, which
 * deletes only where nothing would be lost. Stricter than `isSafeToRemove`,
 * which is cleanup's *stale* verdict and keeps a pushed branch on a live
 * remote: here the branch is deleted with the worktree, so its commits must be
 * counted as zero ahead or be merged into the base. Unknown is never safe, for
 * the change count as for `ahead`. `git status -s` lists untracked files, so
 * the one count covers uncommitted and untracked alike.
 *
 * The caller's own session does not block: Claude Code is the one asking, from
 * inside the worktree. `hasLiveAgent` already leaves an idle session out. An
 * entry carries one session, and `findSessionForPath` may pick the caller's own
 * when another blocking one shares the worktree, so a caller that names its
 * session must look for the others itself (`claude-hook` does).
 */
export function losesNothingOnRemove(
  wt: WorktreeListEntry,
  ownSessionId?: string,
): boolean {
  if (wt.uncommittedChanges !== 0) {
    return false;
  }
  if (!carriesNoKnownWork(wt)) {
    return false;
  }
  const own =
    ownSessionId !== undefined && wt.agent?.sessionId === ownSessionId;
  return !hasLiveAgent(wt) || own;
}

interface GitGetWorktreeListOptions extends GitGetWorktreesOptions {
  includeAgents?: boolean;
  includeChurn?: boolean;
  // Reads the issue each branch is linked to and, where a key is configured,
  // its state type. Off by default: `remove` must not pay for it (D8, D11).
  includeIssues?: boolean;
  // With `includeIssues`: warn once when records exist and no key is set (D8).
  // `cleanup` leaves it off and stays silent; `list --issues` turns it on.
  warnWithoutIssueKey?: boolean;
  // Receives the one warning a failed read or lookup produces (D7).
  onIssueWarning?: (message: string) => void;
}

// The session's own name and pid, plus the liveness `cleanup` weighs and the two
// markers `list` renders — all three derived by agent.ts's predicates, so no raw
// `kind`, `state` or `status` value crosses this boundary. See AGENT-MODE-PLAN
// §4.
//
// One session, not a set: an entry carries a single `agent`, so a worktree
// holding both a human's terminal and a dispatched agent is described by
// whichever findSessionForPath picked. Naming it in the output is what keeps
// that honest — the marker describes the session it names, not the worktree.
async function toWorktreeAgent(
  sessions: AgentSession[],
  worktreePath: string,
): Promise<WorktreeAgent | undefined> {
  // Sessions carry real paths, so the worktree has to as well (F-022). Skipped
  // when there are no sessions: nothing to compare, and no filesystem call.
  const session =
    sessions.length > 0
      ? findSessionForPath(sessions, await toRealPath(worktreePath))
      : undefined;
  if (!session) {
    return undefined;
  }

  return {
    name: session.name,
    pid: session.pid,
    sessionId: session.sessionId,
    herdrAgent: session.herdrAgent,
    live: isSessionLive(session),
    blocks: isSessionBlocking(session),
    interactive: isSessionInteractive(session),
    waiting: isSessionWaiting(session),
  };
}

interface AheadCount {
  ahead?: number;
  aheadUnknownReason?: string;
  // The base `ahead` was counted against, set only when the count was taken.
  // Churn reads it so its figure describes the same commits. See
  // WORKTREE-CHURN-STATS #39 D3.
  base?: string;
}

// Where a worktree's commits are counted from. A checkout is asked from inside
// it, about its HEAD. A directory that lost its `.git` (marked `prunable`) has
// no checkout to ask from (#368), but git still holds its branch and its HEAD
// commit, so it is asked from the repository about those. A directory that is
// gone gets no probe, as it never did.
interface CommitProbe {
  cwd: string | undefined;
  rev: string;
  upstream: string;
}

function commitProbe(wt: WorktreeListBaseEntry): CommitProbe | undefined {
  if (wt.pathExists) {
    return { cwd: wt.path, rev: "HEAD", upstream: "@{u}" };
  }
  if (!wt.prunable) {
    return undefined;
  }
  if (wt.branchName !== DETACHED_LABEL) {
    return {
      cwd: undefined,
      rev: `refs/heads/${wt.branchName}`,
      upstream: `${wt.branchName}@{u}`,
    };
  }
  return wt.head
    ? { cwd: undefined, rev: wt.head, upstream: wt.head }
    : undefined;
}

// The one count that can legitimately fail to take, so every exit says which
// happened: a number, or a reason it is missing. Never a zero standing in for a
// count that was never taken — that substitution is the whole defect this
// feature exists to remove. See UNPUSHED-COMMIT-GUARD-PLAN §3 D1, issue #63.
async function countAhead(
  probe: CommitProbe | undefined,
  remoteExists: boolean,
  comparisonBase: string,
): Promise<AheadCount> {
  if (!probe) {
    // No directory to run in and no prunable record to count from (see
    // `commitProbe`). `pathExists` already carries this and the listing
    // already prints "Path does not exist", so a second detail saying the same
    // thing would only be noise. What such a worktree's verdict should be is
    // §9 Q5, left open by this plan and by CLEANUP-DATA-LOSS.
    return {};
  }

  // The upstream where the branch has one that still exists — that is the
  // count `list` has always shown, and it is the more precise question. The
  // run's comparison base is for the branch nobody ever pushed, which is
  // exactly the worktree this feature exists to stop losing.
  const base = remoteExists ? probe.upstream : comparisonBase;
  if (!base) {
    return {
      aheadUnknownReason:
        "no comparison base; set defaultSourceBranch or run git remote set-head origin --auto",
    };
  }

  try {
    return {
      ahead: await gitGetCommitsAheadCount(probe.cwd, base, probe.rev),
      base,
    };
  } catch {
    // D5: failing closed loses nothing, but failing closed *silently* makes a
    // cleanup that cannot classify anything look like a cleanup with nothing
    // to do. The reason rides the entry to whoever is reading.
    return { aheadUnknownReason: `${base} could not be resolved` };
  }
}

// A branch that has been merged can go on reporting commits ahead of the base
// forever, and `cleanup` used to read that as work at risk. The three forges
// this tool is used against all offer squash and rebase merges, and both
// rewrite shas: after a squash the branch's commits are nowhere in the base by
// identity, while every line they changed is there by content. Asking about
// identity — which is all `rev-list --count` can answer — reports such a branch
// as carrying unpushed work for as long as the worktree exists, and a
// repository that squash-merges everything gets a `cleanup` that never finds
// anything. See GitHub issue #63 §5 R2, which named this risk before it landed.
//
// So the question asked here is whether merging the branch into the base would
// change anything. `merge-tree --write-tree` performs that merge in memory, and
// when the tree it comes back with is the base's own tree, everything the
// branch carries is already in the base, however much the base moved on lines
// near it since. A squash merge is exactly that case, and so is a rebase. A
// branch that has picked up even one commit since it was merged brings a change
// the base lacks, so the merge result differs and the #63 guard is untouched:
// what it protects is a branch carrying work nobody else has, and this only
// ever speaks for work everybody has. See GitHub issue #382, which found the
// patch-equivalence answer below failing on exactly this.
//
// The merge is asked in both directions, and both have to come back with the
// base's tree. One direction is not enough where a repository configures a
// merge driver that keeps one side, such as `merge=ours` in `.gitattributes`:
// merging the branch into the base would then drop the branch's side of a file
// both changed and look like no change at all. Merged the other way round the
// branch's side is the one kept, so the result differs and the answer is no.
//
// A clean merge that does not come back with the base's tree is a confident
// no, and nothing below is asked: the merge has found content the base lacks.
// A branch squash-merged and then reverted on the base is the case that makes
// this matter — the merge would bring the change back, while `git cherry`
// still finds the squash commit's patch and would answer yes.
//
// Patch equivalence stays as the fallback only where the merge gave no answer:
// the git that predates `merge-tree --write-tree` (2.38) and a merge that
// conflicts — which is what a squash carrying its own conflict fix leaves, and
// what the base reworking the squashed lines afterwards leaves too: `commit-tree`
// builds a throwaway commit carrying the branch's *cumulative* diff — its own
// tree, parented on the merge base — and `git cherry` marks that commit `-` when
// an equivalent patch exists in the base. It is the weaker question, because a
// patch-id includes the unchanged context lines around each change, so another
// pull request touching a line next to the branch's diff makes it answer `+`
// for a branch that is fully merged. It can only fail in that direction, which
// is why it is kept rather than dropped: a `-` is still a confident yes.
//
// Every exit that is not a confident "yes" is undefined, and undefined is not
// safe. That covers unrelated histories (no merge base), a base that will not
// resolve, an unconfigured committer identity, and the timeout below.
const MERGED_PROBE_TIMEOUT_MS = 10_000;

// Whether merging the branch into the base, and the base into the branch, both
// come back with the base's own tree. `unknown` is a merge that gave no answer
// — a conflict exits 1, an old git does not know `--write-tree` — and is the
// only outcome the patch comparison is asked to settle. Never throws.
type MergeResult = "merged" | "differs" | "unknown";

async function compareMergeResult(
  at: { cwd?: string },
  base: string,
  rev: string,
): Promise<MergeResult> {
  // A clean merge prints the tree alone; a conflicted one exits non-zero and
  // rejects. The first line is taken all the same, so a format that adds lines
  // after the tree cannot turn into a mismatch that reads as anything else.
  const mergedTree = async (ours: string, theirs: string) =>
    (
      await run("git", ["merge-tree", "--write-tree", ours, theirs], {
        ...at,
        timeout: MERGED_PROBE_TIMEOUT_MS,
      })
    )
      .split("\n")[0]
      ?.trim();
  try {
    const forward = await mergedTree(base, rev);
    if (!forward) {
      return "unknown";
    }
    const baseTree = await run("git", ["rev-parse", `${base}^{tree}`], at);
    if (forward !== baseTree) {
      return "differs";
    }
    const reverse = await mergedTree(rev, base);
    if (!reverse) {
      return "unknown";
    }
    return reverse === baseTree ? "merged" : "differs";
  } catch {
    return "unknown";
  }
}

async function findMergedBase(
  probe: CommitProbe,
  base: string,
): Promise<string | undefined> {
  const at = probe.cwd === undefined ? {} : { cwd: probe.cwd };
  const merge = await compareMergeResult(at, base, probe.rev);
  if (merge === "merged") {
    return base;
  }
  if (merge === "differs") {
    return undefined;
  }
  try {
    const mergeBase = await run("git", ["merge-base", base, probe.rev], at);
    // The probe commit is a real object in the repository — one per worktree
    // per run, unreachable from any ref, collected by `git gc` like any other
    // loose object. There is no way to ask git this question without one: a
    // patch-id has to be computed from a commit, and the branch's own commits
    // are individually the wrong patches.
    const probeCommit = await run(
      "git",
      [
        "commit-tree",
        `${probe.rev}^{tree}`,
        "-p",
        mergeBase,
        "-m",
        "merged probe",
      ],
      at,
    );
    // `cherry` computes a patch-id for every commit the base has gained since
    // the merge base, so a worktree branched long ago from a busy default
    // branch can make it expensive. It runs at most once per worktree and only
    // where the answer can change a verdict, and the timeout bounds the
    // pathological case to a held-back worktree rather than a `list` that
    // appears to hang.
    const cherry = await run("git", ["cherry", base, probeCommit], {
      ...at,
      timeout: MERGED_PROBE_TIMEOUT_MS,
    });
    // One probe commit in, so one line out: `-` when the base already has an
    // equivalent patch, `+` when it does not.
    return cherry.startsWith("-") ? base : undefined;
  } catch {
    return undefined;
  }
}

// `git diff --shortstat` prints `2 files changed, 3 insertions(+), 1
// deletion(-)`, and omits a clause whose count is zero, so an absent clause is
// a taken zero. Empty output is an empty diff, also zero. The files clause is
// never omitted, so output without one is a format this does not know, and
// that is undefined rather than a zero. See #39 D4, D6.
function parseShortstat(output: string): WorktreeChurn | undefined {
  if (output === "") {
    return { files: 0, insertions: 0, deletions: 0 };
  }
  const files = /(\d+) files? changed/.exec(output);
  if (!files) {
    return undefined;
  }
  const count = (pattern: RegExp) => Number(pattern.exec(output)?.[1] ?? 0);
  return {
    files: Number(files[1]),
    insertions: count(/(\d+) insertions?\(\+\)/),
    deletions: count(/(\d+) deletions?\(-\)/),
  };
}

// What the branch's commits changed against `base`: one three-dot diff, so git
// finds the merge base itself. Committed work only — uncommitted edits are
// already counted beside it. `--end-of-options` because `base` can come from
// user config (`defaultSourceBranch`) and must not be read as a flag. Every
// failure is undefined, never a zero: the figure was not taken. Bounded for the
// same reason the merged probe is. See #39 D2, D9, §5 R2-R3.
export async function gitGetChurn(
  worktreePath: string,
  base: string,
): Promise<WorktreeChurn | undefined> {
  try {
    const output = await run(
      "git",
      ["diff", "--shortstat", "--end-of-options", `${base}...HEAD`],
      { cwd: worktreePath, timeout: MERGED_PROBE_TIMEOUT_MS },
    );
    return parseShortstat(output);
  } catch {
    return undefined;
  }
}

export async function gitGetWorktreeList({
  includeCurrent = false,
  includeAgents = false,
  includeChurn = false,
  includeIssues = false,
  warnWithoutIssueKey = false,
  onIssueWarning = () => {},
}: GitGetWorktreeListOptions = {}) {
  const remoteBranches = await gitGetRemoteBranches();
  const tracking = await gitGetLocalBranchesTracking();
  const result = await gitGetWorktrees({ includeCurrent });
  // One lookup for the whole run, joined in-process below, and only when a
  // caller asks for it. Both halves matter: the loop underneath is serial and
  // already spends three subprocesses per worktree, so a per-worktree session
  // call would be a fourth, and a caller that never renders agents must not pay
  // for the one. See AGENT-MODE-PLAN §3 D4 and §5 R4.
  const sessions = includeAgents ? await getAgentSessions() : [];
  // Once for the whole run, not once per worktree — the loop below is serial
  // and this gather has four callers, so a per-worktree resolution would be
  // paid four ways for an answer that cannot differ between them. Same
  // reasoning as the session lookup above. See §4.1 and §5 R1.
  const comparisonBase = await gitGetComparisonBase();
  // Once for the whole run and only on request, like the sessions above: the
  // record read, the key read, one Linear request per 50 identifiers (D6, D11)
  // and, for canceled branches only, one `ls-remote` per remote (D4). It never
  // throws. `runGitFetch` is handed in because issue-link.ts cannot import this
  // file without a cycle; it carries the same timeout and non-interactive
  // environment as `gitFetch`.
  const issues = includeIssues
    ? await gatherIssueLinks({
        lookup: true,
        warnWithoutKey: warnWithoutIssueKey,
        onWarning: onIssueWarning,
        runGit: (args) => runGitFetch(args),
      })
    : undefined;

  const worktreeList: WorktreeListEntry[] = [];

  for (const entry of result) {
    const { path, branchName, pathExists, isCurrent } = entry;
    const probe = commitProbe(entry);
    const remote = tracking.find((t) => t.local === branchName)?.remote ?? "";
    const remoteExists = !!remote && remoteBranches.includes(remote);
    // `ahead` is now counted for every worktree whose directory is there, not
    // only for those with an upstream. The old `remoteExists` guard was an
    // error-dodge — `@{u}` does not resolve without an upstream and run()
    // rejects — and leaving the count untaken is what let a branch carrying
    // unpushed commits read as empty.
    const { ahead, aheadUnknownReason, base } = await countAhead(
      probe,
      remoteExists,
      comparisonBase,
    );
    // Only where the answer can change a verdict, because it is three more
    // subprocesses in a serial loop with four callers (#63 §5 R1). A worktree
    // tracking a remote branch that still exists is removable only through
    // `isSafeToRemove`'s last clause (a canceled issue, with `ahead` 0 against
    // `@{u}`, which needs no merge probe) — and one that is not ahead of its
    // base is already disposable without anybody asking. A truthy `ahead`
    // is also what guarantees a base resolved, which is what makes
    // `comparisonBase` safe to hand over here: `countAhead` reaches the count
    // only through a base that is not empty.
    const mergedInto =
      probe && !remoteExists && ahead
        ? await findMergedBase(probe, comparisonBase)
        : undefined;
    // `behind` keeps that guard, deliberately. Against the default branch it
    // would mean "commits on main this branch does not have", non-zero for
    // almost every worktree the moment main advances — and it is a conjunct of
    // a safety clause, so cleanup would stop removing anything at all. Being
    // behind also loses nothing on removal: it is staleness, not work at risk.
    // See §3 D4.
    const behind =
      pathExists && remoteExists
        ? await gitGetCommitsBehindCount(path)
        : undefined;
    const uncommittedChanges = pathExists
      ? await gitGetUncommittedChangesCount(path)
      : 0;
    // Taken wherever a base was used, including where `ahead` is 0: a worktree
    // never probed and a probed empty one must stay distinguishable (#39 D4).
    const churn =
      includeChurn && pathExists && base
        ? await gitGetChurn(path, base)
        : undefined;

    const worktreeListEntry: WorktreeListEntry = {
      path,
      branchName,
      remote,
      remoteExists,
      ahead,
      behind,
      aheadUnknownReason,
      mergedInto,
      pathExists,
      ...(entry.prunable ? { prunable: true } : {}),
      uncommittedChanges,
      isCurrent,
      churn,
      // Empty without includeAgents, so this is undefined for every caller that
      // did not ask — no separate branch needed to keep the field off.
      agent: await toWorktreeAgent(sessions, path),
      issue: issues?.get(branchName),
    };

    worktreeList.push({
      ...worktreeListEntry,
      safeToRemove: isSafeToRemove(worktreeListEntry),
    });
  }

  return worktreeList;
}

interface GitCreateWorktreeOptions {
  isCheckout?: boolean;
  /** False when the caller has already fetched this run (D7). */
  fetch?: boolean;
}

export async function gitCreateWorktree(
  branchName: string,
  sourceBranch: string,
  { isCheckout = false, fetch = true }: GitCreateWorktreeOptions = {},
): Promise<string> {
  const spinner = createSpinner(`Creating worktree ${branchName}`).start();
  try {
    const gitRootPath = await gitGetRootPath();
    const worktreesRootPath = `../${path.basename(gitRootPath)}.worktrees`;
    const worktreePath = `${worktreesRootPath}/${branchName}`;
    const absoluteWorktreePath = `${gitRootPath}.worktrees/${branchName}`;
    // Both calls run with the root path as their cwd, so `git worktree add` gets
    // a relative worktree path. This ensures that everything stays in sync in
    // case the project is moved in the filesystem. cwd is per-call and never
    // moves this process, so there is nothing to change back afterwards.
    // Fetch the latest changes from the remote
    if (fetch) {
      await runGitFetch(["fetch"], gitRootPath);
    }
    // If checking out a remote branch, create a local tracking branch. Awaiting
    // in sequence keeps the short-circuit the `&&` chain had: a rejection here
    // is only reached once the fetch has resolved.
    //
    // `--end-of-options` because `sourceBranch` can come from config
    // (`defaultSourceBranch`, including a committed `.worktree.yml`) and may
    // start with "-", which git would otherwise read as an option (#319).
    await run(
      "git",
      [
        "worktree",
        "add",
        isCheckout ? "--track" : "--no-track",
        "-b",
        branchName,
        "--end-of-options",
        worktreePath,
        sourceBranch,
      ],
      { cwd: gitRootPath },
    );
    // Stop the spinner
    spinner.succeed();
    // Return the absolute path to the new worktree
    return absoluteWorktreePath;
  } catch (error) {
    spinner.fail(error instanceof Error ? error.message : String(error));
    throw error;
  }
}

/** The two names a worktree answers to: where it is, and what it is called. */
type WorktreeTarget = Pick<WorktreeListEntry, "branchName" | "path">;

interface GitNukeWorktreeCmdOptions {
  force?: boolean;
  /**
   * Where both git commands run. Unset, the process's own directory, which is
   * wrong for a caller standing inside the worktree it removes: the second
   * command could not start in a directory that no longer exists.
   */
  cwd?: string;
}

// Sequential awaits stand in for the `&&` chain: a rejection stops the sequence
// before the next command runs, which is what the shell operator did.
//
// `git worktree remove` is given the worktree's path, never its branch name.
// Git resolves a bare name by matching it against the trailing path components
// of every worktree, and when two end the same way (a checkout directory named
// like the branch, or branches `demo` and `x/demo`) the match is ambiguous and
// git falls back to a path relative to the cwd and fails. Only `git branch -D`
// takes the branch name, and a detached worktree has none to delete.
//
// There is no prune after a successful remove: `remove` deletes the worktree's
// own record, and a prune there would also drop the record of every other
// worktree whose directory is already gone. The next one in a cleanup run
// would then fail its `remove` with "is not a working tree" and keep its branch
// (#214). A worktree whose directory is already gone is pruned instead.
export async function gitNukeWorktreeCmd(
  { branchName, path }: WorktreeTarget,
  { force = false, cwd }: GitNukeWorktreeCmdOptions = {},
) {
  // Third argument only when given, so every other caller's call is unchanged.
  const at = cwd === undefined ? [] : [{ cwd }];
  // A directory without its `.git` file is not a working tree git can remove,
  // so it is pruned like a missing one. The directory is left where it is.
  if (fs.existsSync(path) && fs.existsSync(`${path}/.git`)) {
    await run(
      "git",
      ["worktree", "remove", path, ...(force ? ["--force"] : [])],
      ...at,
    );
  } else {
    // The directory is already gone, and an earlier prune in the same run may
    // already have dropped git's record of it, in which case `remove` refuses
    // with "is not a working tree". Pruning drops the record either way, which
    // is what frees the branch for the delete below.
    await run("git", ["worktree", "prune"], ...at);
  }
  if (branchName !== DETACHED_LABEL) {
    await run("git", ["branch", "-D", branchName], ...at);
  }
}

/**
 * Finds the worktree a `remove` argument names: by path when the argument is
 * written as one, by branch name otherwise. A path is the only thing that tells
 * detached worktrees apart — they all share one label, so a name alone can only
 * ever reach the first.
 *
 * Only path syntax is read as a path. A bare `x` resolved against the cwd could
 * land on another branch's worktree (`feature/x`, from inside `.worktrees/feature`)
 * and remove that one instead. Git refuses a branch name that starts with `/` or
 * `.`, so the two forms never overlap.
 */
export function isPathTarget(target: string): boolean {
  return (
    path.isAbsolute(target) ||
    target === "." ||
    target === ".." ||
    /^\.\.?[\\/]/.test(target)
  );
}

export function findWorktreeByTarget<T extends WorktreeTarget>(
  worktrees: T[],
  target: string,
): T | undefined {
  if (!isPathTarget(target)) {
    return worktrees.find((entry) => entry.branchName === target);
  }

  const resolved = path.resolve(target);
  // Git lists a worktree by its real path, so a target given through a symlink
  // (`/var` on macOS is `/private/var`) is compared by that one as well.
  let real = resolved;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    // A path that is gone is compared as written.
  }
  return worktrees.find(
    (entry) => entry.path === resolved || entry.path === real,
  );
}

/**
 * What git said when a command failed: its stderr on one line, or Node's own
 * message when there is none. execFile puts the captured stderr on the error.
 */
export function toGitReason(error: unknown): string {
  const stderr =
    error instanceof Error &&
    "stderr" in error &&
    typeof error.stderr === "string"
      ? error.stderr
      : "";
  const reason = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");

  return reason || (error instanceof Error ? error.message : String(error));
}

export interface WorktreeRenamePlan {
  fromBranch: string;
  toBranch: string;
  fromPath: string;
  toPath: string;
  /** Missing directories between the worktrees root and `toPath`, shallowest first. */
  parentsToCreate: string[];
}

// Two names nest when one is a path prefix of the other (`x`, `x/y`): the
// directory cannot move into or out of itself. Compared on whole components,
// so `feature/x` and `feature/xy` do not nest.
function namesNest(a: string, b: string): boolean {
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/**
 * Every refusal `worktree rename` can know about before anything changes
 * (WORKTREE-RENAME plan §4.3, D6), or the plan for the move. Local only, no
 * fetch (D9): `localBranches` comes from gitGetLocalBranches. The checks are
 * the plan's order: what the worktree is, then the name (the validator, then
 * git's own check-ref-format, D3), then what the name collides with.
 *
 * `validateName` is `isValidBranchName` (validators.ts), passed in because
 * validators.ts imports this module and a direct import would be a runtime
 * cycle, which scripts/import-cycles.test.mjs forbids.
 */
export async function gitPlanWorktreeRename(
  worktree: WorktreeListBaseEntry,
  newName: string,
  localBranches: string[],
  worktreesRoot: string,
  validateName: (name: string) => true | string,
): Promise<WorktreeRenamePlan> {
  const { path: fromPath, branchName: fromBranch } = worktree;

  if (fromBranch === DETACHED_LABEL) {
    throw new InvalidValueError(
      `The worktree at ${fromPath} is on a detached HEAD, so it has no branch to rename.`,
    );
  }
  if (worktree.pathExists === false) {
    throw new InvalidValueError(
      `The worktree directory ${fromPath} is missing. Run \`worktree remove ${fromBranch}\` instead.`,
    );
  }
  if (newName === fromBranch) {
    throw new InvalidValueError(`"${fromBranch}" already has that name.`);
  }

  const verdict = validateName(newName);
  if (verdict !== true) {
    throw new InvalidValueError(verdict);
  }
  try {
    await run("git", ["check-ref-format", "--branch", newName], {
      cwd: fromPath,
    });
  } catch (error) {
    // Only git's own refusal (exit 128, "fatal: '<name>' is not a valid branch
    // name") is a bad name; a spawn error or a timeout is not, and passes on.
    if (toGitReason(error).includes("is not a valid branch name")) {
      throw new InvalidValueError(`'${newName}' is not a valid branch name`);
    }
    throw error;
  }

  const toPath = path.resolve(worktreesRoot, newName);
  if (!toPath.startsWith(`${worktreesRoot}${path.sep}`)) {
    throw new InvalidValueError(
      `"${newName}" would put the worktree outside ${worktreesRoot}/.`,
    );
  }

  const others = localBranches.filter((branch) => branch !== fromBranch);
  if (others.includes(newName)) {
    throw new InvalidValueError(`A branch named "${newName}" already exists.`);
  }
  const clash = others.find((branch) => namesNest(branch, newName));
  if (clash) {
    throw new InvalidValueError(
      `"${newName}" clashes with the existing branch "${clash}".`,
    );
  }

  // Before the existence check: `a/b` -> `a` lands on `a/b`'s own parent.
  if (namesNest(newName, fromBranch)) {
    throw new InvalidValueError(
      `"${newName}" and "${fromBranch}" nest inside each other, so the directory cannot move between them. Rename through another name first.`,
    );
  }
  // git moves a worktree *into* an existing directory instead of refusing (§4.1).
  if (fs.existsSync(toPath)) {
    throw new InvalidValueError(`${toPath} already exists.`);
  }

  const parentsToCreate: string[] = [];
  for (
    let dir = path.dirname(toPath);
    dir !== worktreesRoot;
    dir = path.dirname(dir)
  ) {
    if (!fs.existsSync(dir)) {
      parentsToCreate.unshift(dir);
    }
  }

  return {
    fromBranch,
    toBranch: newName,
    fromPath,
    toPath,
    parentsToCreate,
  };
}

export interface WorktreeRenameResult {
  from: { branch: string; path: string };
  to: { branch: string; path: string };
  /** The branch's upstream after the rename, as git shortens it (`origin/feature/x`, `main`), or null. */
  upstream: string | null;
  /**
   * The remote the branch still tracks its old name on, or null when the
   * upstream is anything else: a local branch, another branch such as
   * `origin/main`, or none. Only this case gets a push hint, and the name is
   * git's `%(upstream:remotename)`, because a remote's name may hold a slash.
   */
  oldNameRemote: string | null;
}

// Removes directories this run created, deepest first. `rmdirSync` only ever
// removes an empty directory, so a parent that gained content in the meantime
// stays; a failure leaves an empty directory behind and is not worth masking
// the error the caller is about to report.
function removeCreatedParents(parents: string[]): void {
  for (const dir of [...parents].reverse()) {
    try {
      fs.rmdirSync(dir);
    } catch {
      // Best effort: see above.
    }
  }
}

// D10: from the old path's parent upward, remove each directory that is empty,
// and stop at the first that is not, at `<root>.worktrees` itself, or at a
// directory that cannot be removed. Never recursive.
function tidyEmptyParents(fromPath: string, worktreesRoot: string): void {
  for (
    let dir = path.dirname(fromPath);
    dir.startsWith(`${worktreesRoot}${path.sep}`);
    dir = path.dirname(dir)
  ) {
    try {
      if (fs.readdirSync(dir).length > 0) {
        return;
      }
      fs.rmdirSync(dir);
    } catch {
      // Leftover empty directories are cosmetic; the rename itself succeeded.
      return;
    }
  }
}

/**
 * Carries out a planned rename (WORKTREE-RENAME plan §4.3 step 3, D4): create
 * the missing parents, `git worktree move`, then `git branch -m`, then tidy the
 * emptied old parents and read the upstream. Local only: the remote is never
 * touched (D5), and `move -f -f` is never passed (D6).
 *
 * `repoRoot` is the main checkout, resolved by the caller before anything
 * moves (D8): every git call runs from there, because the process may be
 * standing in the directory that is about to move.
 *
 * A failed move changed nothing apart from the parents created for it, which
 * are removed again. A failed branch rename moves the worktree back and removes
 * the parents; if that fails too the error names the half-renamed state and the
 * command that finishes it. Each error carries git's reason and the original
 * error as its cause.
 */
export async function gitRenameWorktree(
  plan: WorktreeRenamePlan,
  repoRoot: string,
): Promise<WorktreeRenameResult> {
  const { fromBranch, toBranch, fromPath, toPath, parentsToCreate } = plan;
  const spinner = createSpinner(`Renaming worktree ${fromBranch}`).start();
  const git = (args: string[]) => run("git", args, { cwd: repoRoot });

  try {
    if (parentsToCreate.length > 0) {
      fs.mkdirSync(path.dirname(toPath), { recursive: true });
    }

    try {
      await git(["worktree", "move", fromPath, toPath]);
    } catch (error) {
      removeCreatedParents(parentsToCreate);
      throw new Error(`Could not rename ${fromBranch}: ${toGitReason(error)}`, {
        cause: error,
      });
    }

    try {
      await git(["branch", "-m", fromBranch, toBranch]);
    } catch (error) {
      const refused = `Could not rename the branch ${fromBranch}: ${toGitReason(error)}`;
      try {
        await git(["worktree", "move", toPath, fromPath]);
      } catch (moveBackError) {
        throw new Error(
          `${refused} and moving it back failed: ${toGitReason(moveBackError)}. The worktree is at ${toPath} on branch ${fromBranch}; finish with \`git branch -m ${fromBranch} ${toBranch}\`.`,
          { cause: error },
        );
      }
      removeCreatedParents(parentsToCreate);
      throw new Error(
        `${refused}. The worktree was moved back to ${fromPath}; nothing changed.`,
        { cause: error },
      );
    }

    tidyEmptyParents(fromPath, `${repoRoot}.worktrees`);

    // git moved `branch.<name>.*`, so the upstream is what the old name had.
    // Only a hint for the caller's output: a failure to read it must not turn
    // a finished rename into an error. The fields are `%00`-separated, as
    // issue-link's `readUpstreams` reads them; all three are empty without an
    // upstream.
    const [upstream = "", remote = "", remoteRef = ""] = (
      await git([
        "for-each-ref",
        "--format=%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)",
        `refs/heads/${toBranch}`,
      ]).catch(() => "")
    ).split("\0");
    // `.` is the remote git records for a local upstream such as `main`.
    const tracksOldName =
      remote !== "" &&
      remote !== "." &&
      remoteRef === `refs/heads/${fromBranch}`;

    return {
      from: { branch: fromBranch, path: fromPath },
      to: { branch: toBranch, path: toPath },
      upstream: upstream || null,
      oldNameRemote: tracksOldName ? remote : null,
    };
  } finally {
    // The command prints the result line; a second one from here would repeat it.
    spinner.stop();
  }
}

/**
 * Removes a worktree, or throws with git's reason for not doing so. The
 * worktree is removed by its path; the branch name only labels the messages and
 * is what `git branch -D` receives.
 *
 * The reason — a dirty tree, a locked worktree, a branch that will not delete —
 * is the one thing a caller can act on, and under `--json` the error document
 * is the only place a script can read it. A throw is also what tells a caller
 * nothing was removed, which is how a space is kept from outliving the
 * checkout it was built around. The spinner stops rather than fails, so the
 * command's own error line is the one that says so.
 */
export async function gitNukeWorktree(
  worktree: WorktreeTarget,
  { force = false }: GitNukeWorktreeCmdOptions = {},
): Promise<void> {
  const { branchName } = worktree;
  const spinner = createSpinner(`Removing worktree ${branchName}`).start();
  try {
    await gitNukeWorktreeCmd(worktree, { force });
    spinner.succeed(`Worktree ${branchName} was removed.`);
  } catch (error) {
    spinner.stop();
    throw new Error(
      `Could not remove the worktree ${branchName}: ${toGitReason(error)}`,
      { cause: error },
    );
  }
}

interface GitRemoveWorktreeOptions extends GitNukeWorktreeCmdOptions {
  /**
   * The live session the caller found in this worktree. The caller gathered
   * sessions already, once for its whole run, so this function reads the
   * session from it rather than looking them up again (#56, D5).
   */
  agent?: WorktreeAgent;
}

/**
 * Removes one worktree by branch name, answering with the entry it removed.
 *
 * `undefined` covers the two ways this ends with nothing to do: the branch was
 * not found, or the confirmation was declined. A removal git refused throws,
 * with git's reason (`gitNukeWorktree`). A caller acting on the removal —
 * closing the Herdr space built around the checkout, say — must be able to tell
 * those apart from a success, and the entry is also the only place the caller
 * can read the path back from, since this takes a branch name.
 */
export async function gitRemoveWorktree(
  branchName: string,
  { force = false, agent }: GitRemoveWorktreeOptions = {},
): Promise<WorktreeListEntry | undefined> {
  const currentBranch = await getCurrentBranchName();
  if (branchName === currentBranch) {
    throw new Error(
      `Cannot remove current worktree ${branchName}. Go to another worktree or main repository first.`,
    );
  }
  const spinner = createSpinner(
    `Gathering worktree info for ${branchName}`,
  ).start();
  const worktreeList = await gitGetWorktreeList();
  const worktree = findWorktreeByTarget(worktreeList, branchName);
  if (!worktree) {
    spinner.fail(`Worktree ${branchName} not found.`);
    return undefined;
  }
  spinner.stop();

  // Removing a worktree destroys it, so "no" is not a default to take: a
  // non-interactive run has to be told to, with `-f`.
  const removalSite = {
    value: `confirmation to remove ${branchName}`,
    flag: "-f",
  };

  // A live session is a fact about the worktree the person is about to lose,
  // so it leads whichever prompt applies and the facts below are still said.
  const agentNotice = agent
    ? `An agent session (${agent.name}) is working in this worktree. `
    : "";

  async function promptRemoval(worktree: WorktreeListEntry) {
    // A merged branch is ahead of its base by every sha it was squashed or
    // rebased out of, and warning that those commits are work at risk is the
    // mirror of the verdict bug: it teaches the reader that the warning does
    // not mean anything, which is how a real one gets waved through. Nothing on
    // such a branch exists only there, so it falls through to whichever of the
    // prompts below is actually true of it.
    if (worktree.ahead && !worktree.mergedInto) {
      return await askConfirm(
        {
          message: `${agentNotice}This branch is ${worktree.ahead} commit${worktree.ahead > 1 ? "s" : ""} ahead so you might lose some work. Are you sure you want to remove this worktree?`,
          default: false,
        },
        removalSite,
      );
    }
    // The count could not be taken, so this worktree may be carrying anything.
    // The generic prompt below would imply there is nothing to weigh, which is
    // the disclosure half of the incident: the decision and the warning failed
    // from the same undefined. Naming the reason is what lets someone check
    // before answering. See §3 D1 and D5.
    if (worktree.aheadUnknownReason) {
      return await askConfirm(
        {
          message: `${agentNotice}Unpushed commits could not be counted for this branch (${worktree.aheadUnknownReason}), so it may carry work that exists nowhere else. Are you sure you want to remove this worktree?`,
          default: false,
        },
        removalSite,
      );
    }
    if (worktree.uncommittedChanges) {
      return await askConfirm(
        {
          message: `${agentNotice}This branch has ${worktree.uncommittedChanges} uncommitted change${worktree.uncommittedChanges > 1 ? "s" : ""} so you might lose some work. Are you sure you want to remove this worktree?`,
          default: false,
        },
        removalSite,
      );
    }
    return await askConfirm(
      {
        message: `${agentNotice}Are you sure you want to remove this worktree?`,
        default: false,
      },
      removalSite,
    );
  }

  if (force || (await promptRemoval(worktree))) {
    await gitNukeWorktree(worktree, {
      // An uncountable branch is forced too. Not because the removal would
      // otherwise fail — a dirty tree already sets this through
      // `uncommittedChanges`, and `git worktree remove` does not refuse a tree
      // `git status -s` reports as clean. `force` governs only whether that
      // command tolerates state git status cannot see, and it costs nothing
      // here: gitNukeWorktreeCmd runs `git branch -D` for any branch either
      // way. The user has been told what they might be losing and said yes.
      force:
        force ||
        !!worktree.ahead ||
        !!worktree.aheadUnknownReason ||
        !!worktree.uncommittedChanges,
    });

    return worktree;
  }

  // The confirmation was declined, so nothing was touched.
  return undefined;
}

/**
 * Counts every worktree that still has a directory, behind one "Counting
 * files…" line, so the bar that follows has a total to be a percentage of. A
 * worktree whose directory is gone weighs one entry. Answers undefined when a
 * count throws: the count is best effort and must never fail the removal.
 */
async function measureWorktrees(
  worktrees: WorktreeListEntry[],
): Promise<TreeMeasurement[] | undefined> {
  const spinner = createSpinner("Counting files…").start();
  try {
    const measurements: TreeMeasurement[] = [];
    for (const wt of worktrees) {
      measurements.push(
        // A kept directory weighs one entry too: a prunable one is pruned, not
        // deleted, so walking it would draw a bar nothing ever moves (#368).
        fs.existsSync(wt.path) && fs.existsSync(`${wt.path}/.git`)
          ? await measureTree(wt.path)
          : measureAbsentTree(),
      );
    }
    return measurements;
  } catch {
    return undefined;
  } finally {
    spinner.stop();
  }
}

/**
 * Removes a set of worktrees, answering with the ones it got through.
 *
 * In an interactive terminal one bar covers the whole run. Every worktree is
 * counted before the first removal, the bar moves on entries (files and
 * directories) weighted by each worktree's own count, and while git deletes a
 * tree a 100 ms timer reads how many of its entries have vanished. If the count
 * throws, each worktree gets a "Deleting <branch> (n/m)" spinner line with no
 * percentage and the removal goes ahead. Where progress is off (a
 * non-interactive run, or a terminal with no usable width) nothing is counted
 * and nothing is drawn.
 *
 * "Got through" means `gitNukeWorktreeCmd` did not throw on it. A throw aborts
 * the loop and the entries already completed are lost with the exception
 * rather than returned; the bar, the spinner and the timer are still stopped,
 * so the cursor is not left hidden. This function's contract is only that what
 * it *returns* was really removed.
 */
export async function gitRemoveWorktreesWithProgress(
  worktrees: WorktreeListEntry[],
): Promise<WorktreeListEntry[]> {
  const showProgress = worktrees.length > 0 && isProgressEnabled();
  const measurements = showProgress
    ? await measureWorktrees(worktrees)
    : undefined;
  const count = worktrees.length;

  const bar = measurements
    ? new Process.SingleBar(
        {
          format:
            "{bar} {percentage}% \u00b7 {value}/{total} entries \u00b7 {eta_formatted} left \u00b7 {description}",
          barCompleteChar: "\u2588",
          barIncompleteChar: "\u2591",
          hideCursor: true,
        },
        Process.Presets.shades_classic,
      )
    : undefined;
  const total = (measurements ?? []).reduce(
    (sum, measurement) => sum + measurement.total,
    0,
  );

  const removed: WorktreeListEntry[] = [];
  let timer: NodeJS.Timeout | undefined;
  let spinner: ReturnType<typeof createSpinner> | undefined;

  bar?.start(total, 0, {
    description: `Deleting ${worktrees[0]?.branchName} (1/${count})`,
  });

  try {
    let finishedEntries = 0;

    for (const [index, wt] of worktrees.entries()) {
      const description = `Deleting ${wt.branchName} (${index + 1}/${count})`;
      const measurement = measurements?.[index];

      if (bar && measurement) {
        const watcher = createRemovalWatcher(measurement);
        const base = finishedEntries;
        bar.update(base, { description });
        timer = setInterval(() => {
          bar.update(Math.min(total, base + watcher.countGone()), {
            description,
          });
        }, 100);
      } else if (showProgress) {
        spinner = createSpinner(description).start();
      }

      try {
        await gitNukeWorktreeCmd(wt, { force: true });
      } finally {
        clearInterval(timer);
        timer = undefined;
        spinner?.stop();
        spinner = undefined;
      }
      removed.push(wt);

      if (bar && measurement) {
        finishedEntries += measurement.total;
        bar.update(finishedEntries, {
          description: index + 1 === count ? "Done" : description,
        });
      }
    }
  } finally {
    clearInterval(timer);
    spinner?.stop();
    bar?.stop();
  }

  return removed;
}
