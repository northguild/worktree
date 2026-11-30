/** biome-ignore-all lint/suspicious/noExplicitAny: Allow any in tests */
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as agent from "../lib/agent.js";
import * as gitConfig from "../lib/config.js";
import { copyEnvFilesFromRootPath } from "../lib/env.js";
import * as git from "../lib/git.js";
import { runInstall } from "../lib/install.js";
import { resetProjectConfigCache } from "../lib/project-config.js";
import type { WorktreeListEntry } from "../lib/types.js";
import {
  captureOutput,
  expectCommands,
  loadConfig,
  mockRun,
} from "../test-setup.js";
import ClaudeHook from "./claude-hook.js";

vi.mock("../lib/env.js", () => ({
  copyEnvFilesFromRootPath: vi.fn().mockResolvedValue([]),
}));
vi.mock("../lib/install.js", () => ({
  runInstall: vi.fn().mockResolvedValue({ ran: false, reason: "skipped" }),
}));

const realStdin = Object.getOwnPropertyDescriptor(process, "stdin");

// Expected values: the plan's §4.1 contract and the "Done when" list of phase 1
// (a to g), never what the command printed.
describe("claude-hook command", () => {
  let sandbox: string;
  let worktreesRoot: string;
  let originalExitCode: typeof process.exitCode;
  let output: ReturnType<typeof captureOutput>;
  const mockCopy = vi.mocked(copyEnvFilesFromRootPath);
  const mockInstall = vi.mocked(runInstall);

  function pipe(text: string, isTTY?: boolean) {
    const stdin = Object.assign(Readable.from([text]), { isTTY });
    Object.defineProperty(process, "stdin", {
      value: stdin,
      configurable: true,
    });
  }

  const create = (name: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ hook_event_name: "WorktreeCreate", name, ...extra });

  async function runHook(stdin: string, flags: Record<string, unknown> = {}) {
    pipe(stdin);
    const command = new ClaudeHook([], await loadConfig());
    (command as any).parse = vi.fn().mockResolvedValue({ args: {}, flags });
    (command as any).parsed = true;
    await (command as any)._run();
  }

  const gitWrites = () =>
    vi.mocked(git.gitCreateWorktree).mock.calls.length +
    mockRun.mock.calls.filter(([, args]) => args?.[0] === "worktree").length;

  beforeEach(() => {
    // The real path sits behind a symlink, so the command has to resolve it.
    const real = mkdtempSync(join(tmpdir(), "claude-hook-real-"));
    sandbox = join(mkdtempSync(join(tmpdir(), "claude-hook-link-")), "repo");
    symlinkSync(real, sandbox);
    worktreesRoot = `${sandbox}.worktrees`;
    mkdirSync(`${realpathSync(real)}.worktrees`, { recursive: true });
    symlinkSync(`${realpathSync(real)}.worktrees`, worktreesRoot);

    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    output = captureOutput();
    resetProjectConfigCache();
    mockCopy.mockResolvedValue([]);
    mockInstall.mockResolvedValue({ ran: false, reason: "skipped" });
    mockRun.mockResolvedValue("");
    expectCommands(
      "git rev-parse --show-toplevel",
      "git rev-parse --verify --quiet --end-of-options HEAD^{commit}",
      "git rev-parse --verify --quiet --end-of-options nope^{commit}",
      "git config --local northguild.worktree.postCreateApproval",
    );

    vi.spyOn(gitConfig, "gitGetConfigValue").mockResolvedValue("");
    vi.spyOn(git, "gitGetAbsoluteWorktreesPath").mockResolvedValue(
      worktreesRoot,
    );
    vi.spyOn(git, "gitFindBranchCheckout").mockResolvedValue(undefined);
    vi.spyOn(git, "gitGetLocalBranches").mockResolvedValue([]);
    vi.spyOn(git, "gitFetch").mockResolvedValue("");
    vi.spyOn(git, "gitResolveOriginHead").mockResolvedValue("origin/main");
    vi.spyOn(git, "gitReadBlobAtRef").mockResolvedValue({
      status: "absent-path",
    });
    vi.spyOn(git, "gitHasOriginRemote").mockResolvedValue(true);
    vi.spyOn(git, "gitCreateWorktree").mockImplementation(async (name) => {
      mkdirSync(join(realpathSync(`${worktreesRoot}`), name), {
        recursive: true,
      });
      return `${worktreesRoot}/${name}`;
    });
  });

  afterEach(() => {
    output.restore();
    process.exitCode = originalExitCode;
    if (realStdin) Object.defineProperty(process, "stdin", realStdin);
    rmSync(realpathSync(worktreesRoot), { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  describe("WorktreeCreate with valid input (a)", () => {
    it("prints the realpath as the only stdout line and creates from the default source", async () => {
      await runHook(create("feature-auth", { session_id: "s", cwd: "/x" }));

      const expected = join(realpathSync(worktreesRoot), "feature-auth");
      expect(output.stdout()).toBe(`${expected}\n`);
      expect(output.stdout()).not.toMatch(/\/\.\.?(\/|$)/);
      expect(git.gitCreateWorktree).toHaveBeenCalledWith(
        "feature-auth",
        "origin/main",
        { fetch: false },
      );
      expect(process.exitCode).toBeUndefined();
    });

    it("passes the report to stderr and the project's copy patterns through", async () => {
      await runHook(create("feature-auth"));

      expect(mockCopy).toHaveBeenCalledWith(`${worktreesRoot}/feature-auth`, {
        report: "stderr",
        copy: undefined,
      });
      expect(mockInstall).toHaveBeenCalledWith(
        `${worktreesRoot}/feature-auth`,
        undefined,
      );
    });

    it("uses the configured defaultSourceBranch when --source is not given", async () => {
      vi.spyOn(gitConfig, "gitGetConfigValue").mockImplementation(
        async (key: string) =>
          key === "defaultSourceBranch" ? "origin/develop" : "",
      );

      await runHook(create("x"));

      expect(git.gitCreateWorktree).toHaveBeenCalledWith(
        "x",
        "origin/develop",
        { fetch: false },
      );
    });

    it("uses a --source that resolves as a commit", async () => {
      await runHook(create("x"), { source: "HEAD" });

      expect(mockRun).toHaveBeenCalledWith("git", [
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        "HEAD^{commit}",
      ]);
      expect(git.gitCreateWorktree).toHaveBeenCalledWith("x", "HEAD", {
        fetch: false,
      });
    });
  });

  describe("--source that does not resolve (b)", () => {
    it("exits 2 with no worktree add and empty stdout", async () => {
      mockRun.mockRejectedValue(new Error("exit 1"));

      await runHook(create("x"), { source: "nope" });

      expect(process.exitCode).toBe(2);
      expect(output.stdout()).toBe("");
      expect(output.stderr()).toContain("nope");
      expect(gitWrites()).toBe(0);
    });
  });

  describe("bad input exits 2 with empty stdout and no git write (c)", () => {
    it.each([
      ["invalid JSON", "{nope"],
      ["a non-object", "[1]"],
      ["a missing name", JSON.stringify({ hook_event_name: "WorktreeCreate" })],
      ["a non-string name", create(7)],
      ["an empty name", create("")],
      ["a parent segment", create("../x")],
      ["an absolute name", create("/x")],
      ["a leading dash", create("-D")],
      ["a double dot", create("a..b")],
      ["a control character", create("a\u0007b")],
      ["an unknown event", JSON.stringify({ hook_event_name: "Stop" })],
      ["input over the cap", create("x", { pad: "y".repeat(70000) })],
    ])("%s", async (_label, stdin) => {
      await runHook(stdin);

      expect(process.exitCode).toBe(2);
      expect(output.stdout()).toBe("");
      expect(output.stderr()).not.toBe("");
      expect(gitWrites()).toBe(0);
      expect(git.gitFetch).not.toHaveBeenCalled();
      expect(mockCopy).not.toHaveBeenCalled();
      expect(mockInstall).not.toHaveBeenCalled();
    });

    it("a terminal on stdin", async () => {
      pipe("", true);
      const command = new ClaudeHook([], await loadConfig());
      (command as any).parse = vi
        .fn()
        .mockResolvedValue({ args: {}, flags: {} });
      (command as any).parsed = true;
      await (command as any)._run();

      expect(process.exitCode).toBe(2);
      expect(output.stdout()).toBe("");
      expect(gitWrites()).toBe(0);
    });
  });

  describe("a name that is already taken (d)", () => {
    it("reopens a worktree under the worktrees directory: prints its path, exit 0, copies and installs nothing", async () => {
      const existing = join(realpathSync(worktreesRoot), "again");
      mkdirSync(existing, { recursive: true });
      vi.spyOn(git, "gitFindBranchCheckout").mockResolvedValue({
        path: `${worktreesRoot}/again`,
        pathExists: true,
        inWorktreesRoot: true,
      });

      await runHook(create("again"));

      expect(output.stdout()).toBe(`${existing}\n`);
      expect(process.exitCode).toBeUndefined();
      expect(gitWrites()).toBe(0);
      expect(mockCopy).not.toHaveBeenCalled();
      expect(mockInstall).not.toHaveBeenCalled();
    });

    it("refuses a branch with no worktree, exit 2", async () => {
      vi.spyOn(git, "gitGetLocalBranches").mockResolvedValue(["taken"]);

      await runHook(create("taken"));

      expect(process.exitCode).toBe(2);
      expect(output.stdout()).toBe("");
      expect(output.stderr()).toContain("no worktree");
      expect(gitWrites()).toBe(0);
    });

    it("refuses a branch checked out outside the worktrees directory, exit 2", async () => {
      vi.spyOn(git, "gitFindBranchCheckout").mockResolvedValue({
        path: "/elsewhere/taken",
        pathExists: true,
        inWorktreesRoot: false,
      });

      await runHook(create("taken"));

      expect(process.exitCode).toBe(2);
      expect(output.stdout()).toBe("");
      expect(gitWrites()).toBe(0);
    });

    it("refuses a record whose directory is gone, exit 2", async () => {
      vi.spyOn(git, "gitFindBranchCheckout").mockResolvedValue({
        path: `${worktreesRoot}/gone`,
        pathExists: false,
        inWorktreesRoot: true,
      });

      await runHook(create("gone"));

      expect(process.exitCode).toBe(2);
      expect(output.stdout()).toBe("");
      expect(gitWrites()).toBe(0);
    });
  });

  describe("an unapproved postCreate (e)", () => {
    it("exits 2 before worktree add", async () => {
      vi.spyOn(git, "gitReadBlobAtRef").mockResolvedValue({
        status: "found",
        content: "postCreate:\n  - pnpm install\n",
      });

      await runHook(create("x"));

      expect(process.exitCode).toBe(2);
      expect(output.stdout()).toBe("");
      expect(gitWrites()).toBe(0);
      expect(mockInstall).not.toHaveBeenCalled();
      // The next step is one this command offers: no --no-install flag exists.
      expect(output.stderr()).toContain("worktree config --approve");
      expect(output.stderr()).not.toContain("--no-install");
    });
  });

  describe("a failed install (f)", () => {
    it("exits 1 with empty stdout and names the kept worktree on stderr", async () => {
      mockInstall.mockResolvedValue({
        ran: true,
        ok: false,
        command: "pnpm install",
        reason: "exited with code 1",
        steps: ["pnpm install"],
        from: "lockfile",
        inferred: true,
      } as any);

      await runHook(create("x"));

      expect(process.exitCode).toBe(1);
      expect(output.stdout()).toBe("");
      expect(output.stderr()).toContain(`${worktreesRoot}/x`);
      // Plan §5: the failure message names the removal command.
      expect(output.stderr()).toContain("worktree remove x -f");
    });

    // #392 review: §4.1 lists the copy among the exit-1 causes that keep and
    // name the worktree, the same as the install.
    it("names the kept worktree when the copy fails, and installs nothing", async () => {
      mockCopy.mockRejectedValue(new Error("git ls-files failed"));
      mockInstall.mockClear();

      await runHook(create("x"));

      expect(process.exitCode).toBe(1);
      expect(output.stdout()).toBe("");
      expect(output.stderr()).toContain("git ls-files failed");
      expect(output.stderr()).toContain(`${worktreesRoot}/x`);
      expect(output.stderr()).toContain("worktree remove x -f");
      expect(mockInstall).not.toHaveBeenCalled();
    });
  });

  describe("WorktreeRemove (Phase 2)", () => {
    // Expected values: §4.1's remove column and D5/D6 of plan #279, never the
    // command's own output.
    let worktree: string;
    let main: string;

    const remove = (
      worktreePath: unknown,
      extra: Record<string, unknown> = {},
    ) =>
      JSON.stringify({
        hook_event_name: "WorktreeRemove",
        worktree_path: worktreePath,
        ...extra,
      });

    const entry = (overrides: Partial<WorktreeListEntry> = {}) =>
      ({
        path: worktree,
        branchName: "feat",
        remote: "",
        ahead: 0,
        uncommittedChanges: 0,
        pathExists: true,
        isCurrent: false,
        ...overrides,
      }) as WorktreeListEntry;

    const listed = (...entries: WorktreeListEntry[]) =>
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue(entries);

    const removeCalls = () =>
      mockRun.mock.calls.filter(
        ([, args]) =>
          args?.[0] === "branch" ||
          args?.[0] === "worktree" ||
          args?.[0] === "prune",
      );

    const kept = (reason: string | RegExp) => {
      expect(process.exitCode).toBe(1);
      expect(output.stdout()).toBe("");
      expect(output.stderr()).toMatch(reason);
      expect(output.stderr()).toContain("worktree remove feat -f");
      expect(removeCalls()).toEqual([]);
    };

    beforeEach(() => {
      worktree = join(realpathSync(worktreesRoot), "feat");
      mkdirSync(worktree, { recursive: true });
      writeFileSync(join(worktree, ".git"), "gitdir: /x\n");
      main = realpathSync(sandbox);
      vi.spyOn(git, "gitGetRootPath").mockResolvedValue(main);
      vi.spyOn(agent, "getAgentSessions").mockResolvedValue([]);
      expectCommands(
        `git worktree remove ${worktree}`,
        `git worktree remove ${worktree} --force`,
        "git worktree prune",
        "git worktree list --porcelain",
        "git branch -D feat",
      );
    });

    it("removes a clean worktree without --force, then its branch, prints nothing", async () => {
      listed(entry());

      await runHook(remove(worktree, { session_id: "mine" }));

      expect(process.exitCode).toBeUndefined();
      expect(output.stdout()).toBe("");
      expect(removeCalls()).toEqual([
        ["git", ["worktree", "remove", worktree], { cwd: main }],
        ["git", ["branch", "-D", "feat"], { cwd: main }],
      ]);
    });

    it("lists the worktrees from the main checkout's view, the current one included, with sessions", async () => {
      const list = listed(entry());

      await runHook(remove(worktree));

      expect(list).toHaveBeenCalledWith({
        includeCurrent: true,
        includeAgents: true,
      });
    });

    it("runs the removal from the main checkout when the process cwd is inside the worktree", async () => {
      listed(entry());
      const home = process.cwd();
      const config = await loadConfig();
      process.chdir(worktree);
      try {
        pipe(remove(worktree));
        const command = new ClaudeHook([], config);
        (command as any).parse = vi
          .fn()
          .mockResolvedValue({ args: {}, flags: {} });
        (command as any).parsed = true;
        await (command as any)._run();
      } finally {
        process.chdir(home);
      }

      expect(process.exitCode).toBeUndefined();
      expect(removeCalls()).toEqual([
        ["git", ["worktree", "remove", worktree], { cwd: main }],
        ["git", ["branch", "-D", "feat"], { cwd: main }],
      ]);
    });

    it.each([
      ["uncommitted changes", { uncommittedChanges: 2 }, /uncommitted/],
      [
        "untracked files (counted with the changes by git status -s)",
        { uncommittedChanges: 1 },
        /uncommitted/,
      ],
      ["an unmerged ahead", { ahead: 3 }, /3 commits/],
      [
        "an ahead that was not counted",
        {
          ahead: undefined,
          aheadUnknownReason: "origin/main could not be resolved",
        },
        /could not be counted/,
      ],
      [
        "another blocking session",
        { agent: { name: "claude", sessionId: "theirs", live: true } },
        /session/,
      ],
    ])("keeps the worktree and branch with %s, exit 1", async (_l, overrides, reason) => {
      listed(entry(overrides as Partial<WorktreeListEntry>));

      await runHook(remove(worktree, { session_id: "mine" }));

      kept(reason);
    });

    it("is not blocked by the caller's own session", async () => {
      listed(
        entry({ agent: { name: "claude", sessionId: "mine", live: true } }),
      );

      await runHook(remove(worktree, { session_id: "mine" }));

      expect(process.exitCode).toBeUndefined();
      expect(removeCalls()).toHaveLength(2);
    });

    it("does not call the caller's own session another one when changes keep the worktree", async () => {
      listed(
        entry({
          uncommittedChanges: 2,
          agent: { name: "claude", sessionId: "mine", live: true },
        }),
      );

      await runHook(remove(worktree, { session_id: "mine" }));

      kept(/uncommitted/);
      expect(output.stderr()).not.toContain("another session");
    });

    // D6: "no blocking agent session other than the caller's", even when the
    // entry's one session slot holds the caller's own.
    it("keeps the worktree when another blocking session shares it with the caller's own", async () => {
      const own = { name: "claude", sessionId: "mine", live: true };
      listed(entry({ agent: own }));
      vi.spyOn(agent, "getAgentSessions").mockResolvedValue([
        { name: "claude", sessionId: "mine", cwd: worktree },
        { name: "other-claude", sessionId: "theirs", cwd: worktree },
      ]);

      await runHook(remove(worktree, { session_id: "mine" }));

      kept(/another session \(other-claude\)/);
    });

    it("removes when the only other session in the worktree is idle", async () => {
      listed(
        entry({ agent: { name: "claude", sessionId: "mine", live: true } }),
      );
      vi.spyOn(agent, "getAgentSessions").mockResolvedValue([
        { name: "claude", sessionId: "mine", cwd: worktree },
        { name: "idle", sessionId: "theirs", cwd: worktree, status: "idle" },
      ]);

      await runHook(remove(worktree, { session_id: "mine" }));

      expect(process.exitCode).toBeUndefined();
      expect(removeCalls()).toHaveLength(2);
    });

    it("removes a merged branch whose ahead is not zero", async () => {
      listed(entry({ ahead: 4, mergedInto: "origin/main" }));

      await runHook(remove(worktree));

      expect(process.exitCode).toBeUndefined();
      expect(removeCalls()).toHaveLength(2);
    });

    it.each([
      ["the main checkout", () => main],
      ["a path outside the worktrees directory", () => "/etc"],
      ["a sibling `<root>.worktrees-old/x`", () => `${main}.worktrees-old/x`],
    ])("does not touch %s: exit 1, nothing deleted", async (_l, target) => {
      listed(entry());

      await runHook(remove(target()));

      expect(process.exitCode).toBe(1);
      expect(output.stdout()).toBe("");
      expect(output.stderr()).toContain("not a worktree");
      expect(removeCalls()).toEqual([]);
    });

    it("exits 2 for a relative worktree_path, with nothing run", async () => {
      const list = listed(entry());

      await runHook(remove("feat"));

      expect(process.exitCode).toBe(2);
      expect(output.stdout()).toBe("");
      expect(output.stderr()).not.toBe("");
      expect(list).not.toHaveBeenCalled();
      expect(removeCalls()).toEqual([]);
    });

    it("matches a symlink to a listed worktree by its real path", async () => {
      listed(entry());
      const link = join(
        mkdtempSync(join(tmpdir(), "claude-hook-ln-")),
        "alias",
      );
      symlinkSync(worktree, link);

      await runHook(remove(link));

      expect(process.exitCode).toBeUndefined();
      expect(removeCalls()).toHaveLength(2);
    });

    it("exits 0 with no git write when the directory is already gone", async () => {
      listed(entry({ pathExists: false, ahead: undefined }));
      rmSync(worktree, { recursive: true });

      await runHook(remove(worktree));

      expect(process.exitCode).toBeUndefined();
      expect(output.stdout()).toBe("");
      expect(removeCalls()).toEqual([]);
    });

    it("exits 1 with git's reason when git refuses", async () => {
      listed(entry());
      mockRun.mockImplementation(async (_file: string, args?: string[]) => {
        // A refused `worktree remove` leaves the branch checked out where it was.
        if (args?.[1] === "list") {
          return `worktree ${main}\nHEAD abc\nbranch refs/heads/main\n\nworktree ${worktree}\nHEAD def\nbranch refs/heads/feat`;
        }
        if (args?.[0] === "worktree") {
          throw Object.assign(new Error("Command failed"), {
            stderr: "fatal: cannot remove a locked working tree\n",
          });
        }
        return "";
      });

      await runHook(remove(worktree));

      expect(process.exitCode).toBe(1);
      expect(output.stdout()).toBe("");
      expect(output.stderr()).toContain("cannot remove a locked working tree");
      expect(output.stderr()).toContain("worktree remove feat -f");
      expect(mockRun).not.toHaveBeenCalledWith(
        "git",
        ["branch", "-D", "feat"],
        expect.anything(),
      );
    });

    // #392 review: the worktree is gone by the time `branch -D` fails, so the
    // message names the branch left behind, not a `worktree remove` to retry.
    it("says the worktree went and names the branch when only the branch delete fails", async () => {
      listed(entry());
      mockRun.mockImplementation(async (_file: string, args?: string[]) => {
        if (args?.[0] === "branch") {
          throw Object.assign(new Error("Command failed"), {
            stderr: "error: cannot lock ref 'refs/heads/feat'\n",
          });
        }
        if (args?.[1] === "list") {
          return `worktree ${main}\nHEAD abc\nbranch refs/heads/main`;
        }
        return "";
      });

      await runHook(remove(worktree));

      // The worktree it ran in is gone by now, so git is asked from the main
      // checkout (#392 review).
      expect(mockRun).toHaveBeenCalledWith(
        "git",
        ["worktree", "list", "--porcelain"],
        { cwd: main },
      );

      expect(process.exitCode).toBe(1);
      expect(output.stdout()).toBe("");
      expect(output.stderr()).toContain(`Removed the worktree at ${worktree}`);
      expect(output.stderr()).toContain("cannot lock ref");
      expect(output.stderr()).toContain("git branch -D feat");
      expect(output.stderr()).not.toContain("worktree remove feat -f");
    });
  });

  describe("visibility (g)", () => {
    it("is listed by `worktree --help`, beside a hidden command that is not", async () => {
      // oclif's help filters on each command's `hidden` (D9, un-hidden in
      // Phase 4); ours is read from the class, a command hidden on purpose
      // stands beside it to show the filter is the one at work.
      const config = await loadConfig();
      const loadable = (id: string, hidden: boolean) =>
        ({
          id,
          hidden,
          aliases: [],
          hiddenAliases: [],
          flags: {},
          args: {},
          summary: `the ${id} command`,
          pluginAlias: "@northguild/worktree",
          pluginType: "core",
        }) as any;
      Object.defineProperty(config, "commands", {
        value: [
          loadable("claude-hook", ClaudeHook.hidden === true),
          loadable("secret", true),
        ],
      });
      const { Help } = await import("@oclif/core");

      await new Help(config).showHelp([]);

      expect(output.stdout()).toContain("claude-hook");
      expect(output.stdout()).not.toContain("secret");
    });
  });
});
