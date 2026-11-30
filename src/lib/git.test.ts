import fs from "node:fs";
import os, { EOL } from "node:os";
import path from "node:path";
import { expectCommands, mockRun, mockRunCapturing } from "../test-setup.js";
import * as agent from "./agent.js";
import * as cli from "./cli.js";
import {
  DETACHED_LABEL,
  findWorktreeByTarget,
  getCurrentBranchName,
  gitCreateWorktree,
  gitFetch,
  gitFindBranchCheckout,
  gitGetAbsoluteWorktreesPath,
  gitGetChurn,
  gitGetCommitsAheadCount,
  gitGetCommitsBehindCount,
  gitGetComparisonBase,
  gitGetLocalBranches,
  gitGetLocalBranchesTracking,
  gitGetRemoteBranches,
  gitGetRootPath,
  gitGetTopLevelPath,
  gitGetUncommittedChangesCount,
  gitGetWorktreeList,
  gitGetWorktrees,
  gitHasOriginRemote,
  gitNukeWorktree,
  gitNukeWorktreeCmd,
  gitPlanWorktreeRename,
  gitReadBlobAtRef,
  gitRemoveWorktree,
  gitRemoveWorktreesWithProgress,
  gitRenameWorktree,
  gitResolveOriginHead,
  isSafeToRemove,
  losesNothingOnRemove,
} from "./git.js";
import { setNonInteractive } from "./interaction.js";
import * as issueLink from "./issue-link.js";
import { InvalidValueError } from "./prompt.js";
import type {
  AgentSession,
  WorktreeAgent,
  WorktreeIssue,
  WorktreeListEntry,
} from "./types.js";
import { isValidBranchName } from "./validators.js";

// One record of `git worktree list --porcelain`, as git-worktree(1) "Porcelain
// Format" lays it out: label and value on a line, a blank line after the record.
function porcelainRecord(path: string, branch: string): string {
  return `worktree ${path}\nHEAD abc1234abc1234abc1234abc1234abc1234abc1234\nbranch refs/heads/${branch}\n`;
}

// gitCreateWorktree is the only function under test here that draws a spinner.
// Mock it so the suite neither writes to the terminal nor depends on a TTY.
const spinnerMocks = vi.hoisted(() => {
  const succeed = vi.fn();
  const fail = vi.fn();
  // gitRemoveWorktree stops the spinner rather than resolving it, once the
  // lookup it was covering is done and the prompt is about to take over.
  const stop = vi.fn();
  const start = vi.fn().mockReturnValue({ succeed, fail, stop });
  const oraFactory = vi.fn().mockReturnValue({ start });

  return { succeed, fail, stop, start, oraFactory };
});

vi.mock("ora", () => ({
  default: spinnerMocks.oraFactory,
}));

// gitRemoveWorktree prompts before removing anything. The prompt itself is not
// under test here — what is, is which branch the return value takes after it.
const mockConfirm = vi.hoisted(() => vi.fn());

vi.mock("@inquirer/prompts", () => ({
  confirm: mockConfirm,
}));

// gitRemoveWorktreesWithProgress draws a real progress bar otherwise, which
// writes to stdout and depends on a TTY.
const progressMocks = vi.hoisted(() => ({
  construct: vi.fn(),
  start: vi.fn(),
  update: vi.fn(),
  stop: vi.fn(),
}));

vi.mock("cli-progress", () => ({
  // A class, not a factory mock: git.ts calls `new Process.SingleBar(...)`, and
  // an arrow implementation cannot be constructed.
  default: {
    SingleBar: class {
      constructor(options: unknown) {
        progressMocks.construct(options);
      }
      start = progressMocks.start;
      update = progressMocks.update;
      stop = progressMocks.stop;
    },
    Presets: { shades_classic: {} },
  },
}));

// gitRemoveWorktreesWithProgress counts and watches the trees only where
// progress is on, which a test run never is. The switch is a mock so a case can
// turn it on, and the count is a mock so a case decides what was "counted".
const removalProgressMocks = vi.hoisted(() => ({
  isProgressEnabled: vi.fn().mockReturnValue(false),
  measureTree: vi.fn(),
  countGone: vi.fn().mockReturnValue(0),
}));

vi.mock("./progress.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./progress.js")>()),
  isProgressEnabled: removalProgressMocks.isProgressEnabled,
}));

vi.mock("./removal-progress.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./removal-progress.js")>()),
  measureTree: removalProgressMocks.measureTree,
  createRemovalWatcher: () => ({ countGone: removalProgressMocks.countGone }),
}));

// The calls the merged probe makes, and the answers they get. It runs for any
// worktree that is ahead of a comparison base and has no live remote branch,
// which is every stale candidate — so the suites below that drive
// `gitGetWorktreeList` have to account for it the way they account for the
// count itself. Kept together so a change to the probe's argv is one edit here
// rather than a hunt through every fixture.
//
// The first question is whether merging the branch into the base changes
// anything (#382): `merge-tree --write-tree`, both ways round, compared with the
// base's own tree. The reverse merge is asked only once the forward one matched.
// A clean merge that differs is a no on its own; only a merge that gave no
// answer — a conflict, or a git too old for the flag — asks the patch probe.
const MERGE_BASE_SHA = "a1b2c3d4";
const PROBE_COMMIT_SHA = "e5f6a7b8";
const BASE_TREE_SHA = "b4a3e2d1";
const OTHER_TREE_SHA = "c9d8e7f6";

function mergedProbeCommands(
  worktreePath: string,
  base = "origin/main",
  { merged = false }: { merged?: boolean } = {},
) {
  const tree = [
    `git merge-tree --write-tree ${base} HEAD (cwd: ${worktreePath})`,
    `git rev-parse ${base}^{tree} (cwd: ${worktreePath})`,
  ];
  return merged
    ? [
        ...tree,
        `git merge-tree --write-tree HEAD ${base} (cwd: ${worktreePath})`,
      ]
    : tree;
}

// `merged` is the merge coming back with the base's tree both ways round; not
// merged is the forward merge coming back with a different one, which is a
// confident no and asks nothing further (#383 review).
function mockMergedProbe(merged: boolean) {
  if (merged) {
    mockRun
      .mockResolvedValueOnce(BASE_TREE_SHA)
      .mockResolvedValueOnce(BASE_TREE_SHA)
      .mockResolvedValueOnce(BASE_TREE_SHA);
    return;
  }
  mockRun
    .mockResolvedValueOnce(OTHER_TREE_SHA)
    .mockResolvedValueOnce(BASE_TREE_SHA);
}

describe("git branch parsing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    expectCommands(
      "git --no-pager branch",
      "git fetch --prune",
      "git --no-pager branch -r",
    );
  });

  it("parses local branches and strips git branch markers", async () => {
    const runSpy = vi
      .spyOn(cli, "run")
      .mockResolvedValueOnce(
        "* main\n+ feature/in-other-worktree\n  feature/test",
      );

    const branches = await gitGetLocalBranches();

    expect(branches).toEqual([
      "main",
      "feature/in-other-worktree",
      "feature/test",
    ]);
    expect(runSpy).toHaveBeenCalledWith("git", ["--no-pager", "branch"]);
  });

  it("prunes and lists remote branches without symbolic refs", async () => {
    const runSpy = vi.spyOn(cli, "run");
    runSpy
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(
        "  origin/HEAD -> origin/main\n  origin/main\n  origin/feature/test",
      );

    const branches = await gitGetRemoteBranches();

    expect(runSpy).toHaveBeenNthCalledWith(1, "git", ["fetch", "--prune"], {
      timeout: 60_000,
    });
    expect(runSpy).toHaveBeenNthCalledWith(2, "git", [
      "--no-pager",
      "branch",
      "-r",
    ]);
    expect(branches).toEqual(["origin/main", "origin/feature/test"]);
  });

  // D7: a caller that has already fetched this run lists without fetching again.
  it("lists remote branches without fetching when told the run already did", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValueOnce("  origin/main");

    const branches = await gitGetRemoteBranches({ fetch: false });

    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(runSpy).toHaveBeenCalledWith("git", ["--no-pager", "branch", "-r"]);
    expect(branches).toEqual(["origin/main"]);
  });
});

describe("git root path", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    expectCommands(
      "git rev-parse --show-toplevel",
      "git rev-parse --absolute-git-dir",
    );
  });

  it("returns top-level path when not in a worktree path", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValueOnce("/repo/project");

    const path = await gitGetRootPath();

    expect(runSpy).toHaveBeenCalledWith("git", [
      "rev-parse",
      "--show-toplevel",
    ]);
    expect(path).toBe("/repo/project");
  });

  it("resolves main repo root when current path is in .worktrees", async () => {
    const runSpy = vi.spyOn(cli, "run");
    runSpy
      .mockResolvedValueOnce("/repo/project.worktrees/feature-x")
      .mockResolvedValueOnce("/repo/project/.git/worktrees/feature-x");

    const path = await gitGetRootPath();

    expect(runSpy).toHaveBeenNthCalledWith(1, "git", [
      "rev-parse",
      "--show-toplevel",
    ]);
    expect(runSpy).toHaveBeenNthCalledWith(2, "git", [
      "rev-parse",
      "--absolute-git-dir",
    ]);
    expect(path).toBe("/repo/project");
  });

  it.each([
    "/Users/x/.github/proj",
    "/Users/x/.git/proj",
    "/Users/x/.gitfiles/proj",
  ])("keeps a %s parent directory in the resolved root", async (root) => {
    vi.spyOn(cli, "run")
      .mockResolvedValueOnce(`${root}.worktrees/a`)
      .mockResolvedValueOnce(`${root}/.git/worktrees/a`);

    expect(await gitGetRootPath()).toBe(root);
  });

  it("resolves a main checkout under a .worktrees path to its own root", async () => {
    const root = "/Users/x/.github/r.worktrees/app";
    vi.spyOn(cli, "run")
      .mockResolvedValueOnce(root)
      .mockResolvedValueOnce(`${root}/.git`);

    expect(await gitGetRootPath()).toBe(root);
  });

  it("throws a friendly error when git commands fail", async () => {
    vi.spyOn(cli, "run").mockRejectedValueOnce(new Error("not a repo"));

    await expect(gitGetRootPath()).rejects.toThrow(
      "Git: Unable find the root path. Are you in a git repository?",
    );
  });

  it("builds absolute worktrees path from repo root", async () => {
    vi.spyOn(cli, "run").mockResolvedValueOnce("/repo/project");

    const worktreesPath = await gitGetAbsoluteWorktreesPath();

    expect(worktreesPath).toBe("/repo/project.worktrees");
  });
});

// D2's resolution order, one test per rung. The order is the decision: the
// config key answers "where do I branch from", which is not the same question,
// so it is only reached when the repository's own answer is missing.
describe("gitGetComparisonBase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      "git config northguild.worktree.defaultSourceBranch",
    );
  });

  it("resolves origin/HEAD, and does not reach the config key", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValueOnce("origin/main");

    const base = await gitGetComparisonBase();

    expect(runSpy).toHaveBeenCalledWith("git", [
      "symbolic-ref",
      "--short",
      "refs/remotes/origin/HEAD",
    ]);
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(base).toBe("origin/main");
  });

  it("falls back to defaultSourceBranch when origin/HEAD is unset", async () => {
    const runSpy = vi
      .spyOn(cli, "run")
      .mockRejectedValueOnce(
        new Error("ref refs/remotes/origin/HEAD is not a symbolic ref"),
      )
      .mockResolvedValueOnce("origin/develop");

    const base = await gitGetComparisonBase();

    expect(runSpy).toHaveBeenNthCalledWith(2, "git", [
      "config",
      "northguild.worktree.defaultSourceBranch",
    ]);
    expect(base).toBe("origin/develop");
  });

  // symbolic-ref can exit 0 with nothing to say. An empty answer is no answer,
  // so it takes the same rung as a rejection rather than becoming the base.
  it("falls back when origin/HEAD resolves to an empty string", async () => {
    vi.spyOn(cli, "run")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("origin/develop");

    expect(await gitGetComparisonBase()).toBe("origin/develop");
  });

  // The third rung. "" is what D1 turns into "not safe" — it must never be
  // confused with a base that resolved and counted zero.
  it("returns an empty string when neither origin/HEAD nor the config resolves", async () => {
    vi.spyOn(cli, "run")
      .mockRejectedValueOnce(new Error("no origin"))
      .mockRejectedValueOnce(new Error("key unset"));

    expect(await gitGetComparisonBase()).toBe("");
  });
});

describe("git status and tracking helpers", () => {
  const worktreePath = "/repo/project.worktrees/test";
  // A path a shell would split on the space, which is the failure the argv form
  // exists to fix.
  const spacedWorktreePath = "/repo/my project.worktrees/test";

  beforeEach(() => {
    vi.clearAllMocks();
    expectCommands(
      "git branch --show-current",
      `git rev-list --count @{u}..HEAD (cwd: ${worktreePath})`,
      `git rev-list --count HEAD..@{u} (cwd: ${worktreePath})`,
      `git rev-list --count origin/main..HEAD (cwd: ${worktreePath})`,
      `git rev-list --count HEAD..origin/main (cwd: ${worktreePath})`,
      `git status -s (cwd: ${worktreePath})`,
      `git status -s (cwd: ${spacedWorktreePath})`,
      'git for-each-ref "--format=%(refname:short) %(upstream:short)" refs/heads',
    );
  });

  it("returns current branch name", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValueOnce("feature/test");

    const branchName = await getCurrentBranchName();

    expect(runSpy).toHaveBeenCalledWith("git", ["branch", "--show-current"]);
    expect(branchName).toBe("feature/test");
  });

  it("parses ahead commit count", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValueOnce("3");

    const count = await gitGetCommitsAheadCount(worktreePath);

    expect(runSpy).toHaveBeenCalledWith(
      "git",
      ["rev-list", "--count", "@{u}..HEAD"],
      { cwd: worktreePath },
    );
    expect(count).toBe(3);
  });

  it("returns undefined for empty ahead commit count", async () => {
    vi.spyOn(cli, "run").mockResolvedValueOnce("");

    const count = await gitGetCommitsAheadCount(worktreePath);

    expect(count).toBeUndefined();
  });

  it("parses behind commit count", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValueOnce("2");

    const count = await gitGetCommitsBehindCount(worktreePath);

    expect(runSpy).toHaveBeenCalledWith(
      "git",
      ["rev-list", "--count", "HEAD..@{u}"],
      { cwd: worktreePath },
    );
    expect(count).toBe(2);
  });

  // The parameter Phase 2 needs: an explicit base, for a worktree where `@{u}`
  // does not resolve at all. Every existing caller passes nothing and keeps the
  // upstream form above.
  it("counts ahead against an explicit base", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValueOnce("1");

    const count = await gitGetCommitsAheadCount(worktreePath, "origin/main");

    expect(runSpy).toHaveBeenCalledWith(
      "git",
      ["rev-list", "--count", "origin/main..HEAD"],
      { cwd: worktreePath },
    );
    expect(count).toBe(1);
  });

  it("counts behind against an explicit base", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValueOnce("4");

    const count = await gitGetCommitsBehindCount(worktreePath, "origin/main");

    expect(runSpy).toHaveBeenCalledWith(
      "git",
      ["rev-list", "--count", "HEAD..origin/main"],
      { cwd: worktreePath },
    );
    expect(count).toBe(4);
  });

  // The empty base is gitGetComparisonBase()'s "nothing resolved". git answers
  // `rev-list --count ..HEAD` with 0 at exit 0, so the guard has to be here —
  // reaching git at all would fabricate the zero D1 rejects.
  //
  // `not.toHaveBeenCalled()` is the assertion that pins this, and it is not
  // redundant next to `toBeUndefined()`: the run mock has no default value, so
  // with the guard removed the call resolves undefined and the result is
  // undefined anyway. Remove the spy assertion and both tests pass whether or
  // not the defect is present.
  it("returns undefined for an empty ahead base, without calling git", async () => {
    const runSpy = vi.spyOn(cli, "run");

    const count = await gitGetCommitsAheadCount(worktreePath, "");

    expect(count).toBeUndefined();
    expect(runSpy).not.toHaveBeenCalled();
  });

  it("returns undefined for an empty behind base, without calling git", async () => {
    const runSpy = vi.spyOn(cli, "run");

    const count = await gitGetCommitsBehindCount(worktreePath, "");

    expect(count).toBeUndefined();
    expect(runSpy).not.toHaveBeenCalled();
  });

  it("counts uncommitted changes from git status -s", async () => {
    const runSpy = vi
      .spyOn(cli, "run")
      .mockResolvedValueOnce("M a.ts\nA b.ts\n?? c.ts");

    const count = await gitGetUncommittedChangesCount(worktreePath);

    expect(runSpy).toHaveBeenCalledWith("git", ["status", "-s"], {
      cwd: worktreePath,
    });
    expect(count).toBe(3);
  });

  it("returns zero uncommitted changes for empty status", async () => {
    vi.spyOn(cli, "run").mockResolvedValueOnce("");

    const count = await gitGetUncommittedChangesCount(worktreePath);

    expect(count).toBe(0);
  });

  it("passes a branch path containing a space through as one cwd", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValueOnce("M a.ts");

    const count = await gitGetUncommittedChangesCount(spacedWorktreePath);

    expect(runSpy).toHaveBeenCalledWith("git", ["status", "-s"], {
      cwd: spacedWorktreePath,
    });
    expect(count).toBe(1);
  });

  it("parses local to remote tracking branch map", async () => {
    const runSpy = vi
      .spyOn(cli, "run")
      .mockResolvedValueOnce(
        "main origin/main\nfeature/test origin/feature/test\nlocal-only \nfix<-thing origin/fix<-thing\nodd<-name ",
      );

    const tracking = await gitGetLocalBranchesTracking();

    // The format string is one argv element, spaces and all — the single quotes
    // the shell form carried are gone rather than being passed on to git.
    expect(runSpy).toHaveBeenCalledWith("git", [
      "for-each-ref",
      "--format=%(refname:short) %(upstream:short)",
      "refs/heads",
    ]);

    expect(tracking).toEqual([
      { local: "main", remote: "origin/main" },
      { local: "feature/test", remote: "origin/feature/test" },
      { local: "local-only", remote: "" },
      // A ref may contain "<", which the old "<-" separator split on.
      { local: "fix<-thing", remote: "origin/fix<-thing" },
      { local: "odd<-name", remote: "" },
    ]);
  });
});

