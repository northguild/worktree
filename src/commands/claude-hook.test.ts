/** biome-ignore-all lint/suspicious/noExplicitAny: Allow any in tests */
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as gitConfig from "../lib/config.js";
import { copyEnvFilesFromRootPath } from "../lib/env.js";
import * as git from "../lib/git.js";
import { runInstall } from "../lib/install.js";
import { resetProjectConfigCache } from "../lib/project-config.js";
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
      [
        "a WorktreeRemove (Phase 2)",
        JSON.stringify({
          hook_event_name: "WorktreeRemove",
          worktree_path: "/x",
        }),
      ],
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
  });

  describe("visibility (g)", () => {
    it("is not listed by `worktree --help`, though a listed command is", async () => {
      // oclif's help filters on each command's `hidden` (D9); ours is read from
      // the class, a visible command stands beside it.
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
          loadable("open", false),
        ],
      });
      const { Help } = await import("@oclif/core");

      await new Help(config).showHelp([]);

      expect(output.stdout()).toContain("open");
      expect(output.stdout()).not.toContain("claude-hook");
    });
  });
});