describe("gitCreateWorktree", () => {
  const gitRootPath = "/repo/project";
  // A root a shell would split on the space, which is the failure the argv form
  // exists to fix.
  const spacedGitRootPath = "/repo/my project";
  const branchName = "feature/test";
  const sourceBranch = "origin/main";
  // Relative on purpose: `git worktree add` resolves it against the cwd, so the
  // recorded link survives the project being moved on disk (plan R1).
  const relativeWorktreePath = "../project.worktrees/feature/test";

  beforeEach(() => {
    vi.clearAllMocks();
    expectCommands(
      "git rev-parse --show-toplevel",
      `git fetch (cwd: ${gitRootPath})`,
      `git fetch (cwd: ${spacedGitRootPath})`,
      `git worktree add --no-track -b ${branchName} --end-of-options ${relativeWorktreePath} ${sourceBranch} (cwd: ${gitRootPath})`,
      `git worktree add --track -b ${branchName} --end-of-options ${relativeWorktreePath} ${sourceBranch} (cwd: ${gitRootPath})`,
      `git worktree add --no-track -b ${branchName} --end-of-options "../my project.worktrees/feature/test" ${sourceBranch} (cwd: ${spacedGitRootPath})`,
    );
  });

  it("fetches then adds an untracked worktree, both at the git root", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");
    // Call 1 is gitGetRootPath's own lookup, which runs without a cwd; the fetch
    // and the add follow it.
    runSpy.mockResolvedValueOnce(gitRootPath);

    const worktreePath = await gitCreateWorktree(branchName, sourceBranch);

    expect(runSpy).toHaveBeenCalledTimes(3);
    expect(runSpy).toHaveBeenNthCalledWith(1, "git", [
      "rev-parse",
      "--show-toplevel",
    ]);
    expect(runSpy).toHaveBeenNthCalledWith(2, "git", ["fetch"], {
      cwd: gitRootPath,
      timeout: 60_000,
    });
    expect(runSpy).toHaveBeenNthCalledWith(
      3,
      "git",
      [
        "worktree",
        "add",
        "--no-track",
        "-b",
        branchName,
        "--end-of-options",
        relativeWorktreePath,
        sourceBranch,
      ],
      { cwd: gitRootPath },
    );
    expect(worktreePath).toBe("/repo/project.worktrees/feature/test");
    expect(spinnerMocks.succeed).toHaveBeenCalled();
  });

  it("adds the worktree without fetching when told the run already did (D7)", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");
    runSpy.mockResolvedValueOnce(gitRootPath);

    await gitCreateWorktree(branchName, sourceBranch, { fetch: false });

    expect(runSpy).toHaveBeenCalledTimes(2);
    expect(runSpy).toHaveBeenNthCalledWith(
      2,
      "git",
      expect.arrayContaining(["worktree", "add"]),
      { cwd: gitRootPath },
    );
  });

  it("adds a tracking worktree when checking out a remote branch", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");
    runSpy.mockResolvedValueOnce(gitRootPath);

    await gitCreateWorktree(branchName, sourceBranch, { isCheckout: true });

    expect(runSpy).toHaveBeenCalledTimes(3);
    expect(runSpy).toHaveBeenNthCalledWith(
      3,
      "git",
      [
        "worktree",
        "add",
        "--track",
        "-b",
        branchName,
        "--end-of-options",
        relativeWorktreePath,
        sourceBranch,
      ],
      { cwd: gitRootPath },
    );
  });

  // #319: a source branch from config may start with "-"; it has to reach git
  // after --end-of-options, as a ref and never as an option.
  it("passes a source branch starting with - behind --end-of-options", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");
    runSpy.mockResolvedValueOnce(gitRootPath);

    await gitCreateWorktree(branchName, "--detach", { fetch: false });

    const args = runSpy.mock.calls[1]?.[1] as string[];
    expect(args.indexOf("--end-of-options")).toBeGreaterThan(-1);
    expect(args.indexOf("--end-of-options")).toBeLessThan(
      args.indexOf("--detach"),
    );
    expect(args.at(-1)).toBe("--detach");
  });

  it("keeps a git root containing a space in one cwd and one argv entry", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");
    runSpy.mockResolvedValueOnce(spacedGitRootPath);

    const worktreePath = await gitCreateWorktree(branchName, sourceBranch);

    expect(runSpy).toHaveBeenCalledTimes(3);
    expect(runSpy).toHaveBeenNthCalledWith(2, "git", ["fetch"], {
      cwd: spacedGitRootPath,
      timeout: 60_000,
    });
    expect(runSpy).toHaveBeenNthCalledWith(
      3,
      "git",
      [
        "worktree",
        "add",
        "--no-track",
        "-b",
        branchName,
        "--end-of-options",
        "../my project.worktrees/feature/test",
        sourceBranch,
      ],
      { cwd: spacedGitRootPath },
    );
    expect(worktreePath).toBe("/repo/my project.worktrees/feature/test");
  });

  // The sequential awaits stand in for the `&&` chain, so a failing fetch has to
  // stop the sequence rather than let the add run anyway.
  it("does not add the worktree when the fetch fails", async () => {
    const runSpy = vi
      .spyOn(cli, "run")
      .mockResolvedValueOnce(gitRootPath)
      .mockRejectedValueOnce(new Error("Command failed: git fetch"));

    await expect(gitCreateWorktree(branchName, sourceBranch)).rejects.toThrow(
      "Command failed: git fetch",
    );

    // The root lookup and the fetch, and nothing after them.
    expect(runSpy).toHaveBeenCalledTimes(2);
    expect(spinnerMocks.fail).toHaveBeenCalledWith("Command failed: git fetch");
    expect(spinnerMocks.succeed).not.toHaveBeenCalled();
  });

  // The caller acts on the path this returns, so a rejected add has to reach it
  // rather than let a path git never created come back.
  it("rejects when the worktree add fails", async () => {
    const runSpy = vi
      .spyOn(cli, "run")
      .mockResolvedValueOnce(gitRootPath)
      .mockResolvedValueOnce("")
      .mockRejectedValueOnce(new Error("Command failed: git worktree add"));

    await expect(gitCreateWorktree(branchName, sourceBranch)).rejects.toThrow(
      "Command failed: git worktree add",
    );

    expect(runSpy).toHaveBeenCalledTimes(3);
    expect(spinnerMocks.fail).toHaveBeenCalledWith(
      "Command failed: git worktree add",
    );
    expect(spinnerMocks.succeed).not.toHaveBeenCalled();
  });
});

// Plan #279 D6: the hook's predicate. Each expected value is D6's own wording
// ("no uncommitted or untracked changes; `ahead` was counted and is 0, or the
// branch is `mergedInto` its base; no blocking agent session other than the
// caller's"), never what the function returned.
describe("losesNothingOnRemove", () => {
  function entry(
    overrides: Partial<WorktreeListEntry> = {},
  ): WorktreeListEntry {
    return {
      path: "/repo/project.worktrees/test",
      branchName: "feature/test",
      pathExists: true,
      remote: "",
      ahead: 0,
      uncommittedChanges: 0,
      ...overrides,
    };
  }

  function session(overrides: Partial<WorktreeAgent> = {}): WorktreeAgent {
    return {
      name: "claude",
      pid: 9187,
      sessionId: "theirs",
      live: true,
      ...overrides,
    };
  }

  it("holds for a clean worktree with a counted zero and no session", () => {
    expect(losesNothingOnRemove(entry())).toBe(true);
  });

  // `git status -s` lists untracked files, so one count carries both of D6's
  // "uncommitted or untracked" clauses.
  it("fails on uncommitted or untracked changes", () => {
    expect(losesNothingOnRemove(entry({ uncommittedChanges: 1 }))).toBe(false);
  });

  it("fails when the change count was not taken", () => {
    expect(losesNothingOnRemove(entry({ uncommittedChanges: undefined }))).toBe(
      false,
    );
  });

  it("fails on commits ahead that are not merged", () => {
    expect(losesNothingOnRemove(entry({ ahead: 2 }))).toBe(false);
  });

  it("holds on commits ahead when the branch is merged into its base", () => {
    expect(
      losesNothingOnRemove(entry({ ahead: 2, mergedInto: "origin/main" })),
    ).toBe(true);
  });

  it("fails when ahead was never counted", () => {
    expect(
      losesNothingOnRemove(
        entry({ ahead: undefined, aheadUnknownReason: "no comparison base" }),
      ),
    ).toBe(false);
  });

  // D6 sets this apart from `isSafeToRemove`, which keeps a pushed branch on a
  // live remote: only the new predicate lets it go, because `ahead` is 0.
  it("holds for a pushed branch on a live remote, where isSafeToRemove does not", () => {
    const pushed = entry({ remote: "origin/feature/test", remoteExists: true });
    expect(isSafeToRemove(pushed)).toBe(false);
    expect(losesNothingOnRemove(pushed)).toBe(true);
  });

  it("fails on another blocking session", () => {
    expect(losesNothingOnRemove(entry({ agent: session() }), "mine")).toBe(
      false,
    );
  });

  it("fails on a session that records no id", () => {
    expect(
      losesNothingOnRemove(
        entry({ agent: session({ sessionId: undefined }) }),
        "mine",
      ),
    ).toBe(false);
  });

  it("fails on a session when the caller named none", () => {
    expect(losesNothingOnRemove(entry({ agent: session() }))).toBe(false);
  });

  it("holds when the only blocking session is the caller's own", () => {
    expect(
      losesNothingOnRemove(
        entry({ agent: session({ sessionId: "mine" }) }),
        "mine",
      ),
    ).toBe(true);
  });

  it("holds when the other session is idle or finished", () => {
    expect(
      losesNothingOnRemove(
        entry({ agent: session({ blocks: false }) }),
        "mine",
      ),
    ).toBe(true);
    expect(
      losesNothingOnRemove(entry({ agent: session({ live: false }) }), "mine"),
    ).toBe(true);
  });

  it("still fails on the caller's own session when work is at risk", () => {
    expect(
      losesNothingOnRemove(
        entry({ agent: session({ sessionId: "mine" }), uncommittedChanges: 3 }),
        "mine",
      ),
    ).toBe(false);
  });
});

describe("gitNukeWorktreeCmd", () => {
  const branchName = "feature/test";
  // Deliberately unlike the branch name: the remove has to take the path and
  // the branch delete the name, and a swap of the two must show.
  const worktreePath = "/repo/project.worktrees/some-dir";
  const target = { branchName, path: worktreePath };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    expectCommands(
      `git worktree remove ${worktreePath}`,
      `git worktree remove ${worktreePath} --force`,
      "git worktree prune",
      `git branch -D ${branchName}`,
    );
  });

  // The hook removes the worktree its own process sits in; both commands then
  // have to run from a directory that survives it.
  it("runs both commands from the given cwd", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");

    await gitNukeWorktreeCmd(target, { cwd: "/repo/project" });

    expect(runSpy).toHaveBeenNthCalledWith(
      1,
      "git",
      ["worktree", "remove", worktreePath],
      { cwd: "/repo/project" },
    );
    expect(runSpy).toHaveBeenNthCalledWith(
      2,
      "git",
      ["branch", "-D", branchName],
      { cwd: "/repo/project" },
    );
  });

  // A prune here would also drop the record of every other worktree whose
  // directory is gone, and the next `remove` in a cleanup run would fail on it
  // (#214).
  it("removes and deletes the branch in that order, without a prune", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");

    await gitNukeWorktreeCmd(target);

    expect(runSpy).toHaveBeenCalledTimes(2);
    expect(runSpy).toHaveBeenNthCalledWith(1, "git", [
      "worktree",
      "remove",
      worktreePath,
    ]);
    expect(runSpy).toHaveBeenNthCalledWith(2, "git", [
      "branch",
      "-D",
      branchName,
    ]);
  });

  it("prunes instead of removing when the directory is already gone, then deletes the branch", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");

    await gitNukeWorktreeCmd(target);

    expect(runSpy).toHaveBeenCalledTimes(2);
    expect(runSpy).toHaveBeenNthCalledWith(1, "git", ["worktree", "prune"]);
    expect(runSpy).toHaveBeenNthCalledWith(2, "git", [
      "branch",
      "-D",
      branchName,
    ]);
  });

  // #368: an interrupted removal can leave the directory with no `.git` file.
  // `git worktree remove` refuses it, and the record has to go by a prune.
  it("prunes instead of removing when the directory has lost its .git file", async () => {
    vi.spyOn(fs, "existsSync").mockImplementation(
      (path) => path === worktreePath,
    );
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");

    await gitNukeWorktreeCmd(target);

    // Nothing after the branch delete: the directory is left on disk.
    expect(runSpy).toHaveBeenCalledTimes(2);
    expect(runSpy).toHaveBeenNthCalledWith(1, "git", ["worktree", "prune"]);
    expect(runSpy).toHaveBeenNthCalledWith(2, "git", [
      "branch",
      "-D",
      branchName,
    ]);
  });

  it("appends --force to the remove when forced", async () => {
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");

    await gitNukeWorktreeCmd(target, { force: true });

    expect(runSpy).toHaveBeenCalledTimes(2);
    expect(runSpy).toHaveBeenNthCalledWith(1, "git", [
      "worktree",
      "remove",
      worktreePath,
      "--force",
    ]);
  });

  // The sequential awaits stand in for the `&&` chain, so a failing remove has
  // to stop the sequence rather than delete the branch anyway.
  it("does not delete the branch when the remove fails", async () => {
    const runSpy = vi
      .spyOn(cli, "run")
      .mockRejectedValueOnce(new Error("Command failed: git worktree remove"));

    await expect(gitNukeWorktreeCmd(target)).rejects.toThrow(
      "Command failed: git worktree remove",
    );

    expect(runSpy).toHaveBeenCalledTimes(1);
  });

  it("does not delete the branch when the prune of a gone directory fails", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const runSpy = vi
      .spyOn(cli, "run")
      .mockRejectedValueOnce(new Error("Command failed: git worktree prune"));

    await expect(gitNukeWorktreeCmd(target)).rejects.toThrow(
      "Command failed: git worktree prune",
    );

    expect(runSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects when the branch delete fails", async () => {
    const runSpy = vi
      .spyOn(cli, "run")
      .mockResolvedValueOnce("")
      .mockRejectedValueOnce(new Error("Command failed: git branch -D"));

    await expect(gitNukeWorktreeCmd(target)).rejects.toThrow(
      "Command failed: git branch -D",
    );

    expect(runSpy).toHaveBeenCalledTimes(2);
  });
});

describe("gitNukeWorktreeCmd for a detached worktree", () => {
  it("removes but runs no git branch -D, since no branch exists", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");

    await gitNukeWorktreeCmd(
      { branchName: "(detached HEAD)", path: "/repo/project.worktrees/d1" },
      { force: true },
    );

    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(runSpy).toHaveBeenNthCalledWith(1, "git", [
      "worktree",
      "remove",
      "/repo/project.worktrees/d1",
      "--force",
    ]);
  });
});

describe("findWorktreeByTarget", () => {
  const first = { branchName: "(detached HEAD)", path: "/r.worktrees/a" };
  const second = { branchName: "(detached HEAD)", path: "/r.worktrees/b" };
  const named = { branchName: "feature/x", path: "/r.worktrees/x" };
  const all = [first, second, named];

  it("reaches the second of two detached worktrees by its path", () => {
    expect(findWorktreeByTarget(all, "/r.worktrees/b")).toBe(second);
  });

  it("reaches a detached worktree by a relative path", () => {
    const entry = { branchName: "(detached HEAD)", path: path.resolve("d") };
    expect(findWorktreeByTarget([first, entry], "./d")).toBe(entry);
  });

  // A bare name is never resolved as a path: from inside `.worktrees/feature`,
  // `x` would otherwise land on `feature/x` and remove the wrong worktree.
  it("reads a bare name as a branch even where it resolves to another's path", () => {
    const nested = { branchName: "feature/x", path: path.resolve("x") };
    const bare = { branchName: "x", path: "/r.worktrees/x" };
    expect(findWorktreeByTarget([nested, bare], "x")).toBe(bare);
  });

  it("still finds a branch by name, and the first detached one by label", () => {
    expect(findWorktreeByTarget(all, "feature/x")).toBe(named);
    expect(findWorktreeByTarget(all, "(detached HEAD)")).toBe(first);
  });

  it("matches a path given through a symlink to the real one git lists", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wt-target-"));
    const link = `${dir}-link`;
    fs.symlinkSync(dir, link);
    const real = fs.realpathSync(dir);
    const entry = { branchName: "(detached HEAD)", path: real };

    try {
      expect(findWorktreeByTarget([first, entry], link)).toBe(entry);
    } finally {
      fs.rmSync(link);
      fs.rmdirSync(dir);
    }
  });

  it("finds nothing for a name and a path that match no worktree", () => {
    expect(findWorktreeByTarget(all, "/r.worktrees/nope")).toBeUndefined();
  });
});

describe("isSafeToRemove", () => {
  // `ahead: 0` is part of the baseline deliberately: after D1 a worktree is
  // only disposable on a count that was actually taken, so "an ordinary empty
  // worktree" now has to say that the count happened and came back zero. A
  // fixture defaulting to undefined would mean "never counted", which is a
  // different worktree and an unsafe one. The tests below that care about the
  // difference pass `ahead` explicitly.
  function entry(
    overrides: Partial<WorktreeListEntry> = {},
  ): WorktreeListEntry {
    return {
      path: "/repo/project.worktrees/test",
      branchName: "feature/test",
      pathExists: true,
      remote: "",
      ahead: 0,
      uncommittedChanges: 0,
      ...overrides,
    };
  }

  function liveAgent(overrides: Partial<WorktreeAgent> = {}): WorktreeAgent {
    return { name: "feature-test-1f", pid: 9187, live: true, ...overrides };
  }

  it("is safe when the worktree directory no longer exists", () => {
    expect(isSafeToRemove(entry({ pathExists: false }))).toBe(true);
  });

  it("is safe when the tracked remote branch was deleted", () => {
    expect(
      isSafeToRemove(
        entry({ remote: "origin/feature/test", remoteExists: false }),
      ),
    ).toBe(true);
  });

  it("is safe with no remote and nothing pending", () => {
    expect(isSafeToRemove(entry())).toBe(true);
  });

  it("is not safe when no branch matches", () => {
    expect(
      isSafeToRemove(
        entry({
          remote: "origin/feature/test",
          remoteExists: true,
          ahead: 2,
        }),
      ),
    ).toBe(false);
  });

  it("is not safe when the remote was deleted but work is uncommitted", () => {
    expect(
      isSafeToRemove(
        entry({
          remote: "origin/feature/test",
          remoteExists: false,
          uncommittedChanges: 3,
        }),
      ),
    ).toBe(false);
  });

  it("is still safe when the remote was deleted and nothing is uncommitted", () => {
    expect(
      isSafeToRemove(
        entry({
          remote: "origin/feature/test",
          remoteExists: false,
          uncommittedChanges: 0,
        }),
      ),
    ).toBe(true);
  });

  // An unknown *uncommitted* count must not read as "has changes" — the field
  // is optional, so the hoisted test is a truthiness check rather than a
  // comparison against 0. The ahead count is a counted zero here, which is what
  // keeps this test about the field it names; unknown `ahead` is D1's case and
  // is pinned separately below.
  it("is still safe when the remote was deleted and the uncommitted count is unknown", () => {
    expect(
      isSafeToRemove(
        entry({
          remote: "origin/feature/test",
          remoteExists: false,
          uncommittedChanges: undefined,
        }),
      ),
    ).toBe(true);
  });

  it("is safe with no remote and an unknown uncommitted count", () => {
    expect(isSafeToRemove(entry({ uncommittedChanges: undefined }))).toBe(true);
  });

  // The ordering guard for the path branch, which every case above leaves free
  // to move because they all pair a missing path with a zero count. Hoisting the
  // uncommitted test above it would flip this one to `false`. See findings.md
  // F-002.
  it("is safe when the directory is gone even with uncommitted work", () => {
    expect(
      isSafeToRemove(entry({ pathExists: false, uncommittedChanges: 3 })),
    ).toBe(true);
  });

  it("is not safe when a live agent session is living in it", () => {
    expect(isSafeToRemove(entry({ agent: liveAgent() }))).toBe(false);
  });

  it("is safe again once the session living in it has finished", () => {
    expect(isSafeToRemove(entry({ agent: liveAgent({ live: false }) }))).toBe(
      true,
    );
  });

  // #89: a session that is only idle holds nothing back. Absent `blocks` is
  // blocking, which the liveness-marker test below and liveAgent() both cover.
  it("is safe when the session living in it is only idle", () => {
    expect(isSafeToRemove(entry({ agent: liveAgent({ blocks: false }) }))).toBe(
      true,
    );
  });

  it("is not safe when the session living in it is blocking", () => {
    expect(isSafeToRemove(entry({ agent: liveAgent({ blocks: true }) }))).toBe(
      false,
    );
  });

  it("is still not safe with an idle session and uncommitted work", () => {
    expect(
      isSafeToRemove(
        entry({ agent: liveAgent({ blocks: false }), uncommittedChanges: 3 }),
      ),
    ).toBe(false);
  });

  // Fails safe: `live` is optional on WorktreeAgent, so an entry that records a
  // session without saying whether it finished blocks removal rather than being
  // waved through. See AGENT-MODE-PLAN §3 D6.
  it("is not safe when the session carries no liveness marker at all", () => {
    expect(
      isSafeToRemove(entry({ agent: { name: "one-1f", pid: 9187 } })),
    ).toBe(false);
  });

  // The same ordering guard for the agent branch: a directory that is already
  // gone holds nothing to lose, whoever the session listing still believes is
  // in it.
  it("is safe when the directory is gone even with a session recorded in it", () => {
    expect(
      isSafeToRemove(entry({ pathExists: false, agent: liveAgent() })),
    ).toBe(true);
  });

  // A live session outranks uncommitted work, which is the same judgement made
  // about a smaller loss — so the verdict does not change when both are present.
  it("is not safe when a live session and uncommitted work are both present", () => {
    expect(
      isSafeToRemove(entry({ agent: liveAgent(), uncommittedChanges: 3 })),
    ).toBe(false);
  });

  // D1, the decision this whole feature serves. The three cases §6.2 names as
  // Phase 3's "done when", plus the incident itself.

  // The incident: a branch nobody ever pushed, carrying commits that exist in
  // exactly one place. Before this phase the clause read `!wt.remote &&
  // !wt.ahead && !wt.behind` against an `ahead` nobody had counted, and
  // answered true.
  it("is not safe with no remote and an uncounted ahead", () => {
    expect(isSafeToRemove(entry({ ahead: undefined }))).toBe(false);
  });

  it("is not safe with no remote and commits ahead", () => {
    expect(isSafeToRemove(entry({ ahead: 3 }))).toBe(false);
  });

  it("is safe with no remote and a counted zero ahead", () => {
    expect(isSafeToRemove(entry({ ahead: 0 }))).toBe(true);
  });

  // The regression this branch exists to remove. #63 Phase 3 made both
  // remove-permitting clauses require a counted zero ahead, and a squash merge
  // never produces one: the branch's commits are not in the base by sha, only
  // by content. On a repository that squash-merges its pull requests that made
  // every merged worktree look like the incident's, and `cleanup` stopped
  // finding anything at all.
  it("is safe when the remote was deleted and the commits ahead are already merged", () => {
    expect(
      isSafeToRemove(
        entry({
          remote: "origin/feature/test",
          remoteExists: false,
          ahead: 7,
          mergedInto: "origin/main",
        }),
      ),
    ).toBe(true);
  });

  it("is safe with no remote when the commits ahead are already merged", () => {
    expect(isSafeToRemove(entry({ ahead: 7, mergedInto: "origin/main" }))).toBe(
      true,
    );
  });

  // The guard #63 bought, unspent. Being merged says the work exists somewhere
  // else; it says nothing about the work that is not committed yet.
  it("is not safe when merged but work is uncommitted", () => {
    expect(
      isSafeToRemove(
        entry({ ahead: 7, mergedInto: "origin/main", uncommittedChanges: 3 }),
      ),
    ).toBe(false);
  });

  it("is not safe when merged but a live agent session is in it", () => {
    expect(
      isSafeToRemove(
        entry({ ahead: 7, mergedInto: "origin/main", agent: liveAgent() }),
      ),
    ).toBe(false);
  });

  // The other exposed clause, which CLEANUP-DATA-LOSS-PLAN recorded as Q1: the
  // remote was deleted, but the local branch still carries commits.
  it("is not safe when the remote was deleted and commits are ahead", () => {
    expect(
      isSafeToRemove(
        entry({
          remote: "origin/feature/test",
          remoteExists: false,
          ahead: 2,
        }),
      ),
    ).toBe(false);
  });

  it("is not safe when the remote was deleted and the ahead count is unknown", () => {
    expect(
      isSafeToRemove(
        entry({
          remote: "origin/feature/test",
          remoteExists: false,
          ahead: undefined,
        }),
      ),
    ).toBe(false);
  });

  // D4 in the predicate: `behind` is not consulted at all. A worktree that is
  // behind but carries nothing of its own is stale, not at risk, and staleness
  // is exactly what cleanup exists to sweep. Reading `behind` here would also
  // mean trusting an undefined this function has just refused to trust.
  it("is safe when behind but carrying nothing of its own", () => {
    expect(isSafeToRemove(entry({ ahead: 0, behind: 5 }))).toBe(true);
  });

  // A worktree whose count could not be taken carries a reason, and the reason
  // must not make it safe — it is the same unknown wearing a label.
  it("is not safe when a reason explains why the count is missing", () => {
    expect(
      isSafeToRemove(
        entry({
          ahead: undefined,
          aheadUnknownReason: "no comparison base",
        }),
      ),
    ).toBe(false);
  });
});

describe("gitGetWorktreeList agent join", () => {
  const rootPath = "/repo/project";
  const onePath = `${rootPath}.worktrees/feature/one`;
  const twoPath = `${rootPath}.worktrees/feature/two`;

  function session(overrides: Partial<AgentSession> = {}): AgentSession {
    return { name: "feature-one-1f", pid: 9187, cwd: onePath, ...overrides };
  }

  // Every git call gitGetWorktreeList makes, in order, for two worktrees that
  // track no remote. That used to be what kept the ahead/behind pair out of
  // the sequence; it no longer is. `ahead` is counted for both of them now,
  // against the run's comparison base — which is itself one call, taken once
  // before the loop rather than per worktree. `behind` is still absent, and
  // that absence is D4 rather than an oversight. The session lookup is stubbed
  // rather than driven through run(), because agent.test.ts owns its parsing.
  function mockWorktreeListRun() {
    expectCommands(
      "git fetch --prune",
      "git --no-pager branch -r",
      'git for-each-ref "--format=%(refname:short) %(upstream:short)" refs/heads',
      "git branch --show-current",
      "git rev-parse --show-toplevel",
      "git worktree list --porcelain",
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      // feature/one is ahead of the base, so it is asked whether what it
      // carries is already merged there before anything is decided about it.
      ...mergedProbeCommands(onePath),
      `git status -s (cwd: ${onePath})`,
      `git rev-list --count origin/main..HEAD (cwd: ${twoPath})`,
      `git status -s (cwd: ${twoPath})`,
    );

    mockRun
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce(rootPath)
      .mockResolvedValueOnce(
        [
          porcelainRecord(onePath, "feature/one"),
          porcelainRecord(twoPath, "feature/two"),
        ].join("\n"),
      )
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("1");
    mockMergedProbe(false);
    mockRun
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("");
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    mockWorktreeListRun();
  });

  it("performs no session lookup and sets no agent by default", async () => {
    const sessionsSpy = vi.spyOn(agent, "getAgentSessions");

    const worktrees = await gitGetWorktreeList();

    expect(sessionsSpy).not.toHaveBeenCalled();
    expect(worktrees.map((wt) => wt.agent)).toEqual([undefined, undefined]);
  });

  // The R4 guard: one invocation for the whole run, not one per worktree.
  it("looks sessions up once for the whole run and joins them by cwd", async () => {
    const sessionsSpy = vi
      .spyOn(agent, "getAgentSessions")
      .mockResolvedValue([session()]);

    const worktrees = await gitGetWorktreeList({ includeAgents: true });

    expect(sessionsSpy).toHaveBeenCalledTimes(1);
    expect(worktrees[0].agent).toEqual({
      name: "feature-one-1f",
      pid: 9187,
      live: true,
      blocks: true,
      interactive: false,
      waiting: false,
    });
    expect(worktrees[1].agent).toBeUndefined();
  });

  it("carries the interactive marker without exposing the raw session shape", async () => {
    vi.spyOn(agent, "getAgentSessions").mockResolvedValue([
      session({ kind: "interactive" }),
    ]);

    const worktrees = await gitGetWorktreeList({ includeAgents: true });

    expect(worktrees[0].agent).toEqual({
      name: "feature-one-1f",
      pid: 9187,
      live: true,
      blocks: true,
      interactive: true,
      waiting: false,
    });
  });

  it("carries the waiting marker for a background session that is not progressing", async () => {
    vi.spyOn(agent, "getAgentSessions").mockResolvedValue([
      session({ kind: "background", state: "blocked" }),
    ]);

    const worktrees = await gitGetWorktreeList({ includeAgents: true });

    expect(worktrees[0].agent).toEqual({
      name: "feature-one-1f",
      pid: 9187,
      live: true,
      blocks: true,
      interactive: false,
      waiting: true,
    });
  });

  // The finished session still joins — `list` names it — but it carries the
  // marker cleanup reads, which is the whole reason liveness crosses this
  // boundary rather than staying inside agent.ts. See AGENT-MODE-PLAN §3 D6.
  it("marks a finished session as not live", async () => {
    vi.spyOn(agent, "getAgentSessions").mockResolvedValue([
      session({ kind: "background", state: "done" }),
    ]);

    const worktrees = await gitGetWorktreeList({ includeAgents: true });

    expect(worktrees[0].agent).toEqual({
      name: "feature-one-1f",
      pid: 9187,
      live: false,
      blocks: false,
      interactive: false,
      waiting: false,
    });
  });

  // D14 and F-021: the Herdr handle and session id ride along, and a session
  // with no pid still blocks removal.
  it("carries the session id and Herdr handle, and a missing pid, onto the entry", async () => {
    vi.spyOn(agent, "getAgentSessions").mockResolvedValue([
      {
        name: "feature-one-1f",
        cwd: onePath,
        sessionId: "s-1",
        herdrAgent: "wA:p1",
        state: "blocked",
      },
    ]);

    const [first] = await gitGetWorktreeList({ includeAgents: true });

    expect(first.agent).toEqual({
      name: "feature-one-1f",
      pid: undefined,
      sessionId: "s-1",
      herdrAgent: "wA:p1",
      live: true,
      blocks: true,
      interactive: false,
      waiting: true,
    });
    expect(first.safeToRemove).toBe(false);
  });

  it("sets no agent when the runtime reports no sessions at all", async () => {
    vi.spyOn(agent, "getAgentSessions").mockResolvedValue([]);

    const worktrees = await gitGetWorktreeList({ includeAgents: true });

    expect(worktrees.map((wt) => wt.agent)).toEqual([undefined, undefined]);
  });

  it("does not block on an idle session, and does not mark it done", async () => {
    vi.spyOn(agent, "getAgentSessions").mockResolvedValue([
      session({ kind: "interactive", status: "idle" }),
    ]);

    const worktrees = await gitGetWorktreeList({ includeAgents: true });

    expect(worktrees[0].agent).toEqual(
      expect.objectContaining({ live: true, blocks: false }),
    );
  });

  it("carries waiting for an idle interactive session", async () => {
    vi.spyOn(agent, "getAgentSessions").mockResolvedValue([
      session({ kind: "interactive", status: "idle" }),
    ]);

    const worktrees = await gitGetWorktreeList({ includeAgents: true });

    expect(worktrees[0].agent).toEqual(
      expect.objectContaining({ interactive: true, waiting: true }),
    );
  });

  it("describes the working session when an idle one shares the worktree", async () => {
    vi.spyOn(agent, "getAgentSessions").mockResolvedValue([
      session({ name: "idle-one", kind: "interactive", status: "idle" }),
      session({ name: "busy-one", kind: "background", status: "busy" }),
    ]);

    const worktrees = await gitGetWorktreeList({ includeAgents: true });

    expect(worktrees[0].agent).toEqual(
      expect.objectContaining({ name: "busy-one", blocks: true }),
    );
  });

  // F-022 / AGENT-MODE R5: `git worktree list` reports a worktree under the
  // path it was added with, which may be a symlink, while a session's cwd is a
  // real path. The join only holds if the worktree side is resolved too.
  // Expected values: a session standing in the real directory of a worktree is
  // working in that worktree (the requirement, issue #56), so the entry must
  // carry it; blocks is true because a session with no kind/state/status
  // counts as working (same as the cases above), and a blocking agent makes
  // the worktree unsafe to remove. Real paths, not mocks: the symlink is the
  // whole point, and nothing but the filesystem can say where it leads.
  it("joins a session standing in the real directory of a symlinked worktree", async () => {
    // gitGetWorktrees keeps only paths under `<root>.worktrees/`, so the link
    // lives there and points at a directory outside it.
    const base = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "worktree-agent-join-")),
    );
    const root = path.join(base, "repo");
    const realDir = path.join(base, "elsewhere");
    const linkPath = path.join(`${root}.worktrees`, "feature-one");
    fs.mkdirSync(realDir);
    fs.mkdirSync(`${root}.worktrees`);
    fs.symlinkSync(realDir, linkPath);

    try {
      // One worktree, reported by git under the symlink; no ahead commits.
      mockRun.mockReset();
      expectCommands(
        "git fetch --prune",
        "git --no-pager branch -r",
        'git for-each-ref "--format=%(refname:short) %(upstream:short)" refs/heads',
        "git branch --show-current",
        "git rev-parse --show-toplevel",
        "git worktree list --porcelain",
        "git symbolic-ref --short refs/remotes/origin/HEAD",
        `git rev-list --count origin/main..HEAD (cwd: ${linkPath})`,
        `git status -s (cwd: ${linkPath})`,
      );
      mockRun
        .mockResolvedValueOnce("")
        .mockResolvedValueOnce("")
        .mockResolvedValueOnce("")
        .mockResolvedValueOnce("main")
        .mockResolvedValueOnce(root)
        .mockResolvedValueOnce(porcelainRecord(linkPath, "feature/one"))
        .mockResolvedValueOnce("origin/main")
        .mockResolvedValueOnce("0")
        .mockResolvedValueOnce("");
      vi.spyOn(agent, "getAgentSessions").mockResolvedValue([
        session({ cwd: realDir }),
      ]);

      const [worktree] = await gitGetWorktreeList({ includeAgents: true });

      expect(worktree.agent).toEqual(
        expect.objectContaining({ name: "feature-one-1f", blocks: true }),
      );
      expect(worktree.safeToRemove).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

// What Phase 2 of UNPUSHED-COMMIT-GUARD-PLAN (issue #63) is for: the ahead
// count is taken for every worktree whose directory is there, not only for
// those with an upstream. A branch nobody ever pushed is precisely the case
// the old `remoteExists` guard skipped, and skipping it is what let such a
// worktree read as empty.
// #368: a record git marks `prunable` has a directory that is no checkout, and
// every probe run in it would climb into the parents and fail the whole gather.
// Its branch is still in the repository, so its commits are counted from there.
describe("gitGetWorktreeList with a prunable record", () => {
  const rootPath = "/repo/project";
  const brokenPath = `${rootPath}.worktrees/broken`;
  const prunableLine = "prunable gitdir file points to non-existent location";

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
  });

  function mockPreamble(record: string) {
    expectCommands(
      "git fetch --prune",
      "git --no-pager branch -r",
      'git for-each-ref "--format=%(refname:short) %(upstream:short)" refs/heads',
      "git branch --show-current",
      "git rev-parse --show-toplevel",
      "git worktree list --porcelain",
      "git symbolic-ref --short refs/remotes/origin/HEAD",
    );
    mockRun
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce(rootPath)
      .mockResolvedValueOnce(record)
      .mockResolvedValueOnce("origin/main");
  }

  it("counts its branch from the repository and runs nothing in the directory", async () => {
    mockPreamble(`${porcelainRecord(brokenPath, "broken")}${prunableLine}\n`);
    expectCommands("git rev-list --count origin/main..refs/heads/broken");
    mockRun.mockResolvedValueOnce("0");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree?.branchName).toBe("broken");
    expect(worktree?.pathExists).toBe(false);
    expect(worktree?.ahead).toBe(0);
    expect(worktree?.safeToRemove).toBe(true);
    expect(mockRun).toHaveBeenCalledWith(
      "git",
      ["rev-list", "--count", "origin/main..refs/heads/broken"],
      undefined,
    );
    for (const [, , options] of mockRun.mock.calls) {
      expect(options?.cwd).not.toBe(brokenPath);
    }
  });

  // The review of #372: before this, the missing-path clause let such a branch
  // through, and `cleanup` ran `branch -D` on commits that exist nowhere else.
  it("holds back a prunable branch that carries unmerged commits", async () => {
    mockPreamble(`${porcelainRecord(brokenPath, "broken")}${prunableLine}\n`);
    expectCommands(
      "git rev-list --count origin/main..refs/heads/broken",
      "git merge-tree --write-tree origin/main refs/heads/broken",
      "git rev-parse origin/main^{tree}",
    );
    mockRun
      .mockResolvedValueOnce("2")
      .mockResolvedValueOnce(OTHER_TREE_SHA)
      .mockResolvedValueOnce(BASE_TREE_SHA);

    const [worktree] = await gitGetWorktreeList();

    expect(worktree?.ahead).toBe(2);
    expect(worktree?.mergedInto).toBeUndefined();
    expect(worktree?.safeToRemove).toBe(false);
  });

  // #372 review: git calls a record whose whole directory is gone prunable too.
  // That one keeps the missing-path verdict it always had, uncounted.
  it("leaves a prunable record whose directory is gone uncounted and safe", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    mockPreamble(`${porcelainRecord(brokenPath, "broken")}${prunableLine}\n`);

    const [worktree] = await gitGetWorktreeList();

    expect(worktree?.prunable).toBeUndefined();
    expect(worktree?.ahead).toBeUndefined();
    expect(worktree?.safeToRemove).toBe(true);
    expect(mockRun).not.toHaveBeenCalledWith(
      "git",
      ["rev-list", "--count", "origin/main..refs/heads/broken"],
      undefined,
    );
  });

  it("counts a prunable branch with a live upstream against that upstream", async () => {
    expectCommands(
      "git fetch --prune",
      "git --no-pager branch -r",
      'git for-each-ref "--format=%(refname:short) %(upstream:short)" refs/heads',
      "git branch --show-current",
      "git rev-parse --show-toplevel",
      "git worktree list --porcelain",
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      "git rev-list --count broken@{u}..refs/heads/broken",
    );
    mockRun
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("origin/broken")
      .mockResolvedValueOnce("broken origin/broken")
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce(rootPath)
      .mockResolvedValueOnce(
        `${porcelainRecord(brokenPath, "broken")}${prunableLine}\n`,
      )
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("1");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree?.remoteExists).toBe(true);
    expect(worktree?.ahead).toBe(1);
    expect(worktree?.safeToRemove).toBe(false);
  });

  it("counts a prunable detached record from the commit git recorded for it", async () => {
    const sha = "abc1234abc1234abc1234abc1234abc1234abc1234";
    mockPreamble(
      `worktree ${brokenPath}\nHEAD ${sha}\ndetached\n${prunableLine}\n`,
    );
    expectCommands(`git rev-list --count origin/main..${sha}`);
    mockRun.mockResolvedValueOnce("0");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree?.branchName).toBe("(detached HEAD)");
    expect(worktree?.ahead).toBe(0);
    expect(mockRun).toHaveBeenCalledWith(
      "git",
      ["rev-list", "--count", `origin/main..${sha}`],
      undefined,
    );
  });
});

describe("gitGetWorktreeList ahead counting", () => {
  const rootPath = "/repo/project";
  const onePath = `${rootPath}.worktrees/feature/one`;

  // The six calls every run makes before the first worktree is looked at.
  function mockRunPreamble(tracking: string, remoteBranches = "") {
    mockRun
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(remoteBranches)
      .mockResolvedValueOnce(tracking)
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce(rootPath)
      .mockResolvedValueOnce(porcelainRecord(onePath, "feature/one"));
  }

  function expectPreamble() {
    expectCommands(
      "git fetch --prune",
      "git --no-pager branch -r",
      'git for-each-ref "--format=%(refname:short) %(upstream:short)" refs/heads',
      "git branch --show-current",
      "git rev-parse --show-toplevel",
      "git worktree list --porcelain",
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
  });

  // The incident, inverted. This is the assertion the whole feature exists to
  // make true: a never-pushed branch carrying one commit reports ahead: 1.
  it("counts ahead against the comparison base for a never-pushed branch", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      ...mergedProbeCommands(onePath),
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun.mockResolvedValueOnce("origin/main").mockResolvedValueOnce("1");
    mockMergedProbe(false);
    mockRun.mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.ahead).toBe(1);
    expect(worktree.aheadUnknownReason).toBeUndefined();
    expect(worktree.mergedInto).toBeUndefined();
  });

  // R3: `behind` stays undefined for a worktree with no upstream, by design
  // and not by accident. Counting it against the default branch would be
  // non-zero for nearly every worktree, and it is a conjunct of a safety
  // clause — cleanup would stop removing anything at all. Pinned so the next
  // clause written against `behind` cannot inherit the original trap quietly.
  it("leaves behind undefined for a branch with no upstream", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      ...mergedProbeCommands(onePath),
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun.mockResolvedValueOnce("origin/main").mockResolvedValueOnce("2");
    mockMergedProbe(false);
    mockRun.mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.behind).toBeUndefined();
    expect(worktree.ahead).toBe(2);
  });

  // The upstream arm is unchanged: where a branch tracks a remote that still
  // exists, both counts are taken against `@{u}` exactly as before.
  it("still counts both against the upstream where one exists", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count @{u}..HEAD (cwd: ${onePath})`,
      `git rev-list --count HEAD..@{u} (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one origin/feature/one", "  origin/feature/one");
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("3")
      .mockResolvedValueOnce("4")
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.ahead).toBe(3);
    expect(worktree.behind).toBe(4);
    expect(worktree.aheadUnknownReason).toBeUndefined();
  });

  // D5, first path: nothing resolved a base at all. The count is not taken —
  // git is never asked, because `rev-list --count ..HEAD` would answer 0 at
  // exit 0 — and the entry says why rather than looking like a clean worktree.
  it("reports why when no comparison base resolves, without asking git to count", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      "git config northguild.worktree.defaultSourceBranch",
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun
      .mockRejectedValueOnce(new Error("no origin/HEAD"))
      .mockRejectedValueOnce(new Error("key unset"))
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.ahead).toBeUndefined();
    expect(worktree.aheadUnknownReason).toContain("no comparison base");
    // The half of this test's name that the expectCommands harness cannot
    // carry: that list only warns on an undeclared call, so the assertion has
    // to be made here. Asking git at all is what produces the fabricated zero.
    const revListCalls = mockRun.mock.calls.filter(
      (call) => call[1]?.[0] === "rev-list",
    );
    expect(revListCalls).toHaveLength(0);
  });

  // D5, second path: a base resolved but names a ref git cannot find — a
  // defaultSourceBranch pointing at a deleted branch (R4). The rejection is
  // caught rather than failing the whole command, and the reason names the
  // base so the user can see which ref is wrong.
  it("reports the base by name when it will not resolve", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/gone..HEAD (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun
      .mockResolvedValueOnce("origin/gone")
      .mockRejectedValueOnce(new Error("unknown revision origin/gone"))
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.ahead).toBeUndefined();
    expect(worktree.aheadUnknownReason).toContain("origin/gone");
  });

  // The user-facing shape of the regression: a pull request was squash-merged,
  // the remote branch was deleted with it, and the worktree stayed behind
  // reporting seven commits ahead of main forever.
  it("marks a worktree merged when the base already holds its changes", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      ...mergedProbeCommands(onePath, "origin/main", { merged: true }),
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one origin/feature/one");
    mockRun.mockResolvedValueOnce("origin/main").mockResolvedValueOnce("7");
    mockMergedProbe(true);
    mockRun.mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.ahead).toBe(7);
    expect(worktree.mergedInto).toBe("origin/main");
    expect(worktree.safeToRemove).toBe(true);
  });

  // The #63 guard, which this must not spend. A branch carrying work that is
  // nowhere else answers `+`, and nothing about the verdict changes.
  it("leaves a worktree carrying unmerged work unsafe", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      ...mergedProbeCommands(onePath),
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun.mockResolvedValueOnce("origin/main").mockResolvedValueOnce("1");
    mockMergedProbe(false);
    mockRun.mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.mergedInto).toBeUndefined();
    expect(worktree.safeToRemove).toBe(false);
  });

  // #382: the base moved on a line next to the branch's diff before the squash
  // landed, so the squash commit's patch has different context and `cherry`
  // answers `+` for a branch that is fully merged. Asking whether merging it
  // would change anything is not fooled by context, so the patch is never
  // consulted.
  it("marks a worktree merged when the base moved around its change", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      ...mergedProbeCommands(onePath, "origin/main", { merged: true }),
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun.mockResolvedValueOnce("origin/main").mockResolvedValueOnce("9");
    mockMergedProbe(true);
    mockRun.mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.mergedInto).toBe("origin/main");
    expect(worktree.safeToRemove).toBe(true);
    expect(
      mockRun.mock.calls.filter((call) => call[1]?.[0] === "cherry"),
    ).toHaveLength(0);
  });

  // The fallback, reachable where the merge cannot be asked for: a squash that
  // carried a conflict fix leaves a merge that conflicts (exit 1), and a git
  // older than 2.38 does not know the flag. Both reject, and the patch
  // comparison still gets its say.
  it("falls back to patch equivalence when the merge cannot be taken", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      `git merge-tree --write-tree origin/main HEAD (cwd: ${onePath})`,
      `git merge-base origin/main HEAD (cwd: ${onePath})`,
      `git commit-tree HEAD^{tree} -p ${MERGE_BASE_SHA} -m "merged probe" (cwd: ${onePath})`,
      `git cherry origin/main ${PROBE_COMMIT_SHA} (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("4")
      .mockRejectedValueOnce(new Error("conflict"))
      .mockResolvedValueOnce(MERGE_BASE_SHA)
      .mockResolvedValueOnce(PROBE_COMMIT_SHA)
      .mockResolvedValueOnce(`- ${PROBE_COMMIT_SHA}`)
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.mergedInto).toBe("origin/main");
    expect(worktree.safeToRemove).toBe(true);
  });

  // A forward merge that matched and a reverse one that could not be taken is
  // a merge that gave no answer, so the patch comparison is asked.
  it("falls back to patch equivalence when only the reverse merge fails", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      `git merge-tree --write-tree origin/main HEAD (cwd: ${onePath})`,
      `git rev-parse origin/main^{tree} (cwd: ${onePath})`,
      `git merge-tree --write-tree HEAD origin/main (cwd: ${onePath})`,
      `git merge-base origin/main HEAD (cwd: ${onePath})`,
      `git commit-tree HEAD^{tree} -p ${MERGE_BASE_SHA} -m "merged probe" (cwd: ${onePath})`,
      `git cherry origin/main ${PROBE_COMMIT_SHA} (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("1")
      .mockResolvedValueOnce(BASE_TREE_SHA)
      .mockResolvedValueOnce(BASE_TREE_SHA)
      .mockRejectedValueOnce(new Error("conflict"))
      .mockResolvedValueOnce(MERGE_BASE_SHA)
      .mockResolvedValueOnce(PROBE_COMMIT_SHA)
      .mockResolvedValueOnce(`+ ${PROBE_COMMIT_SHA}`)
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.mergedInto).toBeUndefined();
    expect(worktree.safeToRemove).toBe(false);
  });

  // The #382 review: a merge driver that keeps one side (`merge=ours`) makes
  // the forward merge drop the branch's change and come back with the base's
  // tree. Merged the other way the branch's side is kept, so the reverse does
  // not match, and that is a no without asking the patch comparison.
  it("does not take a one-sided merge for merged", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      `git merge-tree --write-tree origin/main HEAD (cwd: ${onePath})`,
      `git rev-parse origin/main^{tree} (cwd: ${onePath})`,
      `git merge-tree --write-tree HEAD origin/main (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("1")
      .mockResolvedValueOnce(BASE_TREE_SHA)
      .mockResolvedValueOnce(BASE_TREE_SHA)
      .mockResolvedValueOnce(OTHER_TREE_SHA)
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.mergedInto).toBeUndefined();
    expect(worktree.safeToRemove).toBe(false);
  });

  // The #383 review: a branch squash-merged and then reverted on the base. The
  // merge is clean and would bring the change back, so it differs from the
  // base's tree, while `git cherry` would still find the squash commit's patch
  // and say `-`. A clean merge that differs is the stronger answer, and the
  // patch comparison is not asked to overrule it.
  it("does not let the patch comparison overrule a merge that changes the base", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      ...mergedProbeCommands(onePath),
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun.mockResolvedValueOnce("origin/main").mockResolvedValueOnce("2");
    mockMergedProbe(false);
    mockRun.mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.mergedInto).toBeUndefined();
    expect(worktree.safeToRemove).toBe(false);
    expect(
      mockRun.mock.calls.filter((call) => call[1]?.[0] === "cherry"),
    ).toHaveLength(0);
  });

  // Fails closed like every other unknown in this file: a probe that cannot
  // answer is not an answer of "merged". `git cherry` is the only unbounded
  // call in the gather, so this is also what a timeout looks like.
  it("leaves mergedInto unset when the probe cannot answer", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      `git merge-tree --write-tree origin/main HEAD (cwd: ${onePath})`,
      `git merge-base origin/main HEAD (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("3")
      .mockRejectedValueOnce(new Error("unrelated histories"))
      .mockRejectedValueOnce(new Error("no merge base"))
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.ahead).toBe(3);
    expect(worktree.mergedInto).toBeUndefined();
    expect(worktree.safeToRemove).toBe(false);
  });

  // R1: three subprocesses per worktree in a serial loop with four callers, so
  // the probe runs only where its answer can change a verdict. A branch whose
  // remote is still there is not removable whatever it carries.
  it("does not probe a branch whose remote branch still exists", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count @{u}..HEAD (cwd: ${onePath})`,
      `git rev-list --count HEAD..@{u} (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one origin/feature/one", "  origin/feature/one");
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("3")
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.mergedInto).toBeUndefined();
    expect(
      mockRun.mock.calls.filter((call) => call[1]?.[0] === "cherry"),
    ).toHaveLength(0);
  });

  // The other half of that gate: a counted zero is already disposable, so
  // there is nothing for a probe to add.
  it("does not probe a branch that is not ahead of its base", async () => {
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
    );
    mockRunPreamble("feature/one ");
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.safeToRemove).toBe(true);
    expect(
      mockRun.mock.calls.filter((call) => call[1]?.[0] === "merge-base"),
    ).toHaveLength(0);
  });

  // The base is one call for the whole run, not one per worktree — the loop is
  // serial and this gather has four callers. See §4.1 and §5 R1.
  it("resolves the comparison base once for a run covering two worktrees", async () => {
    const twoPath = `${rootPath}.worktrees/feature/two`;
    expectPreamble();
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      ...mergedProbeCommands(onePath),
      `git status -s (cwd: ${onePath})`,
      `git rev-list --count origin/main..HEAD (cwd: ${twoPath})`,
      `git status -s (cwd: ${twoPath})`,
    );
    mockRun
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(`feature/one ${EOL}feature/two `)
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce(rootPath)
      .mockResolvedValueOnce(
        [
          porcelainRecord(onePath, "feature/one"),
          porcelainRecord(twoPath, "feature/two"),
        ].join("\n"),
      )
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("1");
    mockMergedProbe(false);
    mockRun
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("");

    const worktrees = await gitGetWorktreeList();

    const symbolicRefCalls = mockRun.mock.calls.filter(
      (call) => call[1]?.[0] === "symbolic-ref",
    );
    expect(symbolicRefCalls).toHaveLength(1);
    expect(worktrees.map((wt) => wt.ahead)).toEqual([1, 0]);
  });
});

// §1 of UNPUSHED-COMMIT-GUARD-PLAN records that the same uncounted `ahead`
// disarmed two things, not one: the removal verdict AND the warning. `worktree
// remove` on a never-pushed branch asked a generic "Are you sure?" rather than
// naming the commits at risk, because `promptRemoval` reads `worktree.ahead`.
// Nothing covered this prompt before Phase 3, which is how it stayed disarmed.
// Every expected figure below is a line of `git diff --shortstat` output, and
// what decides it is git itself, not this parser: a file going from `a,b,c` to
// `a,X,c,d,e` removes b and adds X, d, e, which git prints as `1 file changed,
// 3 insertions(+), 1 deletion(-)` (confirmed against git on 2026-10-23, #39 §1
// and §8). git omits a clause whose count is zero, and prints nothing for an
// empty diff.
describe("gitGetChurn", () => {
  const worktreePath = "/repo/project.worktrees/feature/one";

  beforeEach(() => {
    vi.clearAllMocks();
    expectCommands(
      `git diff --shortstat --end-of-options origin/main...HEAD (cwd: ${worktreePath})`,
      `git diff --shortstat --end-of-options --stat...HEAD (cwd: ${worktreePath})`,
      `git diff --shortstat --end-of-options origin/gone...HEAD (cwd: ${worktreePath})`,
    );
  });

  it("reads files, insertions and deletions from git's shortstat line", async () => {
    mockRun.mockResolvedValueOnce(
      " 1 file changed, 3 insertions(+), 1 deletion(-)",
    );

    expect(await gitGetChurn(worktreePath, "origin/main")).toEqual({
      files: 1,
      insertions: 3,
      deletions: 1,
    });
  });

  it("reads plural clauses", async () => {
    mockRun.mockResolvedValueOnce(
      " 2 files changed, 12 insertions(+), 4 deletions(-)",
    );

    expect(await gitGetChurn(worktreePath, "origin/main")).toEqual({
      files: 2,
      insertions: 12,
      deletions: 4,
    });
  });

  // git's documented shortstat omits a zero clause, so absent is a taken zero.
  it("reads an omitted deletions clause as zero", async () => {
    mockRun.mockResolvedValueOnce(" 1 file changed, 1 insertion(+)");

    expect(await gitGetChurn(worktreePath, "origin/main")).toEqual({
      files: 1,
      insertions: 1,
      deletions: 0,
    });
  });

  it("reads an omitted insertions clause as zero", async () => {
    mockRun.mockResolvedValueOnce(" 1 file changed, 2 deletions(-)");

    expect(await gitGetChurn(worktreePath, "origin/main")).toEqual({
      files: 1,
      insertions: 0,
      deletions: 2,
    });
  });

  // git prints nothing, exit 0, for an empty diff: a taken zero.
  it("reads empty output as an empty diff", async () => {
    mockRun.mockResolvedValueOnce("");

    expect(await gitGetChurn(worktreePath, "origin/main")).toEqual({
      files: 0,
      insertions: 0,
      deletions: 0,
    });
  });

  // Confirmed against git on 2026-10-23 (#39 §8): a binary-only change counts
  // the file and no lines, and that is reported as git gives it.
  it("reports a binary-only change as files with no lines", async () => {
    mockRun.mockResolvedValueOnce(
      " 1 file changed, 0 insertions(+), 0 deletions(-)",
    );

    expect(await gitGetChurn(worktreePath, "origin/main")).toEqual({
      files: 1,
      insertions: 0,
      deletions: 0,
    });
  });

  // Every non-empty shortstat line carries the files clause, so output without
  // one is a format this parser does not know — not taken, never a zero (D4).
  // The line is the localised one raised in review of #133.
  it("is undefined when non-empty output carries no files clause", async () => {
    mockRun.mockResolvedValueOnce(
      " 1 Datei geändert, 3 Zeilen hinzugefügt(+), 1 Zeile entfernt(-)",
    );

    expect(await gitGetChurn(worktreePath, "origin/main")).toBeUndefined();
  });

  // R2: the base can be user config, so it must not be read as a flag. R3/D9:
  // the diff runs in the worktree under the probe's timeout.
  it("diffs three-dot in the worktree behind --end-of-options with a timeout", async () => {
    mockRun.mockResolvedValueOnce("");

    await gitGetChurn(worktreePath, "--stat");

    expect(mockRun).toHaveBeenCalledTimes(1);
    expect(mockRun).toHaveBeenCalledWith(
      "git",
      ["diff", "--shortstat", "--end-of-options", "--stat...HEAD"],
      { cwd: worktreePath, timeout: 10_000 },
    );
  });

  // git exits 128 for a base that does not resolve (#39 §1): the figure was
  // not taken, which is not zero.
  it("is undefined when git fails", async () => {
    mockRun.mockRejectedValueOnce(new Error("exit 128"));

    expect(await gitGetChurn(worktreePath, "origin/gone")).toBeUndefined();
  });
});

describe("gitGetWorktreeList churn", () => {
  const rootPath = "/repo/project";
  const onePath = `${rootPath}.worktrees/feature/one`;
  const SHORTSTAT = " 1 file changed, 3 insertions(+), 1 deletion(-)";
  const diffCommand = (cwd: string, base = "origin/main") =>
    `git diff --shortstat --end-of-options ${base}...HEAD (cwd: ${cwd})`;

  function mockRunPreamble(tracking = "feature/one ", remoteBranches = "") {
    mockRun
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(remoteBranches)
      .mockResolvedValueOnce(tracking)
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce(rootPath)
      .mockResolvedValueOnce(porcelainRecord(onePath, "feature/one"));
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    // The shared prefix of every run below; each test adds its own tail.
    expectCommands(
      "git fetch --prune",
      "git --no-pager branch -r",
      'git for-each-ref "--format=%(refname:short) %(upstream:short)" refs/heads',
      "git branch --show-current",
      "git rev-parse --show-toplevel",
      "git worktree list --porcelain",
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      "git config northguild.worktree.defaultSourceBranch",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
      diffCommand(onePath),
    );
  });

  // The count is the contract: the diff is one extra call per worktree that
  // has a directory and a base (#39 §8), and none without the option.
  it("makes exactly one more call per worktree with the option, none without", async () => {
    // preamble 6, comparison base 1, rev-list 1, status 1
    mockRunPreamble();
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("");
    await gitGetWorktreeList();
    expect(mockRun).toHaveBeenCalledTimes(9);

    vi.clearAllMocks();
    mockRunPreamble();
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("");
    await gitGetWorktreeList({ includeChurn: true });
    expect(mockRun).toHaveBeenCalledTimes(10);
  });

  it("leaves churn undefined without the option", async () => {
    mockRunPreamble();
    mockRun.mockResolvedValueOnce("origin/main").mockResolvedValueOnce("1");
    mockMergedProbe(false);
    mockRun.mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList();

    expect(worktree.churn).toBeUndefined();
  });

  it("takes churn for a worktree with commits ahead, against the base ahead used", async () => {
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${onePath})`,
      ...mergedProbeCommands(onePath),
      `git status -s (cwd: ${onePath})`,
      diffCommand(onePath),
    );
    mockRunPreamble();
    mockRun.mockResolvedValueOnce("origin/main").mockResolvedValueOnce("1");
    mockMergedProbe(false);
    mockRun.mockResolvedValueOnce("").mockResolvedValueOnce(SHORTSTAT);

    const [worktree] = await gitGetWorktreeList({ includeChurn: true });

    expect(worktree.churn).toEqual({ files: 1, insertions: 3, deletions: 1 });
  });

  // D3: a branch tracking a live remote is counted against @{u}, so its churn
  // is taken against @{u} too — the same commits the count describes.
  it("diffs against the upstream where ahead was counted against it", async () => {
    expectCommands(
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count @{u}..HEAD (cwd: ${onePath})`,
      `git rev-list --count HEAD..@{u} (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
      diffCommand(onePath, "@{u}"),
    );
    mockRunPreamble("feature/one origin/feature/one", "  origin/feature/one");
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("1")
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(SHORTSTAT);

    const [worktree] = await gitGetWorktreeList({ includeChurn: true });

    expect(worktree.churn).toEqual({ files: 1, insertions: 3, deletions: 1 });
    expect(mockRun).toHaveBeenLastCalledWith(
      "git",
      ["diff", "--shortstat", "--end-of-options", "@{u}...HEAD"],
      { cwd: onePath, timeout: 10_000 },
    );
  });

  // D4: not skipped where ahead is 0, so a probed empty worktree is {0,0,0}
  // and a never-probed one stays undefined.
  it("takes churn where ahead is zero", async () => {
    mockRunPreamble();
    mockRun
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList({ includeChurn: true });

    expect(worktree.ahead).toBe(0);
    expect(worktree.churn).toEqual({ files: 0, insertions: 0, deletions: 0 });
  });

  // D4: no base resolved, so there is nothing to diff against.
  it("takes no churn when no comparison base resolved", async () => {
    mockRunPreamble();
    mockRun
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("");

    const [worktree] = await gitGetWorktreeList({ includeChurn: true });

    expect(worktree.aheadUnknownReason).toContain("no comparison base");
    expect(worktree.churn).toBeUndefined();
    expect(mockRun).toHaveBeenCalledTimes(9);
  });

  // D4: no directory to run in.
  it("takes no churn for a worktree whose directory is gone", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    mockRunPreamble();
    mockRun.mockResolvedValueOnce("origin/main");

    const [worktree] = await gitGetWorktreeList({ includeChurn: true });

    expect(worktree.pathExists).toBe(false);
    expect(worktree.churn).toBeUndefined();
    expect(mockRun).toHaveBeenCalledTimes(7);
  });

  // R3: a failed diff is not zero, and it does not touch what describes ahead.
  it("leaves churn undefined when the diff fails, without touching ahead", async () => {
    mockRunPreamble();
    mockRun.mockResolvedValueOnce("origin/main").mockResolvedValueOnce("1");
    mockMergedProbe(false);
    mockRun
      .mockResolvedValueOnce("")
      .mockRejectedValueOnce(new Error("exit 128"));

    const [worktree] = await gitGetWorktreeList({ includeChurn: true });

    expect(worktree.churn).toBeUndefined();
    expect(worktree.ahead).toBe(1);
    expect(worktree.aheadUnknownReason).toBeUndefined();
  });
});

describe("gitRemoveWorktree prompt", () => {
  const rootPath = "/repo/project";
  const targetPath = `${rootPath}.worktrees/feature/one`;

  // gitRemoveWorktree asks for the current branch, then gathers the list, then
  // prompts. Everything up to the prompt is the gather this file already drives
  // through run() elsewhere.
  function mockUpToPrompt(
    aheadOrReason: string | "reject",
    { merged = false, status = "" }: { merged?: boolean; status?: string } = {},
  ) {
    expectCommands(
      "git branch --show-current",
      "git fetch --prune",
      "git --no-pager branch -r",
      'git for-each-ref "--format=%(refname:short) %(upstream:short)" refs/heads',
      "git rev-parse --show-toplevel",
      "git worktree list --porcelain",
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${targetPath})`,
      "git config northguild.worktree.defaultSourceBranch",
      ...mergedProbeCommands(targetPath, "origin/main", { merged }),
      `git status -s (cwd: ${targetPath})`,
    );

    mockRun
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("feature/one ")
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce(rootPath)
      .mockResolvedValueOnce(porcelainRecord(targetPath, "feature/one"));

    if (aheadOrReason === "reject") {
      // No base resolves at all, so the count is never taken.
      mockRun
        .mockRejectedValueOnce(new Error("no origin/HEAD"))
        .mockRejectedValueOnce(new Error("key unset"));
    } else {
      mockRun
        .mockResolvedValueOnce("origin/main")
        .mockResolvedValueOnce(aheadOrReason);
      // Only a branch that is ahead of a base is asked whether what it carries
      // is already there, so the probe rides the same arm as the count.
      if (aheadOrReason !== "0") {
        mockMergedProbe(merged);
      }
    }

    mockRun.mockResolvedValueOnce(status);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    // Declining keeps each test to the prompt itself; the removal path is
    // covered by the gitNukeWorktreeCmd block above.
    mockConfirm.mockResolvedValue(false);
  });

  // The incident's branch, at the prompt. This is §8 step 4.
  it("names the commits at risk on a never-pushed branch", async () => {
    mockUpToPrompt("1");

    await gitRemoveWorktree("feature/one");

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("1 commit ahead"),
      }),
    );
  });

  // The count is a plain interpolation, so the singular case is the one that
  // reads wrong — and one commit is the common shape for a branch just made.
  it("pluralises the commit count", async () => {
    mockUpToPrompt("4");

    await gitRemoveWorktree("feature/one");

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("4 commits ahead"),
      }),
    );
  });

  // The other side of the same honesty rule. A squash-merged branch is ahead of
  // its base by every commit it was squashed out of, and warning that those are
  // work at risk teaches the reader that this warning means nothing — which is
  // how the one that does mean something gets waved through.
  it("does not claim commits are at risk on a branch already merged", async () => {
    mockUpToPrompt("7", { merged: true });

    await gitRemoveWorktree("feature/one");

    const message = mockConfirm.mock.calls[0]?.[0]?.message;
    expect(message).not.toContain("ahead");
    expect(message).toBe("Are you sure you want to remove this worktree?");
  });

  // The disclosure half of D1: a count that could not be taken must not fall
  // through to a prompt that implies there is nothing to weigh.
  it("says so when the count could not be taken at all", async () => {
    mockUpToPrompt("reject");

    await gitRemoveWorktree("feature/one");

    const message = mockConfirm.mock.calls[0]?.[0]?.message;
    expect(message).toContain("could not be counted");
    expect(message).toContain("no comparison base");
  });

  // A counted zero is the one case that has nothing to disclose, and it must
  // still read as the ordinary confirmation rather than a warning.
  it("asks the plain question when the branch is known to carry nothing", async () => {
    mockUpToPrompt("0");

    await gitRemoveWorktree("feature/one");

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Are you sure you want to remove this worktree?",
      }),
    );
  });

  // #56, D4: a session the caller found leads whichever prompt applies, and the
  // prompt that applied before follows it unchanged. Expected strings are the
  // plan's D4 sentence followed by the prompts asserted above, character for
  // character. The session is handed in because the caller gathered it once for
  // its run (D5); this function must not look sessions up itself.
  describe("when the caller found a live agent session", () => {
    const busy: WorktreeAgent = { name: "busy-session", live: true };
    const notice =
      "An agent session (busy-session) is working in this worktree. ";

    it.each([
      [
        "a branch that is ahead",
        "1",
        {},
        "This branch is 1 commit ahead so you might lose some work. Are you sure you want to remove this worktree?",
      ],
      [
        "a count that could not be taken",
        "reject",
        {},
        "Unpushed commits could not be counted for this branch (no comparison base; set defaultSourceBranch or run git remote set-head origin --auto), so it may carry work that exists nowhere else. Are you sure you want to remove this worktree?",
      ],
      [
        "uncommitted changes",
        "0",
        { status: " M a.ts" },
        "This branch has 1 uncommitted change so you might lose some work. Are you sure you want to remove this worktree?",
      ],
      [
        "nothing to weigh",
        "0",
        {},
        "Are you sure you want to remove this worktree?",
      ],
    ])("leads the prompt for %s", async (_name, ahead, options, previous) => {
      mockUpToPrompt(ahead, options);
      const sessionsSpy = vi.spyOn(agent, "getAgentSessions");

      await gitRemoveWorktree("feature/one", { agent: busy });

      expect(mockConfirm.mock.calls[0]?.[0]?.message).toBe(
        `${notice}${previous}`,
      );
      expect(sessionsSpy).not.toHaveBeenCalled();
    });
  });

  it("fails naming -f, with no prompt, when non-interactive and not forced", async () => {
    setNonInteractive(true);
    mockUpToPrompt("1");

    await expect(gitRemoveWorktree("feature/one")).rejects.toMatchObject({
      message: "no default for confirmation to remove feature/one; pass -f",
      oclif: { exit: 2 },
    });
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("removes nothing when the prompt is declined", async () => {
    mockUpToPrompt("1");

    await gitRemoveWorktree("feature/one");

    const removeCalls = mockRun.mock.calls.filter(
      (call) => call[1]?.[0] === "worktree" && call[1]?.[1] === "remove",
    );
    expect(removeCalls).toHaveLength(0);
  });
});

/**
 * What the three removal helpers answer with.
 *
 * The values are the whole point: all three returned `void` before, so a caller
 * could not tell a removal that happened from one of the three ways these end
 * without touching anything — a branch that was not found, a declined
 * confirmation, and a removal whose command threw and was swallowed. A caller
 * acting on the removal afterwards (closing the Herdr space the checkout was
 * opened as) would otherwise act on all four alike.
 */
describe("what the removal helpers report", () => {
  const rootPath = "/repo/project";
  const branchName = "feature/one";
  const onePath = `${rootPath}.worktrees/feature/one`;

  function entry(
    overrides: Partial<WorktreeListEntry> = {},
  ): WorktreeListEntry {
    return {
      path: onePath,
      branchName,
      remote: "",
      remoteExists: false,
      pathExists: true,
      uncommittedChanges: 0,
      isCurrent: false,
      safeToRemove: true,
      ...overrides,
    };
  }

  /**
   * Every git call gitRemoveWorktree makes before it reaches the prompt, in
   * order: its own current-branch check, then the whole of gitGetWorktreeList
   * for one worktree tracking no remote — which, having no upstream, counts
   * ahead against the run's comparison base rather than `@{u}`, and skips the
   * behind count entirely.
   *
   * The count answers a **counted zero**, deliberately: these tests are about
   * what the helpers report, and an absent count would hold the worktree back
   * for a second reason and never reach the removal at all.
   */
  function mockLookupRun(listedBranch = branchName) {
    const listedPath = `${rootPath}.worktrees/${listedBranch}`;

    expectCommands(
      "git branch --show-current",
      "git fetch --prune",
      "git --no-pager branch -r",
      'git for-each-ref "--format=%(refname:short) %(upstream:short)" refs/heads',
      "git rev-parse --show-toplevel",
      "git worktree list --porcelain",
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count origin/main..HEAD (cwd: ${listedPath})`,
      `git status -s (cwd: ${listedPath})`,
      `git worktree remove ${onePath}`,
      `git worktree remove ${onePath} --force`,
      "git worktree prune",
      `git branch -D ${branchName}`,
    );

    mockRun
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce(rootPath)
      .mockResolvedValueOnce(porcelainRecord(listedPath, listedBranch))
      .mockResolvedValueOnce("origin/main")
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("");
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    mockConfirm.mockResolvedValue(true);
  });

  describe("gitNukeWorktree", () => {
    beforeEach(() => {
      expectCommands(
        `git worktree remove ${onePath}`,
        "git worktree prune",
        `git branch -D ${branchName}`,
      );
    });

    it("resolves when the removal went through", async () => {
      mockRun.mockResolvedValue("");

      await expect(
        gitNukeWorktree({ branchName, path: onePath }),
      ).resolves.toBeUndefined();
      expect(spinnerMocks.succeed).toHaveBeenCalledWith(
        `Worktree ${branchName} was removed.`,
      );
    });

    // git's reason is what a caller can act on, and under `--json` the error
    // document is the only place a script can read it.
    it("throws with git's reason when the removal failed", async () => {
      mockRun.mockRejectedValue(
        Object.assign(new Error("Command failed: git worktree remove"), {
          stderr:
            "fatal: '/repo.worktrees/x' contains modified or untracked files, use --force to delete it\n",
        }),
      );

      await expect(
        gitNukeWorktree({ branchName, path: onePath }),
      ).rejects.toThrow(
        `Could not remove the worktree ${branchName}: fatal: '/repo.worktrees/x' contains modified or untracked files, use --force to delete it`,
      );
      // One line says so — the command's error — not the spinner as well.
      expect(spinnerMocks.fail).not.toHaveBeenCalled();
      expect(spinnerMocks.stop).toHaveBeenCalled();
    });

    // A failed branch delete is the last command, and the only thing between it
    // and the message that says the worktree was removed.
    it("throws, and does not say it was removed, when the branch delete failed", async () => {
      mockRun.mockResolvedValueOnce("").mockRejectedValueOnce(
        Object.assign(new Error("Command failed: git branch -D"), {
          stderr: `error: cannot delete branch '${branchName}' used by worktree\n`,
        }),
      );

      await expect(
        gitNukeWorktree({ branchName, path: onePath }),
      ).rejects.toThrow(
        `Could not remove the worktree ${branchName}: error: cannot delete branch '${branchName}' used by worktree`,
      );
      expect(mockRun).toHaveBeenCalledTimes(2);
      // Any `succeed`, whatever its text, would claim the removal went through.
      expect(spinnerMocks.succeed).not.toHaveBeenCalled();
      expect(spinnerMocks.stop).toHaveBeenCalled();
    });

    it("falls back to Node's message when git printed nothing", async () => {
      mockRun.mockRejectedValue(new Error("spawn git ENOENT"));

      await expect(
        gitNukeWorktree({ branchName, path: onePath }),
      ).rejects.toThrow(
        `Could not remove the worktree ${branchName}: spawn git ENOENT`,
      );
    });
  });

  describe("gitRemoveWorktree", () => {
    it("answers with the entry it removed", async () => {
      mockLookupRun();
      mockRun.mockResolvedValue("");

      const removed = await gitRemoveWorktree(branchName);

      expect(removed).toMatchObject({ branchName, path: onePath });
    });

    it("answers undefined when the branch was not found", async () => {
      mockLookupRun("feature/other");

      await expect(gitRemoveWorktree(branchName)).resolves.toBeUndefined();
      expect(spinnerMocks.fail).toHaveBeenCalledWith(
        `Worktree ${branchName} not found.`,
      );
    });

    it("answers undefined when the confirmation was declined", async () => {
      mockLookupRun();
      mockConfirm.mockResolvedValue(false);

      await expect(gitRemoveWorktree(branchName)).resolves.toBeUndefined();
    });

    it("removes nothing when the confirmation was declined", async () => {
      // The undefined above has to mean "nothing was touched", not just
      // "nothing was reported".
      mockLookupRun();
      mockConfirm.mockResolvedValue(false);

      await gitRemoveWorktree(branchName);

      expect(mockRun).not.toHaveBeenCalledWith("git", [
        "worktree",
        "remove",
        onePath,
      ]);
    });

    it("throws, rather than answering undefined, when the removal itself failed", async () => {
      // Not a no-op like the two above: something was asked for and git
      // refused it, and the caller needs git's reason.
      mockLookupRun();
      mockRun.mockRejectedValue(
        Object.assign(new Error("Command failed: git worktree remove"), {
          stderr: "fatal: cannot remove a locked working tree\n",
        }),
      );

      await expect(gitRemoveWorktree(branchName)).rejects.toThrow(
        "fatal: cannot remove a locked working tree",
      );
    });

    it("refuses to remove the worktree it is standing in", async () => {
      expectCommands("git branch --show-current");
      mockRun.mockResolvedValueOnce(branchName);

      await expect(gitRemoveWorktree(branchName)).rejects.toThrow(
        `Cannot remove current worktree ${branchName}`,
      );
    });
  });

  describe("gitRemoveWorktreesWithProgress", () => {
    const twoPath = `${rootPath}.worktrees/feature/two`;
    const two = entry({ branchName: "feature/two", path: twoPath });

    beforeEach(() => {
      removalProgressMocks.isProgressEnabled.mockReturnValue(false);
      removalProgressMocks.countGone.mockReturnValue(0);
      expectCommands(
        `git worktree remove ${onePath} --force`,
        `git worktree remove ${twoPath} --force`,
        "git worktree prune",
        `git branch -D ${branchName}`,
        "git branch -D feature/two",
      );
    });

    // #214: a prune after the first removal used to drop git's record of the
    // second, whose directory was already gone, and its `remove` then failed
    // with "is not a working tree" — the branch survived and the run stopped.
    it("gets past a worktree whose directory is already gone, deleting its branch", async () => {
      vi.spyOn(fs, "existsSync").mockImplementation(
        (candidate) => candidate !== twoPath,
      );
      mockRun.mockResolvedValue("");

      await expect(
        gitRemoveWorktreesWithProgress([entry(), two]),
      ).resolves.toEqual([entry(), two]);

      expect(mockRun.mock.calls.map(([, args]) => args)).toEqual([
        ["worktree", "remove", onePath, "--force"],
        ["branch", "-D", branchName],
        ["worktree", "prune"],
        ["branch", "-D", "feature/two"],
      ]);
    });

    it("answers with the entries it got through", async () => {
      mockRun.mockResolvedValue("");

      await expect(
        gitRemoveWorktreesWithProgress([entry(), two]),
      ).resolves.toEqual([entry(), two]);
    });

    // The #144 batch: a detached worktree has no branch to delete, so it must
    // not throw and end the loop before the stale branch worktree behind it.
    it("gets through a detached worktree and on to the next", async () => {
      const detachedPath = `${rootPath}.worktrees/scratch`;
      const detached = entry({
        branchName: "(detached HEAD)",
        path: detachedPath,
      });
      expectCommands(`git worktree remove ${detachedPath} --force`);
      mockRun.mockResolvedValue("");

      await expect(
        gitRemoveWorktreesWithProgress([detached, two]),
      ).resolves.toEqual([detached, two]);
      expect(mockRun).not.toHaveBeenCalledWith("git", [
        "branch",
        "-D",
        "(detached HEAD)",
      ]);
    });

    it("answers with an empty list for an empty selection", async () => {
      await expect(gitRemoveWorktreesWithProgress([])).resolves.toEqual([]);
      expect(mockRun).not.toHaveBeenCalled();
    });

    // Pre-existing and deliberately unchanged: a throw aborts the loop, so the
    // entries already completed are lost with the exception rather than
    // returned. Pinned so the behaviour is a decision rather than a surprise.
    it("still aborts the whole loop when a removal throws", async () => {
      mockRun.mockRejectedValue(
        new Error("Command failed: git worktree remove"),
      );

      await expect(
        gitRemoveWorktreesWithProgress([entry(), two]),
      ).rejects.toThrow("Command failed: git worktree remove");
    });

    // The other half of the same gap, and the one the doc comment actually
    // leans on: the first removal succeeds, so an entry *has* accumulated by
    // the time the second throws — and it is lost with the exception rather
    // than returned. Throwing on the first entry alone would not show this.
    it("loses the entries it had already removed when a later one throws", async () => {
      // Two commands per worktree: remove, then branch -D.
      mockRun
        .mockResolvedValueOnce("")
        .mockResolvedValueOnce("")
        .mockRejectedValue(new Error("Command failed: git worktree remove"));

      const settled = await gitRemoveWorktreesWithProgress([
        entry(),
        two,
      ]).catch((thrown: unknown) => thrown);

      expect(settled).toBeInstanceOf(Error);
      expect(mockRun).toHaveBeenCalledWith("git", [
        "worktree",
        "remove",
        onePath,
        "--force",
      ]);
    });

    describe("with progress on", () => {
      beforeEach(() => {
        removalProgressMocks.isProgressEnabled.mockReturnValue(true);
        vi.spyOn(fs, "existsSync").mockReturnValue(true);
        mockRun.mockResolvedValue("");
      });

      it("counts nothing and draws nothing when progress is off", async () => {
        removalProgressMocks.isProgressEnabled.mockReturnValue(false);

        await gitRemoveWorktreesWithProgress([entry(), two]);

        expect(removalProgressMocks.measureTree).not.toHaveBeenCalled();
        expect(progressMocks.start).not.toHaveBeenCalled();
        expect(spinnerMocks.oraFactory).not.toHaveBeenCalled();
      });

      it("starts one bar whose total is the entries counted across worktrees", async () => {
        removalProgressMocks.measureTree
          .mockResolvedValueOnce({
            total: 120,
            checkpoints: [],
            coveredFraction: 0,
          })
          .mockResolvedValueOnce({
            total: 30,
            checkpoints: [],
            coveredFraction: 0,
          });

        await gitRemoveWorktreesWithProgress([entry(), two]);

        expect(spinnerMocks.oraFactory).toHaveBeenCalledWith("Counting files…");
        expect(removalProgressMocks.measureTree).toHaveBeenCalledWith(onePath);
        expect(removalProgressMocks.measureTree).toHaveBeenCalledWith(twoPath);
        expect(progressMocks.start).toHaveBeenCalledTimes(1);
        expect(progressMocks.start.mock.calls[0][0]).toBe(150);
        // Each finished worktree is credited its own weight.
        expect(progressMocks.update).toHaveBeenCalledWith(
          120,
          expect.anything(),
        );
        expect(progressMocks.update).toHaveBeenLastCalledWith(
          150,
          expect.anything(),
        );
        expect(progressMocks.stop).toHaveBeenCalledTimes(1);
      });

      it("labels the count entries, since it counts directories as well as files", async () => {
        removalProgressMocks.measureTree.mockResolvedValue({
          total: 10,
          checkpoints: [],
          coveredFraction: 0,
        });

        await gitRemoveWorktreesWithProgress([entry()]);

        expect(progressMocks.construct).toHaveBeenCalledWith(
          expect.objectContaining({
            format: expect.stringContaining("{value}/{total} entries"),
          }),
        );
      });

      it("weighs a worktree whose directory is gone as one entry", async () => {
        vi.spyOn(fs, "existsSync").mockImplementation(
          (candidate) => candidate !== twoPath,
        );
        removalProgressMocks.measureTree.mockResolvedValueOnce({
          total: 40,
          checkpoints: [],
          coveredFraction: 0,
        });

        await gitRemoveWorktreesWithProgress([entry(), two]);

        expect(removalProgressMocks.measureTree).toHaveBeenCalledTimes(1);
        expect(progressMocks.start.mock.calls[0][0]).toBe(41);
      });

      // #372 review: a directory that lost its `.git` is pruned, not deleted,
      // so walking it would draw a bar that nothing ever moves.
      it("weighs a kept directory with no .git as one entry", async () => {
        vi.spyOn(fs, "existsSync").mockImplementation(
          (candidate) => candidate !== `${twoPath}/.git`,
        );
        removalProgressMocks.measureTree.mockResolvedValueOnce({
          total: 40,
          checkpoints: [],
          coveredFraction: 0,
        });

        await gitRemoveWorktreesWithProgress([entry(), two]);

        expect(removalProgressMocks.measureTree).toHaveBeenCalledTimes(1);
        expect(removalProgressMocks.measureTree).not.toHaveBeenCalledWith(
          twoPath,
        );
        expect(progressMocks.start.mock.calls[0][0]).toBe(41);
      });

      it("falls back to a spinner line per worktree when the count throws, and still removes", async () => {
        removalProgressMocks.measureTree.mockRejectedValue(
          new Error("EACCES: permission denied"),
        );

        await expect(
          gitRemoveWorktreesWithProgress([entry(), two]),
        ).resolves.toEqual([entry(), two]);

        expect(progressMocks.start).not.toHaveBeenCalled();
        expect(spinnerMocks.oraFactory).toHaveBeenCalledWith(
          `Deleting ${branchName} (1/2)`,
        );
        expect(spinnerMocks.oraFactory).toHaveBeenCalledWith(
          "Deleting feature/two (2/2)",
        );
        expect(mockRun).toHaveBeenCalledWith("git", [
          "worktree",
          "remove",
          twoPath,
          "--force",
        ]);
      });

      it("stops the bar when a removal throws", async () => {
        removalProgressMocks.measureTree.mockResolvedValue({
          total: 10,
          checkpoints: [],
          coveredFraction: 0,
        });
        mockRun.mockRejectedValue(
          new Error("Command failed: git worktree remove"),
        );

        await expect(
          gitRemoveWorktreesWithProgress([entry(), two]),
        ).rejects.toThrow("Command failed: git worktree remove");

        expect(progressMocks.stop).toHaveBeenCalledTimes(1);
      });

      it("polls the watcher while git runs and never lets the bar pass the total", async () => {
        vi.useFakeTimers();
        try {
          removalProgressMocks.measureTree.mockResolvedValue({
            total: 10,
            checkpoints: [],
            coveredFraction: 0,
          });
          removalProgressMocks.countGone.mockReturnValue(99);
          mockRun.mockImplementation(
            () => new Promise((resolve) => setTimeout(() => resolve(""), 250)),
          );

          const running = gitRemoveWorktreesWithProgress([entry()]);
          await vi.advanceTimersByTimeAsync(1000);
          await running;

          const values = progressMocks.update.mock.calls
            .map(([value]) => value)
            .filter((value): value is number => typeof value === "number");
          // Polling happened: the watcher was read while git ran, and those
          // reads reached the bar before the final credit for the worktree.
          expect(removalProgressMocks.countGone).toHaveBeenCalled();
          expect(values.filter((value) => value === 10).length).toBeGreaterThan(
            1,
          );
          // The watcher said 99 of 10; the bar never went past the total.
          expect(Math.max(...values)).toBe(10);
        } finally {
          vi.useRealTimers();
        }
      });
    });
  });
});

describe("git fetch bounds", () => {
  it("leaves git's own prompting alone when a human is at the terminal", async () => {
    setNonInteractive(false);
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");

    await gitFetch();

    expect(runSpy.mock.calls[0][2]?.env).toBeUndefined();
  });

  it("forbids a credential prompt when non-interactive", async () => {
    setNonInteractive(true);
    const runSpy = vi.spyOn(cli, "run").mockResolvedValue("");

    await gitFetch();

    expect(runSpy).toHaveBeenCalledWith("git", ["fetch", "--prune"], {
      timeout: 60_000,
      env: { GIT_TERMINAL_PROMPT: "0" },
    });
  });

  it("names the call when the fetch is killed on timeout", async () => {
    vi.spyOn(cli, "run").mockRejectedValue(
      Object.assign(new Error("Command failed: git fetch --prune"), {
        killed: true,
        code: null,
      }),
    );

    await expect(gitFetch()).rejects.toThrow(
      "Git: git fetch --prune did not answer within 60s.",
    );
  });

  it("passes any other fetch failure through untouched", async () => {
    vi.spyOn(cli, "run").mockRejectedValue(
      Object.assign(new Error("Command failed: git fetch --prune"), {
        code: 128,
      }),
    );

    await expect(gitFetch()).rejects.toThrow(
      "Command failed: git fetch --prune",
    );
  });
});

// Fixture bytes are `git worktree list --porcelain` output (git 2.56.0) from a
// scratch repository at ".../space demo/proj" with linked worktrees created by
// `git worktree add`; only the leading directory is shortened. The expected
// paths are the paths that were passed to `git worktree add`, and the expected
// branch names are the ones passed to `-b`. The record layout is the one in
// git-worktree(1) "Porcelain Format".
describe("gitGetWorktrees", () => {
  const rootPath = "/home/dev/space demo/proj";
  const treesPath = `${rootPath}.worktrees`;
  const hash = "eb6c1c8b1fb56781b1947be18b3627f06f2d6bde";

  // Records are separated by a blank line, as git prints them.
  function porcelain(...records: string[][]): string {
    return `${records.map((lines) => lines.join("\n")).join("\n\n")}\n`;
  }

  const mainRecord = [
    `worktree ${rootPath}`,
    `HEAD ${hash}`,
    "branch refs/heads/main",
  ];

  function linked(path: string, branch: string, ...extra: string[]): string[] {
    return [
      `worktree ${path}`,
      `HEAD ${hash}`,
      `branch refs/heads/${branch}`,
      ...extra,
    ];
  }

  function mockList(stdout: string, currentBranch = "main") {
    mockRun
      .mockResolvedValueOnce(currentBranch)
      .mockResolvedValueOnce(rootPath)
      .mockResolvedValueOnce(stdout);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    expectCommands(
      "git branch --show-current",
      "git rev-parse --show-toplevel",
      "git worktree list --porcelain",
    );
  });

  it("asks git for the porcelain format", async () => {
    mockList(porcelain(mainRecord));

    await gitGetWorktrees();

    expect(mockRun).toHaveBeenCalledWith("git", [
      "worktree",
      "list",
      "--porcelain",
    ]);
  });

  it("lists a worktree of a repository whose own path contains a space", async () => {
    mockList(
      porcelain(
        mainRecord,
        linked(`${treesPath}/feature/test`, "feature/test"),
      ),
    );

    expect(await gitGetWorktrees()).toEqual([
      {
        path: `${treesPath}/feature/test`,
        branchName: "feature/test",
        pathExists: true,
        isCurrent: false,
      },
    ]);
  });

  // Standing in a detached worktree, `--show-current` prints nothing, so the
  // current one is told by its path. The reviewer of #148 showed git removes
  // the cwd without complaint, so listing it would let `remove .` delete it.
  it("holds back the detached worktree you are standing in, by its path", async () => {
    const here = `${treesPath}/d1`;
    const detached = (path: string) => [
      `worktree ${path}`,
      `HEAD ${hash}`,
      "detached",
    ];
    function mockFromHere() {
      mockRun
        .mockResolvedValueOnce("")
        .mockResolvedValueOnce(here)
        .mockResolvedValueOnce(`${rootPath}/.git/worktrees/d1`)
        .mockResolvedValueOnce(
          porcelain(mainRecord, detached(here), detached(`${treesPath}/d2`)),
        )
        .mockResolvedValueOnce(here);
    }
    expectCommands("git rev-parse --absolute-git-dir");

    mockFromHere();
    expect(await gitGetWorktrees()).toEqual([
      {
        path: `${treesPath}/d2`,
        branchName: "(detached HEAD)",
        pathExists: true,
        isCurrent: false,
      },
    ]);
    mockFromHere();
    expect(await gitGetWorktrees({ includeCurrent: true })).toMatchObject([
      { path: here, isCurrent: true },
      { path: `${treesPath}/d2`, isCurrent: false },
    ]);
  });

  it("leaves out a worktree under a sibling directory that shares the root prefix", async () => {
    mockList(
      porcelain(
        mainRecord,
        linked(`${treesPath}-old/stale`, "stale"),
        linked(`${treesPath}/fresh`, "fresh"),
      ),
    );

    expect(await gitGetWorktrees()).toMatchObject([
      { path: `${treesPath}/fresh`, branchName: "fresh" },
    ]);
  });

  it("keeps a worktree directory that contains a space", async () => {
    mockList(porcelain(mainRecord, linked(`${treesPath}/has space`, "spaced")));

    expect(await gitGetWorktrees()).toMatchObject([
      { path: `${treesPath}/has space`, branchName: "spaced" },
    ]);
  });

  it("keeps an apostrophe in the path", async () => {
    mockList(porcelain(mainRecord, linked(`${treesPath}/o'brien`, "obrien")));

    expect(await gitGetWorktrees()).toMatchObject([
      { path: `${treesPath}/o'brien`, branchName: "obrien" },
    ]);
  });

  it("keeps a non-ASCII path as git prints it", async () => {
    mockList(porcelain(mainRecord, linked(`${treesPath}/ünï`, "uni")));

    expect(await gitGetWorktrees()).toMatchObject([
      { path: `${treesPath}/ünï`, branchName: "uni" },
    ]);
  });

  it("does not trim leading or trailing spaces from a path", async () => {
    mockList(
      porcelain(
        mainRecord,
        [`worktree ${treesPath}/ lead trail `, `HEAD ${hash}`, "detached"],
        linked(`${treesPath}/after`, "after"),
      ),
    );

    expect((await gitGetWorktrees()).map(({ path }) => path)).toEqual([
      `${treesPath}/ lead trail `,
      `${treesPath}/after`,
    ]);
  });

  it("lists a locked worktree, with or without a reason", async () => {
    mockList(
      porcelain(
        mainRecord,
        linked(`${treesPath}/lockd`, "lockd", "locked on usb"),
        linked(`${treesPath}/lockednr`, "lockednr", "locked"),
      ),
    );

    expect(await gitGetWorktrees()).toMatchObject([
      { path: `${treesPath}/lockd`, branchName: "lockd" },
      { path: `${treesPath}/lockednr`, branchName: "lockednr" },
    ]);
  });

  it("lists a prunable worktree", async () => {
    mockList(
      porcelain(
        mainRecord,
        linked(
          `${treesPath}/prun`,
          "prun",
          "prunable gitdir file points to non-existent location",
        ),
      ),
    );
    vi.spyOn(fs, "existsSync").mockReturnValue(false);

    // The directory is gone, which git also calls prunable. It keeps the
    // missing-path verdict it always had, so it is not marked (#372 review).
    expect(await gitGetWorktrees()).toEqual([
      {
        path: `${treesPath}/prun`,
        branchName: "prun",
        pathExists: false,
        isCurrent: false,
      },
    ]);
  });

  it("marks a prunable worktree whose directory is still on disk", async () => {
    mockList(
      porcelain(
        mainRecord,
        linked(
          `${treesPath}/prun`,
          "prun",
          "prunable gitdir file points to non-existent location",
        ),
      ),
    );
    vi.spyOn(fs, "existsSync").mockReturnValue(true);

    expect(await gitGetWorktrees()).toEqual([
      {
        path: `${treesPath}/prun`,
        branchName: "prun",
        pathExists: false,
        prunable: true,
        head: hash,
        isCurrent: false,
      },
    ]);
  });

  it("labels a detached worktree with git's own words", async () => {
    mockList(
      porcelain(mainRecord, [
        `worktree ${treesPath}/det`,
        `HEAD ${hash}`,
        "detached",
      ]),
    );

    expect(await gitGetWorktrees()).toMatchObject([
      { path: `${treesPath}/det`, branchName: "(detached HEAD)" },
    ]);
  });

  it("drops a bare record without throwing", async () => {
    mockList(
      porcelain(
        [`worktree ${treesPath}.git`, "bare"],
        linked(`${treesPath}/x`, "bx"),
      ),
    );

    expect(await gitGetWorktrees()).toMatchObject([
      { path: `${treesPath}/x`, branchName: "bx" },
    ]);
  });

  it("skips the current branch unless includeCurrent is set", async () => {
    const stdout = porcelain(
      mainRecord,
      linked(`${treesPath}/one`, "one"),
      linked(`${treesPath}/two`, "two"),
    );

    mockList(stdout, "one");
    expect(
      (await gitGetWorktrees()).map(({ branchName }) => branchName),
    ).toEqual(["two"]);

    mockList(stdout, "one");
    const all = await gitGetWorktrees({ includeCurrent: true });
    expect(
      all.map(({ branchName, isCurrent }) => [branchName, isCurrent]),
    ).toEqual([
      ["one", true],
      ["two", false],
    ]);
  });
});

// Expected values come from the porcelain layout in git-worktree(1) "Porcelain
// Format" and from the root convention `<root>.worktrees/` that gitGetWorktrees
// already filters on: a path is "in the root" when it sits under that directory,
// so the main checkout (at `<root>` itself) is not.
describe("gitFindBranchCheckout", () => {
  const rootPath = "/home/dev/proj";
  const treesPath = `${rootPath}.worktrees`;
  const hash = "eb6c1c8b1fb56781b1947be18b3627f06f2d6bde";

  function porcelain(...records: string[][]): string {
    return `${records.map((lines) => lines.join("\n")).join("\n\n")}\n`;
  }

  function record(path: string, branch: string): string[] {
    return [`worktree ${path}`, `HEAD ${hash}`, `branch refs/heads/${branch}`];
  }

  function mockList(stdout: string) {
    mockRun.mockResolvedValueOnce(rootPath).mockResolvedValueOnce(stdout);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    expectCommands(
      "git rev-parse --show-toplevel",
      "git worktree list --porcelain",
    );
  });

  it("finds a branch checked out in the worktrees root", async () => {
    mockList(
      porcelain(record(rootPath, "main"), record(`${treesPath}/feat`, "feat")),
    );

    expect(await gitFindBranchCheckout("feat")).toEqual({
      path: `${treesPath}/feat`,
      pathExists: true,
      inWorktreesRoot: true,
    });
  });

  it("reports a missing directory without dropping the match", async () => {
    mockList(porcelain(record(`${treesPath}/gone`, "gone")));
    vi.spyOn(fs, "existsSync").mockReturnValue(false);

    expect(await gitFindBranchCheckout("gone")).toEqual({
      path: `${treesPath}/gone`,
      pathExists: false,
      inWorktreesRoot: true,
    });
  });

  it("finds a branch checked out outside the root, such as the main checkout", async () => {
    mockList(porcelain(record(rootPath, "main")));

    expect(await gitFindBranchCheckout("main")).toEqual({
      path: rootPath,
      pathExists: true,
      inWorktreesRoot: false,
    });
  });

  it("does not treat a sibling directory sharing the root prefix as inside it", async () => {
    mockList(porcelain(record(`${treesPath}-old/x`, "x")));

    expect(await gitFindBranchCheckout("x")).toMatchObject({
      inWorktreesRoot: false,
    });
  });

  it("returns undefined when no worktree has the branch", async () => {
    mockList(porcelain(record(rootPath, "main")));

    expect(await gitFindBranchCheckout("nope")).toBeUndefined();
  });

  it("matches the exact name, not a prefix or a suffix", async () => {
    mockList(
      porcelain(
        record(`${treesPath}/feature/a-b`, "feature/a-b"),
        record(`${treesPath}/a`, "a"),
      ),
    );

    expect(await gitFindBranchCheckout("feature/a")).toBeUndefined();
  });

  it("never matches a detached record, whose label no branch name can equal", async () => {
    mockList(
      porcelain([`worktree ${treesPath}/det`, `HEAD ${hash}`, "detached"]),
    );

    expect(await gitFindBranchCheckout("det")).toBeUndefined();
  });

  it("keeps a path containing spaces whole", async () => {
    mockList(porcelain(record(`${treesPath}/has space`, "spaced")));

    expect(await gitFindBranchCheckout("spaced")).toMatchObject({
      path: `${treesPath}/has space`,
      inWorktreesRoot: true,
    });
  });
});

// The three helpers the project config loader reads git through. The stderr
// strings are what git 2.x prints, captured by hand from a scratch repository:
// both a missing path and a missing ref exit 128, and only the message differs.
describe("gitResolveOriginHead", () => {
  beforeEach(() => {
    expectCommands("git symbolic-ref --short refs/remotes/origin/HEAD");
  });

  it("returns the ref origin/HEAD points at", async () => {
    vi.spyOn(cli, "run").mockResolvedValueOnce("origin/main");

    expect(await gitResolveOriginHead()).toBe("origin/main");
  });

  it("returns an empty string when origin/HEAD is not set", async () => {
    vi.spyOn(cli, "run").mockRejectedValueOnce(
      new Error("ref refs/remotes/origin/HEAD is not a symbolic ref"),
    );

    expect(await gitResolveOriginHead()).toBe("");
  });
});

describe("gitReadBlobAtRef", () => {
  it("returns the file's contents when the ref holds it", async () => {
    const spy = vi
      .spyOn(cli, "runCapturing")
      .mockResolvedValueOnce({ stdout: "a: 1", stderr: "", exitCode: 0 });

    const blob = await gitReadBlobAtRef("origin/main", ".worktree.yml");

    // Untrimmed: leading blank lines count towards the line numbers an error cites.
    expect(spy).toHaveBeenCalledWith(
      "git",
      ["show", "origin/main:.worktree.yml"],
      { trim: false },
    );
    expect(blob).toEqual({ status: "found", content: "a: 1" });
  });

  it("reports an empty file as found with empty content", async () => {
    vi.spyOn(cli, "runCapturing").mockResolvedValueOnce({
      stdout: "",
      stderr: "",
      exitCode: 0,
    });

    expect(await gitReadBlobAtRef("origin/main", ".worktree.yml")).toEqual({
      status: "found",
      content: "",
    });
  });

  it("reports an absent path when the ref exists but the path does not", async () => {
    vi.spyOn(cli, "runCapturing").mockResolvedValueOnce({
      stdout: "",
      stderr: "fatal: path '.worktree.yml' does not exist in 'origin/main'",
      exitCode: 128,
    });

    expect(await gitReadBlobAtRef("origin/main", ".worktree.yml")).toEqual({
      status: "absent-path",
    });
  });

  it("reports an absent ref when the ref does not resolve", async () => {
    vi.spyOn(cli, "runCapturing").mockResolvedValueOnce({
      stdout: "",
      stderr: "fatal: invalid object name 'origin/gone'.",
      exitCode: 128,
    });

    expect(await gitReadBlobAtRef("origin/gone", ".worktree.yml")).toEqual({
      status: "absent-ref",
    });
  });

  it("throws on a failure that is neither, instead of calling it absent", async () => {
    vi.spyOn(cli, "runCapturing").mockResolvedValueOnce({
      stdout: "",
      stderr: "fatal: not a git repository",
      exitCode: 128,
    });

    await expect(
      gitReadBlobAtRef("origin/main", ".worktree.yml"),
    ).rejects.toThrow("not a git repository");
  });
});

describe("gitHasOriginRemote", () => {
  it("is true when git can name origin's url", async () => {
    const spy = vi
      .spyOn(cli, "runCapturing")
      .mockResolvedValueOnce({ stdout: "u", stderr: "", exitCode: 0 });

    expect(await gitHasOriginRemote()).toBe(true);
    expect(spy).toHaveBeenCalledWith("git", ["remote", "get-url", "origin"]);
  });

  it("is false when there is no origin", async () => {
    vi.spyOn(cli, "runCapturing").mockResolvedValueOnce({
      stdout: "",
      stderr: "error: No such remote 'origin'",
      exitCode: 2,
    });

    expect(await gitHasOriginRemote()).toBe(false);
  });
});

describe("gitGetTopLevelPath", () => {
  it("asks git for the current worktree's top level", async () => {
    expectCommands("git rev-parse --show-toplevel");
    vi.spyOn(cli, "run").mockResolvedValueOnce("/work/repo.worktrees/x");

    expect(await gitGetTopLevelPath()).toBe("/work/repo.worktrees/x");
  });
});

// D4 is the only source of these answers: a canceled issue makes a worktree
// removable in exactly one place, a live remote with every commit on it, and
// nowhere else. Every other row is the answer isSafeToRemove gave before the
// signal existed (CLEANUP-DATA-LOSS-PLAN §3), written out here by hand.
describe("isSafeToRemove with an issue signal", () => {
  const canceled: WorktreeIssue = {
    provider: "linear",
    key: "ENG-1",
    state: "canceled",
    remoteConfirmed: true,
  };

  function liveRemote(
    overrides: Partial<WorktreeListEntry> = {},
  ): WorktreeListEntry {
    return {
      path: "/repo/project.worktrees/test",
      branchName: "feature/test",
      pathExists: true,
      remote: "origin/feature/test",
      remoteExists: true,
      ahead: 0,
      behind: 0,
      uncommittedChanges: 0,
      issue: canceled,
      ...overrides,
    };
  }

  it.each<[string, Partial<WorktreeListEntry>, boolean]>([
    ["canceled, live remote, ahead 0", {}, true],
    ["canceled, live remote, ahead 0, behind 5", { behind: 5 }, true],
    [
      "canceled, ahead 0, remote did not confirm the tip",
      { issue: { ...canceled, remoteConfirmed: false } },
      false,
    ],
    [
      "canceled, ahead 0, confirmation never taken",
      { issue: { ...canceled, remoteConfirmed: undefined } },
      false,
    ],
    ["canceled, live remote, ahead 3", { ahead: 3 }, false],
    ["canceled, live remote, ahead never counted", { ahead: undefined }, false],
    [
      "canceled, live remote, ahead 3 but mergedInto set (merged is the other clause's word)",
      { ahead: 3, mergedInto: "origin/main" },
      false,
    ],
    [
      "canceled, live remote, uncommitted changes",
      { uncommittedChanges: 2 },
      false,
    ],
    [
      "canceled, live remote, a live agent",
      { agent: { name: "a", pid: 1, live: true } },
      false,
    ],
    [
      "canceled, no remote, unmerged commits",
      { remote: "", remoteExists: false, ahead: 4 },
      false,
    ],
    [
      "canceled, gone remote, unmerged commits",
      { remoteExists: false, ahead: 4 },
      false,
    ],
    ["canceled, directory gone", { pathExists: false, ahead: undefined }, true],
  ])("%s", (_name, overrides, expected) => {
    expect(isSafeToRemove(liveRemote(overrides))).toBe(expected);
  });

  // Linear's documented state types other than canceled (plan §2 vocabulary).
  // Each row is confirmed and level with its remote, so the state is the only
  // thing that can make it false.
  it.each([
    "triage",
    "backlog",
    "unstarted",
    "started",
    "completed",
    "duplicate",
  ])("a %s issue on a live remote keeps today's answer, false", (state) => {
    expect(isSafeToRemove(liveRemote({ issue: { ...canceled, state } }))).toBe(
      false,
    );
  });

  it("a record with no state keeps today's answer on a live remote", () => {
    expect(
      isSafeToRemove(
        liveRemote({ issue: { provider: "linear", key: "ENG-1" } }),
      ),
    ).toBe(false);
  });

  it("no issue keeps today's answer on a live remote", () => {
    expect(isSafeToRemove(liveRemote({ issue: undefined }))).toBe(false);
  });

  it("a non-canceled issue changes nothing where carriesNoKnownWork already decides", () => {
    expect(
      isSafeToRemove(
        liveRemote({
          remote: "",
          remoteExists: false,
          issue: { provider: "linear", key: "ENG-1", state: "started" },
        }),
      ),
    ).toBe(true);
  });
});

describe("gitGetWorktreeList issue link", () => {
  const rootPath = "/repo/project";
  const onePath = `${rootPath}.worktrees/feature/one`;
  const twoPath = `${rootPath}.worktrees/feature/two`;

  // Two worktrees. feature/one tracks a remote that still exists and is level
  // with it; feature/two tracks nothing and is not ahead of the base.
  function mockTwoWorktrees() {
    mockRun
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("  origin/feature/one")
      .mockResolvedValueOnce("feature/one origin/feature/one\nfeature/two ")
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce(rootPath)
      .mockResolvedValueOnce(
        [
          porcelainRecord(onePath, "feature/one"),
          porcelainRecord(twoPath, "feature/two"),
        ].join("\n"),
      )
      .mockResolvedValueOnce("origin/main")
      // feature/one: ahead 0, behind 4, then status
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("4")
      .mockResolvedValueOnce("")
      // feature/two: ahead 0, then status
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("");
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    mockRun.mockReset();
    expectCommands(
      "git fetch --prune",
      "git --no-pager branch -r",
      'git for-each-ref "--format=%(refname:short) %(upstream:short)" refs/heads',
      "git branch --show-current",
      "git rev-parse --show-toplevel",
      "git worktree list --porcelain",
      "git symbolic-ref --short refs/remotes/origin/HEAD",
      `git rev-list --count @{u}..HEAD (cwd: ${onePath})`,
      `git rev-list --count HEAD..@{u} (cwd: ${onePath})`,
      `git status -s (cwd: ${onePath})`,
      `git rev-list --count origin/main..HEAD (cwd: ${twoPath})`,
      `git status -s (cwd: ${twoPath})`,
    );
    mockTwoWorktrees();
  });

  // The list is also what `remove` calls. With no option the argv sequence is
  // the one written out here by hand from the code before this change, and no
  // `git config` of any form is among it.
  it("issues exactly the same git calls as before, and no git config, without options", async () => {
    const gather = vi.spyOn(issueLink, "gatherIssueLinks");

    const worktrees = await gitGetWorktreeList();

    expect(mockRun.mock.calls.map(([file, args]) => [file, ...args])).toEqual([
      ["git", "fetch", "--prune"],
      ["git", "--no-pager", "branch", "-r"],
      [
        "git",
        "for-each-ref",
        "--format=%(refname:short) %(upstream:short)",
        "refs/heads",
      ],
      ["git", "branch", "--show-current"],
      ["git", "rev-parse", "--show-toplevel"],
      ["git", "worktree", "list", "--porcelain"],
      ["git", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
      ["git", "rev-list", "--count", "@{u}..HEAD"],
      ["git", "rev-list", "--count", "HEAD..@{u}"],
      ["git", "status", "-s"],
      ["git", "rev-list", "--count", "origin/main..HEAD"],
      ["git", "status", "-s"],
    ]);
    const configCalls = [...mockRun.mock.calls, ...mockRunCapturing.mock.calls]
      .map(([file, args]) => [file, ...args].join(" "))
      .filter((call) => /\bconfig\b/.test(call));
    expect(configCalls).toEqual([]);
    expect(gather).not.toHaveBeenCalled();
    expect(worktrees.map((wt) => wt.issue)).toEqual([undefined, undefined]);
  });

  it("gathers once, passes the warning handler, and sets issue by branch name", async () => {
    const onIssueWarning = vi.fn();
    const gather = vi.spyOn(issueLink, "gatherIssueLinks").mockResolvedValue(
      new Map([
        [
          "feature/one",
          {
            provider: "linear",
            key: "ENG-1",
            state: "canceled",
            remoteConfirmed: true,
          },
        ],
      ]),
    );

    const worktrees = await gitGetWorktreeList({
      includeIssues: true,
      onIssueWarning,
    });

    expect(gather).toHaveBeenCalledTimes(1);
    expect(gather).toHaveBeenCalledWith({
      lookup: true,
      warnWithoutKey: false,
      onWarning: onIssueWarning,
      runGit: expect.any(Function),
    });
    expect(worktrees.map((wt) => wt.issue)).toEqual([
      {
        provider: "linear",
        key: "ENG-1",
        state: "canceled",
        remoteConfirmed: true,
      },
      undefined,
    ]);

    // The runner handed to the gather is the bounded one `gitFetch` uses, not a
    // bare `run`: a dead remote must not hang cleanup (§2).
    mockRun.mockClear();
    mockRun.mockResolvedValue("");
    const { runGit } = gather.mock.calls[0]?.[0] ?? {};
    await runGit?.(["ls-remote", "--heads", "--end-of-options", "origin"]);
    expect(mockRun).toHaveBeenCalledWith(
      "git",
      ["ls-remote", "--heads", "--end-of-options", "origin"],
      expect.objectContaining({ timeout: 60_000 }),
    );
    setNonInteractive(true);
    await runGit?.(["ls-remote", "--heads", "--end-of-options", "origin"]);
    expect(mockRun).toHaveBeenLastCalledWith(
      "git",
      ["ls-remote", "--heads", "--end-of-options", "origin"],
      expect.objectContaining({ env: { GIT_TERMINAL_PROMPT: "0" } }),
    );
    // feature/one tracks a live remote, level with it: the canceled clause is
    // what makes it removable (D4). feature/two is removable on its own count.
    expect(worktrees.map((wt) => wt.safeToRemove)).toEqual([true, true]);
  });

  it("leaves a live-remote worktree unremovable when the issue is not canceled", async () => {
    vi.spyOn(issueLink, "gatherIssueLinks").mockResolvedValue(
      new Map([
        [
          "feature/one",
          {
            provider: "linear",
            key: "ENG-1",
            state: "started",
            remoteConfirmed: true,
          },
        ],
      ]),
    );

    const worktrees = await gitGetWorktreeList({ includeIssues: true });

    expect(worktrees.map((wt) => wt.safeToRemove)).toEqual([false, true]);
  });

  it("asks the gather to warn about a missing key only when the caller does (D8)", async () => {
    const gather = vi
      .spyOn(issueLink, "gatherIssueLinks")
      .mockResolvedValue(new Map());

    await gitGetWorktreeList({
      includeIssues: true,
      warnWithoutIssueKey: true,
    });

    expect(gather).toHaveBeenCalledWith(
      expect.objectContaining({ lookup: true, warnWithoutKey: true }),
    );
  });

  it("does not need a warning handler", async () => {
    const gather = vi
      .spyOn(issueLink, "gatherIssueLinks")
      .mockResolvedValue(new Map());

    await gitGetWorktreeList({ includeIssues: true });

    expect(gather).toHaveBeenCalledTimes(1);
  });
});

// WORKTREE-RENAME plan §4.3 (the preflight table) and §4.1 (what git does) are
// where every expected message and value below comes from; none is read back
// out of gitPlanWorktreeRename. The "not found", "no new name" and "live
// agent" rows belong to the command (phase 3) and are not asserted here.
describe("gitPlanWorktreeRename", () => {
  const trees = "/home/dev/proj.worktrees";
  const target = {
    branchName: "feature/x",
    path: `${trees}/feature/x`,
    pathExists: true,
  };
  const branches = ["main", "feature/x", "other"];

  // The paths that exist on disk. Anything else is absent.
  let existing: Set<string>;

  // What execFile rejects with for the real `git check-ref-format --branch -x`
  // (run again and read: exit 128, that stderr, and it in the message).
  function gitRefuses(name: string) {
    const stderr = `fatal: '${name}' is not a valid branch name\n`;
    return Object.assign(
      new Error(
        `Command failed: git check-ref-format --branch ${name}\n${stderr}`,
      ),
      { code: 128, stderr },
    );
  }

  async function refusal(
    newName: string,
    options: { worktree?: typeof target; branches?: string[] } = {},
  ): Promise<unknown> {
    try {
      await gitPlanWorktreeRename(
        options.worktree ?? target,
        newName,
        options.branches ?? branches,
        trees,
        isValidBranchName,
      );
    } catch (error) {
      return error;
    }
    return undefined;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    existing = new Set([trees, `${trees}/feature`, target.path]);
    vi.spyOn(fs, "existsSync").mockImplementation((p) =>
      existing.has(String(p)),
    );
    mockRun.mockResolvedValue("");
    // The one subprocess a preflight may run, for each name these tests offer.
    expectCommands(
      ...[
        "bugfix/y",
        "solo",
        "deep/er/est",
        "-x",
        "a/.b",
        "other",
        "other-parent",
        "other/sub",
        "taken",
        "feature/xy",
        "../outside",
      ].map(
        (name) => `git check-ref-format --branch ${name} (cwd: ${target.path})`,
      ),
      `git check-ref-format --branch x/y (cwd: ${trees}/x)`,
      `git check-ref-format --branch a (cwd: ${trees}/a/b)`,
    );
  });

  it("plans feature/x -> bugfix/y with bugfix as the one parent to create", async () => {
    const plan = await gitPlanWorktreeRename(
      target,
      "bugfix/y",
      branches,
      trees,
      isValidBranchName,
    );

    expect(plan).toEqual({
      fromBranch: "feature/x",
      toBranch: "bugfix/y",
      fromPath: `${trees}/feature/x`,
      toPath: `${trees}/bugfix/y`,
      parentsToCreate: [`${trees}/bugfix`],
    });
  });

  it("plans no parent when the new name sits directly under the worktrees root", async () => {
    const plan = await gitPlanWorktreeRename(
      target,
      "solo",
      branches,
      trees,
      isValidBranchName,
    );

    expect(plan.toPath).toBe(`${trees}/solo`);
    expect(plan.parentsToCreate).toEqual([]);
  });

  it("plans only the parents that are missing, shallowest first", async () => {
    existing.add(`${trees}/deep`);

    const plan = await gitPlanWorktreeRename(
      target,
      "deep/er/est",
      branches,
      trees,
      isValidBranchName,
    );

    expect(plan.parentsToCreate).toEqual([`${trees}/deep/er`]);
  });

  it("asks git for the verdict by argv, with the worktree as cwd and no shell", async () => {
    await gitPlanWorktreeRename(
      target,
      "bugfix/y",
      branches,
      trees,
      isValidBranchName,
    );

    expect(mockRun).toHaveBeenCalledWith(
      "git",
      ["check-ref-format", "--branch", "bugfix/y"],
      { cwd: target.path },
    );
  });

  it("refuses a detached HEAD, which has no branch to rename", async () => {
    const detached = { ...target, branchName: DETACHED_LABEL };

    const error = await refusal("bugfix/y", { worktree: detached });

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe(
      `The worktree at ${target.path} is on a detached HEAD, so it has no branch to rename.`,
    );
  });

  it("refuses a worktree whose directory is gone, and points at remove", async () => {
    const missing = { ...target, pathExists: false };

    const error = await refusal("bugfix/y", { worktree: missing });

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe(
      `The worktree directory ${target.path} is missing. Run \`worktree remove feature/x\` instead.`,
    );
  });

  it("refuses the name the worktree already has", async () => {
    const error = await refusal("feature/x");

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe(`"feature/x" already has that name.`);
  });

  it("refuses an empty name with the validator's message, without asking git", async () => {
    const error = await refusal("");

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe("Branch name cannot be empty");
    expect(mockRun).not.toHaveBeenCalled();
  });

  // `@` passes git (`--branch` expands it, §4.1) but the validator refuses it.
  it("refuses `@` on the validator's word, without asking git", async () => {
    const error = await refusal("@");

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe("Branch name cannot be just '@'");
    expect(mockRun).not.toHaveBeenCalled();
  });

  // `-x` and `a/.b` pass the validator and are refused by git (§4.1, D3).
  it.each(["-x", "a/.b"])("refuses %s on git's word", async (name) => {
    mockRun.mockRejectedValue(gitRefuses(name));

    const error = await refusal(name);

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe(
      `'${name}' is not a valid branch name`,
    );
  });

  it("does not call a failure to run git an invalid name", async () => {
    const spawnFailure = Object.assign(new Error("spawn git ENOENT"), {
      code: "ENOENT",
    });
    mockRun.mockRejectedValue(spawnFailure);

    const error = await refusal("bugfix/y");

    expect(error).toBe(spawnFailure);
    expect(error).not.toBeInstanceOf(InvalidValueError);
  });

  // The validator is injected, so containment is the second line of defence
  // behind it (plan §5): a name that gets past both must still be refused.
  it("refuses a name that resolves outside the worktrees root, naming the root", async () => {
    let planned: unknown;
    let error: unknown;
    try {
      planned = await gitPlanWorktreeRename(
        target,
        "../outside",
        branches,
        trees,
        () => true,
      );
    } catch (thrown) {
      error = thrown;
    }

    expect(planned).toBeUndefined();
    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toContain(trees);
  });

  it("refuses a branch that already exists", async () => {
    const error = await refusal("other");

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe(
      `A branch named "other" already exists.`,
    );
  });

  it("refuses a name that is a ref prefix of another branch", async () => {
    const error = await refusal("other-parent", {
      branches: [...branches, "other-parent/child"],
    });

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe(
      `"other-parent" clashes with the existing branch "other-parent/child".`,
    );
  });

  it("refuses a name that has another branch as its ref prefix", async () => {
    const error = await refusal("other/sub");

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe(
      `"other/sub" clashes with the existing branch "other".`,
    );
  });

  it("refuses a directory that already exists, because git would move into it", async () => {
    existing.add(`${trees}/taken`);

    const error = await refusal("taken");

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe(`${trees}/taken already exists.`);
  });

  it("refuses x -> x/y as nesting", async () => {
    const solo = {
      branchName: "x",
      path: `${trees}/x`,
      pathExists: true,
    };
    existing.add(solo.path);

    const error = await refusal("x/y", {
      worktree: solo,
      branches: ["main", "x"],
    });

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe(
      `"x/y" and "x" nest inside each other, so the directory cannot move between them. Rename through another name first.`,
    );
  });

  it("refuses a/b -> a as nesting, though a exists as a's parent directory", async () => {
    const nested = {
      branchName: "a/b",
      path: `${trees}/a/b`,
      pathExists: true,
    };
    existing.add(`${trees}/a`);
    existing.add(nested.path);

    const error = await refusal("a", {
      worktree: nested,
      branches: ["main", "a/b"],
    });

    expect(error).toBeInstanceOf(InvalidValueError);
    expect((error as Error).message).toBe(
      `"a" and "a/b" nest inside each other, so the directory cannot move between them. Rename through another name first.`,
    );
  });

  it("does not treat a shared leading string as nesting", async () => {
    const plan = await gitPlanWorktreeRename(
      target,
      "feature/xy",
      branches,
      trees,
      isValidBranchName,
    );

    expect(plan.toPath).toBe(`${trees}/feature/xy`);
  });

  it("never fetches", async () => {
    await gitPlanWorktreeRename(
      target,
      "bugfix/y",
      branches,
      trees,
      isValidBranchName,
    );

    expect(mockRun).not.toHaveBeenCalledWith(
      "git",
      expect.arrayContaining(["fetch"]),
      expect.anything(),
    );
  });
});

// WORKTREE-RENAME plan §4.3 step 3 (the flow and its three messages), D4 (move
// first, roll back), D5 (local only), D6 (git's reason, never `-f -f`), D8
// (every call runs from the root resolved beforehand) and D10 (tidy empty old
// parents) are where every expected argv, cwd and message below comes from;
// none is read back out of gitRenameWorktree.
describe("gitRenameWorktree", () => {
  const root = "/home/dev/proj";
  const trees = `${root}.worktrees`;
  const plan = {
    fromBranch: "feature/x",
    toBranch: "bugfix/y",
    fromPath: `${trees}/feature/x`,
    toPath: `${trees}/bugfix/y`,
    parentsToCreate: [`${trees}/bugfix`],
  };

  const moveForward = `git worktree move ${plan.fromPath} ${plan.toPath} (cwd: ${root})`;
  const moveBack = `git worktree move ${plan.toPath} ${plan.fromPath} (cwd: ${root})`;
  const rename = `git branch -m feature/x bugfix/y (cwd: ${root})`;
  const upstreamFormat =
    "--format=%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)";
  const readUpstream = `git for-each-ref ${upstreamFormat} refs/heads/bugfix/y (cwd: ${root})`;
  // What git 2.56.0 printed for that format in a scratch repository, trimmed
  // as run() trims it: short name, remote, remote ref.
  const upstreamLine = (...fields: string[]) => fields.join("\0");

  // A small model of the directories on disk, and everything that happened to
  // them and to git, in order. `git worktree move` is modelled as moving a
  // directory, because the tidy reads what it left behind.
  let dirs: Set<string>;
  let events: string[];
  let gitFails: Record<string, Error>;
  let upstreamOutput: string;

  function childrenOf(dir: string): string[] {
    return [...dirs]
      .filter((entry) => path.dirname(entry) === dir)
      .map((entry) => path.basename(entry));
  }

  function gitError(reason: string) {
    return Object.assign(new Error(`Command failed\n${reason}`), {
      code: 128,
      stderr: `${reason}\n`,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    dirs = new Set([trees, `${trees}/feature`, plan.fromPath]);
    events = [];
    gitFails = {};
    upstreamOutput = upstreamLine("", "", "");
    expectCommands(
      moveForward,
      moveBack,
      rename,
      readUpstream,
      `git worktree move ${trees}/a/b/c ${trees}/z (cwd: ${root})`,
      `git branch -m a/b/c z (cwd: ${root})`,
      `git for-each-ref ${upstreamFormat} refs/heads/z (cwd: ${root})`,
      `git worktree move ${trees}/a/b/c ${trees}/a/b/c (cwd: ${root})`,
    );

    mockRun.mockImplementation(
      async (file: string, args: string[], options?: { cwd?: string }) => {
        const call = describeCall(file, args, options);
        events.push(call);
        if (gitFails[call]) {
          throw gitFails[call];
        }
        if (args[0] === "worktree" && args[1] === "move") {
          dirs.delete(args[2]);
          dirs.add(args[3]);
        }
        return args[0] === "for-each-ref" ? upstreamOutput : "";
      },
    );
    vi.spyOn(fs, "mkdirSync").mockImplementation((dir) => {
      events.push(`mkdir ${String(dir)}`);
      for (let d = String(dir); d !== "/"; d = path.dirname(d)) {
        dirs.add(d);
      }
      return undefined;
    });
    vi.spyOn(fs, "readdirSync").mockImplementation(
      (dir) => childrenOf(String(dir)) as never,
    );
    vi.spyOn(fs, "rmdirSync").mockImplementation((dir) => {
      events.push(`rmdir ${String(dir)}`);
      dirs.delete(String(dir));
    });
    vi.spyOn(fs, "existsSync").mockImplementation((p) => dirs.has(String(p)));
  });

  function describeCall(
    file: string,
    args: string[],
    options?: { cwd?: string },
  ) {
    return `${file} ${args.join(" ")} (cwd: ${options?.cwd})`;
  }

  async function failure(renamePlan = plan): Promise<Error> {
    try {
      await gitRenameWorktree(renamePlan, root);
    } catch (error) {
      return error as Error;
    }
    throw new Error("gitRenameWorktree resolved");
  }

  it("creates the parent, moves, renames the branch, tidies and reads the upstream, in that order", async () => {
    upstreamOutput = upstreamLine(
      "origin/feature/x",
      "origin",
      "refs/heads/feature/x",
    );

    const result = await gitRenameWorktree(plan, root);

    // The old parent `feature` is empty once `feature/x` has moved out (D10).
    expect(events).toEqual([
      `mkdir ${trees}/bugfix`,
      moveForward,
      rename,
      `rmdir ${trees}/feature`,
      readUpstream,
    ]);
    expect(result).toEqual({
      from: { branch: "feature/x", path: plan.fromPath },
      to: { branch: "bugfix/y", path: plan.toPath },
      upstream: "origin/feature/x",
      oldNameRemote: "origin",
    });
  });

  it("passes the exact argv and the root as cwd to every git call", async () => {
    await gitRenameWorktree(plan, root);

    expect(mockRun.mock.calls).toEqual([
      ["git", ["worktree", "move", plan.fromPath, plan.toPath], { cwd: root }],
      ["git", ["branch", "-m", "feature/x", "bugfix/y"], { cwd: root }],
      [
        "git",
        ["for-each-ref", upstreamFormat, "refs/heads/bugfix/y"],
        { cwd: root },
      ],
    ]);
  });

  // Review of #276: the push hint is only right when the branch tracks its old
  // name on a real remote. The fields are what git 2.56.0 printed in a scratch
  // repository for each kind of upstream.
  it.each([
    {
      kind: "its old name on origin",
      upstream: "origin/feature/x",
      remote: "origin",
      merge: "refs/heads/feature/x",
      expected: "origin",
    },
    {
      kind: "its old name on a remote whose name holds a slash",
      upstream: "my/fork/feature/x",
      remote: "my/fork",
      merge: "refs/heads/feature/x",
      expected: "my/fork",
    },
    {
      kind: "a local branch such as main",
      upstream: "main",
      remote: ".",
      merge: "refs/heads/main",
      expected: null,
    },
    {
      kind: "another remote branch such as origin/main",
      upstream: "origin/main",
      remote: "origin",
      merge: "refs/heads/main",
      expected: null,
    },
  ])("names the old-name remote only when the branch tracks $kind", async ({
    upstream,
    remote,
    merge,
    expected,
  }) => {
    upstreamOutput = upstreamLine(upstream, remote, merge);

    await expect(gitRenameWorktree(plan, root)).resolves.toMatchObject({
      upstream,
      oldNameRemote: expected,
    });
  });

  it("never forces the move, and never talks to the remote (D5, D6)", async () => {
    await gitRenameWorktree(plan, root);

    for (const [, args] of mockRun.mock.calls) {
      expect(args).not.toContain("-f");
      expect(args).not.toContain("--force");
      expect(args[0]).not.toMatch(/^(push|fetch|pull|remote)$/);
    }
  });

  it("creates no directory when the new name needs no parent", async () => {
    const flat = {
      ...plan,
      toBranch: "solo",
      toPath: `${trees}/solo`,
      parentsToCreate: [],
    };

    await gitRenameWorktree(flat, root);

    expect(events.filter((e) => e.startsWith("mkdir"))).toEqual([]);
  });

  it("answers null when the renamed branch has no upstream", async () => {
    upstreamOutput = upstreamLine("", "", "");

    await expect(gitRenameWorktree(plan, root)).resolves.toMatchObject({
      upstream: null,
      oldNameRemote: null,
    });
  });

  it("answers null, and still succeeds, when the upstream cannot be read", async () => {
    gitFails[readUpstream] = gitError("fatal: bad object");

    await expect(gitRenameWorktree(plan, root)).resolves.toMatchObject({
      upstream: null,
      oldNameRemote: null,
    });
  });

  it("stops the spinner without a message of its own, since the command prints the result", async () => {
    await gitRenameWorktree(plan, root);

    expect(spinnerMocks.stop).toHaveBeenCalled();
    expect(spinnerMocks.succeed).not.toHaveBeenCalled();
  });

  describe("when the move is refused", () => {
    const reason = `fatal: cannot move a locked working tree, lock reason: in use`;

    beforeEach(() => {
      gitFails[moveForward] = gitError(reason);
    });

    it("exits with git's reason, keeps the original as the cause, and renames no branch", async () => {
      const error = await failure();

      expect(error.message).toBe(`Could not rename feature/x: ${reason}`);
      expect(error.cause).toBe(gitFails[moveForward]);
      expect(events).not.toContain(rename);
      expect(events).not.toContain(readUpstream);
    });

    it("leaves no directory created behind, and tidies nothing", async () => {
      await failure();

      expect(events).toEqual([
        `mkdir ${trees}/bugfix`,
        moveForward,
        `rmdir ${trees}/bugfix`,
      ]);
      expect(dirs.has(`${trees}/bugfix`)).toBe(false);
    });

    it("removes created parents deepest first", async () => {
      const deep = {
        ...plan,
        toBranch: "a/b/c",
        toPath: `${trees}/a/b/c`,
        parentsToCreate: [`${trees}/a`, `${trees}/a/b`],
      };
      gitFails[
        `git worktree move ${deep.fromPath} ${deep.toPath} (cwd: ${root})`
      ] = gitError(reason);

      await failure(deep);

      expect(events.filter((e) => e.startsWith("rmdir"))).toEqual([
        `rmdir ${trees}/a/b`,
        `rmdir ${trees}/a`,
      ]);
    });
  });

  describe("when the branch rename is refused", () => {
    const reason = "fatal: a branch named 'bugfix/y' already exists";

    beforeEach(() => {
      gitFails[rename] = gitError(reason);
    });

    it("moves the worktree back, then removes the parents this run created", async () => {
      await failure();

      expect(events).toEqual([
        `mkdir ${trees}/bugfix`,
        moveForward,
        rename,
        moveBack,
        `rmdir ${trees}/bugfix`,
      ]);
      expect(mockRun).toHaveBeenNthCalledWith(
        3,
        "git",
        ["worktree", "move", plan.toPath, plan.fromPath],
        { cwd: root },
      );
    });

    it("says nothing changed, with git's reason, and keeps the original as the cause", async () => {
      const error = await failure();

      expect(error.message).toBe(
        `Could not rename the branch feature/x: ${reason}. The worktree was moved back to ${plan.fromPath}; nothing changed.`,
      );
      expect(error.cause).toBe(gitFails[rename]);
      expect(spinnerMocks.succeed).not.toHaveBeenCalled();
      expect(spinnerMocks.stop).toHaveBeenCalled();
    });

    describe("and the move back is refused too", () => {
      const backReason =
        "fatal: '/home/dev/proj.worktrees/feature/x' already exists";

      beforeEach(() => {
        gitFails[moveBack] = gitError(backReason);
      });

      it("names both states and the command that finishes the rename", async () => {
        const error = await failure();

        expect(error.message).toBe(
          `Could not rename the branch feature/x: ${reason} and moving it back failed: ${backReason}. The worktree is at ${plan.toPath} on branch feature/x; finish with \`git branch -m feature/x bugfix/y\`.`,
        );
        expect(error.cause).toBe(gitFails[rename]);
      });

      it("leaves the created parents alone, because the worktree lives in them", async () => {
        await failure();

        expect(events.filter((e) => e.startsWith("rmdir"))).toEqual([]);
        expect(dirs.has(plan.toPath)).toBe(true);
      });
    });
  });

  describe("the tidy of the old parents (D10)", () => {
    const nested = {
      fromBranch: "a/b/c",
      toBranch: "z",
      fromPath: `${trees}/a/b/c`,
      toPath: `${trees}/z`,
      parentsToCreate: [],
    };

    beforeEach(() => {
      dirs = new Set([trees, `${trees}/a`, `${trees}/a/b`, nested.fromPath]);
    });

    it("removes every emptied parent, innermost first, and never the worktrees root", async () => {
      await gitRenameWorktree(nested, root);

      // `trees` holds `z` now, but even empty it is not ours to remove.
      expect(events.filter((e) => e.startsWith("rmdir"))).toEqual([
        `rmdir ${trees}/a/b`,
        `rmdir ${trees}/a`,
      ]);
    });

    it("never removes the worktrees root even when the move left it empty", async () => {
      // A rename that moves a nested tree to another place under the root
      // cannot empty the root, so model the case the guard exists for: the
      // moved tree is gone from the model.
      mockRun.mockImplementation(async (_file, args: string[]) => {
        if (args[1] === "move") {
          dirs.delete(args[2]);
        }
        return "";
      });

      await gitRenameWorktree(nested, root);

      expect(events).not.toContain(`rmdir ${trees}`);
    });

    it("stops at the first parent that still holds something", async () => {
      dirs.add(`${trees}/a/b/sibling`);

      await gitRenameWorktree(nested, root);

      expect(events.filter((e) => e.startsWith("rmdir"))).toEqual([]);
    });

    it("removes the emptied inner parent but not an outer one that holds a sibling", async () => {
      dirs.add(`${trees}/a/other`);

      await gitRenameWorktree(nested, root);

      expect(events.filter((e) => e.startsWith("rmdir"))).toEqual([
        `rmdir ${trees}/a/b`,
      ]);
    });

    it("still succeeds when a parent cannot be removed", async () => {
      vi.spyOn(fs, "rmdirSync").mockImplementation(() => {
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      });

      await expect(gitRenameWorktree(nested, root)).resolves.toMatchObject({
        to: { branch: "z" },
      });
    });
  });
});
