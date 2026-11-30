/** biome-ignore-all lint/suspicious/noExplicitAny: Allow any in tests */
import { confirm } from "@inquirer/prompts";
import ora from "ora";
import * as herdr from "../integrations/herdr.js";
import * as config from "../lib/config.js";
import * as git from "../lib/git.js";
import { setNonInteractive } from "../lib/interaction.js";
import type { ConfigName, WorktreeListEntry } from "../lib/types.js";
import { mockRunCapturing } from "../test-setup.js";
import Cleanup from "./cleanup.js";

const spinnerMocks = vi.hoisted(() => {
  const stop = vi.fn();
  const succeed = vi.fn();
  const info = vi.fn();
  const start = vi.fn().mockReturnValue({ stop, succeed, info });
  const oraFactory = vi.fn().mockReturnValue({ start });

  return {
    stop,
    succeed,
    info,
    start,
    oraFactory,
  };
});

vi.mock("@inquirer/prompts", () => ({
  confirm: vi.fn(),
}));

vi.mock("ora", () => ({
  default: spinnerMocks.oraFactory,
}));

describe("cleanup command", () => {
  let cleanup: Cleanup;
  const mockConfirm = vi.mocked(confirm);

  const safeWorktree = {
    path: "/path/to/project.worktrees/feature/safe",
    branchName: "feature/safe",
    remote: "origin/feature/safe",
    ahead: 0,
    behind: 0,
    remoteExists: false,
    pathExists: true,
    uncommittedChanges: 0,
    safeToRemove: true,
  };

  const safeWorktreeTwo = {
    path: "/path/to/project.worktrees/feature/safe-two",
    branchName: "feature/safe-two",
    remote: "origin/feature/safe-two",
    ahead: 0,
    behind: 0,
    remoteExists: false,
    pathExists: true,
    uncommittedChanges: 0,
    safeToRemove: true,
  };

  const unsafeWorktree = {
    path: "/path/to/project.worktrees/feature/unsafe",
    branchName: "feature/unsafe",
    remote: "origin/feature/unsafe",
    ahead: 2,
    behind: 0,
    remoteExists: true,
    pathExists: true,
    uncommittedChanges: 3,
    safeToRemove: false,
  };

  // A stale worktree — its remote branch is gone — that holds uncommitted work.
  // Phase 2 made `isSafeToRemove` decline it; this is what cleanup must report.
  //
  // `ahead: 0` is load-bearing in every fixture below. The skipped-for-changes
  // probe asks the predicate about a copy with the count zeroed, and after D1 a
  // worktree whose ahead count was never taken is not safe even then — so an
  // absent `ahead` would hold it back for a second, unnamed reason and drop it
  // out of the heading this fixture exists to test. Zero says the count
  // happened and found nothing, which is what "held back only by the work in
  // it" means.
  const staleWorktreeWithChanges = {
    path: "/path/to/project.worktrees/feature/stale-dirty",
    branchName: "feature/stale-dirty",
    remote: "origin/feature/stale-dirty",
    remoteExists: false,
    pathExists: true,
    ahead: 0,
    uncommittedChanges: 3,
    safeToRemove: false,
  };

  // A stale worktree an agent is living in. Nothing else holds it back, so it is
  // the live session alone that has to keep it out of the sweep.
  const agentWorktree = {
    path: "/path/to/project.worktrees/feature/agent-live",
    branchName: "feature/agent-live",
    remote: "origin/feature/agent-live",
    remoteExists: false,
    pathExists: true,
    ahead: 0,
    uncommittedChanges: 0,
    agent: {
      name: "feature-agent-1f",
      pid: 9187,
      live: true,
      interactive: false,
      waiting: false,
    },
    safeToRemove: false,
  };

  // The ordinary shape of a worktree an agent is working in: a live session and
  // the uncommitted work it has produced so far. It belongs under one heading,
  // not both.
  const agentWorktreeWithChanges = {
    path: "/path/to/project.worktrees/feature/agent-dirty",
    branchName: "feature/agent-dirty",
    remote: "origin/feature/agent-dirty",
    remoteExists: false,
    pathExists: true,
    ahead: 0,
    uncommittedChanges: 2,
    agent: {
      name: "feature-dirty-2a",
      pid: 9188,
      live: true,
      interactive: false,
      waiting: false,
    },
    safeToRemove: false,
  };

  // The session finished and the worktree went back to being ordinary stale
  // work. `list` still names the session; cleanup must not be held by it.
  const finishedAgentWorktree = {
    path: "/path/to/project.worktrees/feature/agent-done",
    branchName: "feature/agent-done",
    remote: "origin/feature/agent-done",
    remoteExists: false,
    pathExists: true,
    ahead: 0,
    uncommittedChanges: 0,
    agent: {
      name: "feature-done-3b",
      pid: 9189,
      live: false,
      interactive: false,
      waiting: false,
    },
    safeToRemove: true,
  };

  // #89: a session that is only idle. The verdict was already computed from
  // `blocks`, so this one is safe and sits in the sweep like any stale worktree.
  const idleAgentWorktree = {
    path: "/path/to/project.worktrees/feature/agent-idle",
    branchName: "feature/agent-idle",
    remote: "origin/feature/agent-idle",
    remoteExists: false,
    pathExists: true,
    ahead: 0,
    uncommittedChanges: 0,
    agent: {
      name: "feature-idle-4c",
      pid: 9190,
      live: true,
      blocks: false,
      interactive: true,
      waiting: false,
    },
    safeToRemove: true,
  };

  // An idle session does not excuse uncommitted work: this one is held back, and
  // under the uncommitted heading, because the session is not what holds it.
  const idleAgentWorktreeWithChanges = {
    ...idleAgentWorktree,
    path: "/path/to/project.worktrees/feature/agent-idle-dirty",
    branchName: "feature/agent-idle-dirty",
    remote: "origin/feature/agent-idle-dirty",
    uncommittedChanges: 2,
    safeToRemove: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    const mockConfig = {
      runCommand: vi.fn().mockResolvedValue(undefined),
    } as any;
    cleanup = new Cleanup([], mockConfig);
    // No opener configured: every test in this block routes to `closeNothing`
    // and spawns no Herdr process. Spied rather than left to the global run()
    // mock so the gate is explicit, and so the undeclared `git config` call
    // does not warn on every test here.
    vi.spyOn(config, "gitGetConfigValue").mockResolvedValue("");
  });

  it("returns early with success message when no stale worktrees exist", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([unsafeWorktree]);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect((cleanup as any).parse).toHaveBeenCalledWith(Cleanup);
    expect(ora).toHaveBeenCalledWith("Gathering worktree branches");
    expect(spinnerMocks.start).toHaveBeenCalledTimes(1);
    expect(spinnerMocks.succeed).toHaveBeenCalledWith(
      "No stale worktree branches found.",
    );
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("prompts for confirmation and removes only safe worktrees when approved", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      safeWorktree,
      unsafeWorktree,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(true);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(spinnerMocks.info).toHaveBeenCalledTimes(1);
    expect(mockConfirm).toHaveBeenCalledWith({
      message: "Are you sure you want to delete it?",
      default: false,
    });
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("feature/safe"),
    );
    expect(
      logSpy.mock.calls.some((call) =>
        (call[0] ?? "").includes("feature/unsafe"),
      ),
    ).toBe(false);
    expect(mockRemove).toHaveBeenCalledWith([safeWorktree]);
  });

  it("does not remove worktrees when confirmation is declined", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([safeWorktree]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(false);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(mockConfirm).toHaveBeenCalledWith({
      message: "Are you sure you want to delete it?",
      default: false,
    });
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("feature/safe"),
    );
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("uses plural confirmation text and lists all safe worktrees", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      safeWorktree,
      safeWorktreeTwo,
      unsafeWorktree,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(true);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(spinnerMocks.info).toHaveBeenCalledWith(
      "Found 2 worktree branches that are marked safe to remove.",
    );
    expect(mockConfirm).toHaveBeenCalledWith({
      message: "Are you sure you want to delete them?",
      default: false,
    });
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("feature/safe"),
    );
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("feature/safe-two"),
    );
    expect(
      logSpy.mock.calls.some((call) =>
        (call[0] ?? "").includes("feature/unsafe"),
      ),
    ).toBe(false);
    expect(mockRemove).toHaveBeenCalledWith([safeWorktree, safeWorktreeTwo]);
  });

  it("skips confirmation and removes safe worktrees when --force is set", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      safeWorktree,
      unsafeWorktree,
    ]);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: true },
    });

    await cleanup.run();

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(spinnerMocks.info).not.toHaveBeenCalled();
    expect(spinnerMocks.stop).toHaveBeenCalledTimes(1);
    expect(mockRemove).toHaveBeenCalledWith([safeWorktree]);
  });

  it("reports worktrees skipped for uncommitted changes and removes the rest", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      safeWorktree,
      staleWorktreeWithChanges,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(true);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(logSpy).toHaveBeenCalledWith(
      "Skipped 1 worktree branch that has uncommitted changes:",
    );
    expect(logSpy).toHaveBeenCalledWith(
      "- feature/stale-dirty (Remote removed, 3 uncommitted changes)",
    );
    expect(mockRemove).toHaveBeenCalledWith([safeWorktree]);
  });

  it("reports skipped worktrees when --force is set", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      safeWorktree,
      staleWorktreeWithChanges,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: true },
    });

    await cleanup.run();

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(spinnerMocks.stop).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      "Skipped 1 worktree branch that has uncommitted changes:",
    );
    expect(logSpy).toHaveBeenCalledWith(
      "- feature/stale-dirty (Remote removed, 3 uncommitted changes)",
    );
    expect(mockRemove).toHaveBeenCalledWith([safeWorktree]);
  });

  it("distinguishes everything-skipped from nothing-found", async () => {
    const secondStaleWorktree = {
      ...staleWorktreeWithChanges,
      path: "/path/to/project.worktrees/feature/stale-dirty-two",
      branchName: "feature/stale-dirty-two",
      uncommittedChanges: 1,
    };
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      staleWorktreeWithChanges,
      secondStaleWorktree,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(spinnerMocks.succeed).not.toHaveBeenCalled();
    expect(spinnerMocks.info).toHaveBeenCalledWith(
      "No stale worktree branches can be removed safely.",
    );
    expect(logSpy).toHaveBeenCalledWith(
      "Skipped 2 worktree branches that have uncommitted changes:",
    );
    expect(logSpy).toHaveBeenCalledWith(
      "- feature/stale-dirty (Remote removed, 3 uncommitted changes)",
    );
    expect(logSpy).toHaveBeenCalledWith(
      "- feature/stale-dirty-two (Remote removed, 1 uncommitted change)",
    );
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });

  // The join is what puts an agent on the entry in the first place, so a cleanup
  // that never asked for it cannot see the session it is meant to respect.
  it("asks for the session join by default", async () => {
    const listSpy = vi
      .spyOn(git, "gitGetWorktreeList")
      .mockResolvedValue([safeWorktree]);
    vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(false);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(listSpy).toHaveBeenCalledWith({
      includeAgents: true,
      includeIssues: true,
      onIssueWarning: expect.any(Function),
    });
  });

  it("excludes a worktree with a live agent session and names the session", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      safeWorktree,
      agentWorktree,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(true);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(logSpy).toHaveBeenCalledWith(
      "Skipped 1 worktree branch with a live agent session:",
    );
    expect(logSpy).toHaveBeenCalledWith(
      "- feature/agent-live (Remote removed, Agent: feature-agent-1f)",
    );
    expect(mockRemove).toHaveBeenCalledWith([safeWorktree]);
  });

  it("removes a worktree whose agent session is only idle", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([idleAgentWorktree]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(true);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(
      logSpy.mock.calls.some((call) => (call[0] ?? "").startsWith("Skipped ")),
    ).toBe(false);
    expect(mockRemove).toHaveBeenCalledWith([idleAgentWorktree]);
  });

  it("names only the blocking session when an idle one is also in the sweep", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      idleAgentWorktree,
      agentWorktree,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(true);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(logSpy).toHaveBeenCalledWith(
      "Skipped 1 worktree branch with a live agent session:",
    );
    expect(
      logSpy.mock.calls.some((call) =>
        (call[0] ?? "").includes("feature/agent-idle (Remote removed, Agent"),
      ),
    ).toBe(false);
    expect(mockRemove).toHaveBeenCalledWith([idleAgentWorktree]);
  });

  it("still holds back a dirty worktree with an idle session, under the uncommitted heading", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      safeWorktree,
      idleAgentWorktreeWithChanges,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(true);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(logSpy).toHaveBeenCalledWith(
      "Skipped 1 worktree branch that has uncommitted changes:",
    );
    expect(
      logSpy.mock.calls.some((call) =>
        (call[0] ?? "").includes("with a live agent session"),
      ),
    ).toBe(false);
    expect(mockRemove).toHaveBeenCalledWith([safeWorktree]);
  });

  it("removes a worktree whose agent session has finished", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      finishedAgentWorktree,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(true);
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(
      logSpy.mock.calls.some((call) => (call[0] ?? "").startsWith("Skipped ")),
    ).toBe(false);
    expect(mockRemove).toHaveBeenCalledWith([finishedAgentWorktree]);
  });

  // F-030 / D6: the override overrules the verdict, not the lookup. Sessions are
  // always gathered, the sweep is classified as if none had been, and what the
  // sweep passes over is named.
  //
  // Expected values, decided from the fixtures before the code ran: the removed
  // set is what an agent-free run removes (live-clean, idle, ordinary stale),
  // because the cleanup page (":136-138", "deciding exactly as it did before
  // agents existed") and D6 say so. The live-and-dirty one stays held under the
  // uncommitted heading for the same reason. Only the live-clean one carried a
  // blocking session (`hasLiveAgent`), so it alone is named.
  describe("--ignore-agents", () => {
    const fixture = () => [
      agentWorktree,
      agentWorktreeWithChanges,
      idleAgentWorktree,
      safeWorktree,
    ];
    const removedPaths = [
      agentWorktree.path,
      idleAgentWorktree.path,
      safeWorktree.path,
    ];
    const heading = "Removing 1 worktree branch despite a live agent session:";

    const run = async (flags: Record<string, boolean>) => {
      const listSpy = vi
        .spyOn(git, "gitGetWorktreeList")
        .mockResolvedValue(fixture() as any);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
      const mockRemove = vi
        .spyOn(git, "gitRemoveWorktreesWithProgress")
        .mockImplementation(async (worktrees) => worktrees);
      (cleanup as any).parse = vi.fn().mockResolvedValue({ flags });
      await cleanup.run();
      return { listSpy, logSpy, mockRemove };
    };

    const logged = (logSpy: { mock: { calls: unknown[][] } }) =>
      logSpy.mock.calls.map((call) => String(call[0] ?? ""));

    it("gathers sessions with the flag", async () => {
      const { listSpy } = await run({ force: true, "ignore-agents": true });
      expect(listSpy).toHaveBeenCalledWith({
        includeAgents: true,
        includeIssues: true,
        onIssueWarning: expect.any(Function),
      });
    });

    it("gathers sessions without the flag", async () => {
      const { listSpy } = await run({ force: true });
      expect(listSpy).toHaveBeenCalledWith({
        includeAgents: true,
        includeIssues: true,
        onIssueWarning: expect.any(Function),
      });
    });

    it("removes the set an agent-free run removes", async () => {
      const { mockRemove } = await run({ force: true, "ignore-agents": true });

      expect(
        mockRemove.mock.calls[0][0].map((wt: WorktreeListEntry) => wt.path),
      ).toEqual(removedPaths);
    });

    it("still holds a live-agent worktree with uncommitted changes under the uncommitted heading", async () => {
      const { logSpy, mockRemove } = await run({
        force: true,
        "ignore-agents": true,
      });

      const lines = logged(logSpy);
      const at = lines.indexOf(
        "Skipped 1 worktree branch that has uncommitted changes:",
      );
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toContain("feature/agent-dirty");
      expect(
        mockRemove.mock.calls[0][0].map((wt: WorktreeListEntry) => wt.path),
      ).not.toContain(agentWorktreeWithChanges.path);
      expect(lines.some((l) => l.includes("with a live agent session"))).toBe(
        false,
      );
    });

    it("names only the removed worktree that carried a live session, with its detail, under --force", async () => {
      const { logSpy } = await run({ force: true, "ignore-agents": true });

      const lines = logged(logSpy);
      const at = lines.indexOf(heading);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toContain("feature/agent-live");
      expect(lines[at + 1]).toContain("feature-agent-1f");
      expect(lines.filter((l) => l.startsWith("Removing "))).toHaveLength(1);
      expect(lines.join("\n")).not.toContain("feature-idle-4c");
    });

    it("prints the heading before asking for confirmation without --force", async () => {
      const order: string[] = [];
      mockConfirm.mockImplementation(async () => {
        order.push("confirm");
        return true;
      });
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue(fixture() as any);
      vi.spyOn(cleanup, "log").mockImplementation((m) => {
        order.push(String(m));
      });
      vi.spyOn(git, "gitRemoveWorktreesWithProgress").mockImplementation(
        async (worktrees) => worktrees,
      );
      (cleanup as any).parse = vi
        .fn()
        .mockResolvedValue({ flags: { "ignore-agents": true } });

      await cleanup.run();

      expect(order.indexOf(heading)).toBeGreaterThanOrEqual(0);
      expect(order.indexOf(heading)).toBeLessThan(order.indexOf("confirm"));
    });

    it("pluralises the heading for two live sessions", async () => {
      const second = {
        ...agentWorktree,
        path: "/path/to/project.worktrees/feature/agent-live-two",
        branchName: "feature/agent-live-two",
      };
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
        agentWorktree,
        second,
      ] as any);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
      vi.spyOn(git, "gitRemoveWorktreesWithProgress").mockImplementation(
        async (worktrees) => worktrees,
      );
      (cleanup as any).parse = vi
        .fn()
        .mockResolvedValue({ flags: { force: true, "ignore-agents": true } });

      await cleanup.run();

      expect(logSpy).toHaveBeenCalledWith(
        "Removing 2 worktree branches despite a live agent session:",
      );
    });

    it("prints no such heading without the flag", async () => {
      const { logSpy } = await run({ force: true });

      expect(logged(logSpy).some((l) => l.startsWith("Removing "))).toBe(false);
    });

    // A session can still report a cwd whose directory is gone. Such a worktree
    // is safe whatever the session says (`isSafeToRemove` answers `pathExists`
    // first), so it is removed with or without the flag and the override swept
    // past nothing: D6's heading names what the flag changed, not every removed
    // worktree a session matched.
    it.each([
      [{ force: true }],
      [{ force: true, "ignore-agents": true }],
    ])("does not name a live session in a worktree whose directory is gone (%o)", async (flags) => {
      const gone = {
        ...agentWorktree,
        path: "/path/to/project.worktrees/feature/agent-gone",
        branchName: "feature/agent-gone",
        pathExists: false,
        safeToRemove: true,
      };
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([gone] as any);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
      const mockRemove = vi
        .spyOn(git, "gitRemoveWorktreesWithProgress")
        .mockImplementation(async (worktrees) => worktrees);
      (cleanup as any).parse = vi.fn().mockResolvedValue({ flags });

      await cleanup.run();

      expect(
        mockRemove.mock.calls[0][0].map((wt: WorktreeListEntry) => wt.path),
      ).toEqual([gone.path]);
      expect(logged(logSpy).some((l) => l.startsWith("Removing "))).toBe(false);
    });

    // §4: a failed lookup yields no sessions, so the run is today's run with no
    // extra heading (cleanup page, "no heading above either").
    it("prints no heading under the flag when the lookup found no sessions", async () => {
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue(
        fixture().map((wt) => ({ ...wt, agent: undefined })) as any,
      );
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
      vi.spyOn(git, "gitRemoveWorktreesWithProgress").mockImplementation(
        async (worktrees) => worktrees,
      );
      (cleanup as any).parse = vi
        .fn()
        .mockResolvedValue({ flags: { force: true, "ignore-agents": true } });

      await cleanup.run();

      expect(logged(logSpy).some((l) => l.startsWith("Removing "))).toBe(false);
    });

    it("keeps the flag description", () => {
      expect(Cleanup.flags["ignore-agents"].description).toBe(
        "Remove worktrees even when an agent session is living in them",
      );
    });
  });

  // --force answers the confirmation prompt, not the safety verdict, so a live
  // session survives it. That distinction is the whole reason --ignore-agents
  // exists as a separate flag. See AGENT-MODE-PLAN §4.
  it("does not let --force remove a worktree with a live agent session", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      safeWorktree,
      agentWorktree,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: true },
    });

    await cleanup.run();

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(
      "Skipped 1 worktree branch with a live agent session:",
    );
    expect(mockRemove).toHaveBeenCalledWith([safeWorktree]);
  });

  // A worktree an agent is working in almost always holds uncommitted work too.
  // Reporting it under both headings would double-count it and read as two
  // worktrees; the agent heading is the one that claims it, and the change count
  // still appears in its details.
  it("reports a dirty worktree with a live session under the agent heading only", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      safeWorktree,
      agentWorktreeWithChanges,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(true);
    vi.spyOn(git, "gitRemoveWorktreesWithProgress").mockImplementation(
      async (worktrees) => worktrees,
    );

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(logSpy).toHaveBeenCalledWith(
      "Skipped 1 worktree branch with a live agent session:",
    );
    expect(logSpy).toHaveBeenCalledWith(
      "- feature/agent-dirty (Remote removed, 2 uncommitted changes, Agent: feature-dirty-2a)",
    );
    expect(
      logSpy.mock.calls.filter((call) =>
        (call[0] ?? "").includes("feature/agent-dirty"),
      ),
    ).toHaveLength(1);
    expect(
      logSpy.mock.calls.some((call) =>
        (call[0] ?? "").includes("uncommitted changes:"),
      ),
    ).toBe(false);
  });

  it("reports agent hold-backs when nothing at all can be removed", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      agentWorktree,
      staleWorktreeWithChanges,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(spinnerMocks.succeed).not.toHaveBeenCalled();
    expect(spinnerMocks.info).toHaveBeenCalledWith(
      "No stale worktree branches can be removed safely.",
    );
    expect(logSpy).toHaveBeenCalledWith(
      "Skipped 1 worktree branch that has uncommitted changes:",
    );
    expect(logSpy).toHaveBeenCalledWith(
      "Skipped 1 worktree branch with a live agent session:",
    );
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });

  // A worktree whose directory is already gone is safe to remove whatever its
  // change count says, so it must not also be announced as held back. Both
  // reports are gated on the verdict for exactly this reason. See findings.md
  // F-003.
  it("claims a worktree whose directory is gone for at most one report", async () => {
    const ghostWorktree = {
      path: "/path/to/project.worktrees/feature/ghost",
      branchName: "feature/ghost",
      remote: "origin/feature/ghost",
      remoteExists: false,
      pathExists: false,
      uncommittedChanges: 3,
      safeToRemove: true,
    };
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([ghostWorktree]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: true },
    });

    await cleanup.run();

    expect(
      logSpy.mock.calls.some((call) => (call[0] ?? "").startsWith("Skipped ")),
    ).toBe(false);
    expect(mockRemove).toHaveBeenCalledWith([ghostWorktree]);
  });

  // Only worktrees cleanup would otherwise have swept are reported. An active
  // branch that happens to be dirty was never a candidate, so naming it here
  // would be noise. See CLEANUP-DATA-LOSS-PLAN §4.2.
  it("does not report an active worktree that merely holds uncommitted changes", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
      safeWorktree,
      unsafeWorktree,
    ]);
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
    mockConfirm.mockResolvedValue(true);
    vi.spyOn(git, "gitRemoveWorktreesWithProgress").mockImplementation(
      async (worktrees) => worktrees,
    );

    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await cleanup.run();

    expect(
      logSpy.mock.calls.some((call) => (call[0] ?? "").startsWith("Skipped ")),
    ).toBe(false);
  });

  // The verdicts D1 changes. Each entry takes its `safeToRemove` from the real
  // predicate rather than hand-setting it, as the merged-with-work fixture in
  // remove.test.ts already does — a hand-set verdict would keep passing even if
  // the classification regressed, which is the whole thing under test here.
  describe("worktrees carrying unpushed commits", () => {
    function entryWithVerdict(overrides: Partial<WorktreeListEntry>) {
      const entry: WorktreeListEntry = {
        path: "/path/to/project.worktrees/feature/np",
        branchName: "feature/np",
        remote: "",
        remoteExists: false,
        pathExists: true,
        uncommittedChanges: 0,
        ...overrides,
      };
      return { ...entry, safeToRemove: git.isSafeToRemove(entry) };
    }

    // The incident itself: never pushed, one commit, no remote to compare
    // against. Before this phase cleanup listed it as safe and deleted it.
    const neverPushedWithCommits = entryWithVerdict({ ahead: 1 });

    // The count could not be taken at all, so nothing is known about what this
    // worktree holds. Unknown is never safe.
    const uncountable = entryWithVerdict({
      branchName: "feature/uncountable",
      path: "/path/to/project.worktrees/feature/uncountable",
      ahead: undefined,
      aheadUnknownReason: "no comparison base",
    });

    // Q1 of cleanup-data-loss, come due: the remote was deleted but the local
    // branch still carries commits that were never on it.
    const deletedRemoteWithCommits = entryWithVerdict({
      branchName: "feature/gone-remote",
      path: "/path/to/project.worktrees/feature/gone-remote",
      remote: "origin/feature/gone-remote",
      remoteExists: false,
      ahead: 2,
    });

    it("classifies all three as not safe to remove", () => {
      expect(neverPushedWithCommits.safeToRemove).toBe(false);
      expect(uncountable.safeToRemove).toBe(false);
      expect(deletedRemoteWithCommits.safeToRemove).toBe(false);
    });

    it("does not remove a never-pushed worktree carrying commits", async () => {
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
        safeWorktree,
        neverPushedWithCommits,
      ]);
      vi.spyOn(cleanup, "log").mockImplementation(() => {});
      mockConfirm.mockResolvedValue(true);
      const mockRemove = vi
        .spyOn(git, "gitRemoveWorktreesWithProgress")
        .mockImplementation(async (worktrees) => worktrees);

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: false },
      });

      await cleanup.run();

      expect(mockRemove).toHaveBeenCalledWith([safeWorktree]);
    });

    // --force answers the confirmation, never the safety verdict. This is the
    // distinction cleanup-data-loss settled and the flag most likely to be
    // reached for by someone whose sweep just stopped finding things.
    it("does not let --force remove one either", async () => {
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
        neverPushedWithCommits,
        uncountable,
        deletedRemoteWithCommits,
      ]);
      vi.spyOn(cleanup, "log").mockImplementation(() => {});
      const mockRemove = vi
        .spyOn(git, "gitRemoveWorktreesWithProgress")
        .mockImplementation(async (worktrees) => worktrees);

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: true },
      });

      await cleanup.run();

      expect(mockRemove).not.toHaveBeenCalled();
    });
  });

  // D6 and F-059. The incident printed `- feature/52-herdr-space-closer` with
  // nothing after it, and a bare line reads as "no reason found" — which is
  // what made it possible to approve. Nothing pinned the format of these lines
  // before this phase; only the heading above them was asserted.
  describe("every candidate and every hold-back is named", () => {
    function withVerdict(overrides: Partial<WorktreeListEntry>) {
      const entry: WorktreeListEntry = {
        path: "/path/to/project.worktrees/feature/x",
        branchName: "feature/x",
        remote: "",
        remoteExists: false,
        pathExists: true,
        uncommittedChanges: 0,
        ...overrides,
      };
      return { ...entry, safeToRemove: git.isSafeToRemove(entry) };
    }

    // Typed on the shape actually used rather than on vi.spyOn's return, which
    // is generic enough to lose the call signature and leave `call` implicitly
    // any under `strict`.
    function logLines(spy: { mock: { calls: unknown[][] } }): string[] {
      return spy.mock.calls
        .map((call) => String(call[0] ?? ""))
        .filter((line) => line.startsWith("- "));
    }

    // Every shape the four fields can take. The ones that come back safe are
    // exactly the lines this listing has to justify.
    const everyShape = [false, true].flatMap((pathExists) =>
      ["", "origin/feature/x"].flatMap((remote) =>
        [false, true].flatMap((remoteExists) =>
          [undefined, 0, 2].map((ahead) =>
            withVerdict({ pathExists, remote, remoteExists, ahead }),
          ),
        ),
      ),
    );

    it("covers shapes that are safe and shapes that are not", () => {
      const safe = everyShape.filter((wt) => wt.safeToRemove === true);
      expect(safe.length).toBeGreaterThan(0);
      expect(safe.length).toBeLessThan(everyShape.length);
    });

    // The assertion the incident needed. Run with only safe worktrees, so
    // every "- " line is a removal candidate rather than a hold-back.
    it("prints no candidate line without a reason, for any shape", async () => {
      const safe = everyShape
        .filter((wt) => wt.safeToRemove === true)
        .map((wt, index) => ({
          ...wt,
          branchName: `feature/x${index}`,
          path: `/path/to/project.worktrees/feature/x${index}`,
        }));
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue(safe);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
      mockConfirm.mockResolvedValue(false);

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: false },
      });

      await cleanup.run();

      const lines = logLines(logSpy);
      expect(lines).toHaveLength(safe.length);
      for (const line of lines) {
        // `- <branch> (<reason>)`, with the reason never empty.
        expect(line).toMatch(/^- \S+ \(.+\)$/);
      }
    });

    it("names the reason a no-remote worktree qualified", async () => {
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
        withVerdict({ ahead: 0 }),
      ]);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
      mockConfirm.mockResolvedValue(false);

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: false },
      });

      await cleanup.run();

      expect(logSpy).toHaveBeenCalledWith(
        "- feature/x (No tracked remote, no unpushed commits)",
      );
    });

    it("names the reason a deleted-remote worktree qualified", async () => {
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
        withVerdict({ remote: "origin/feature/x", ahead: 0 }),
      ]);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
      mockConfirm.mockResolvedValue(false);

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: false },
      });

      await cleanup.run();

      expect(logSpy).toHaveBeenCalledWith(
        "- feature/x (Remote removed, no unpushed commits)",
      );
    });

    // The fourth reason string, and the one the squash-merge regression needed.
    // "no unpushed commits" would be a false claim about this worktree — it has
    // seven — so the reason says where they went instead, which is a fact the
    // reader can check.
    it("names the base a merged worktree landed in", async () => {
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
        withVerdict({
          remote: "origin/feature/x",
          ahead: 7,
          mergedInto: "origin/main",
        }),
      ]);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
      mockConfirm.mockResolvedValue(false);

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: false },
      });

      await cleanup.run();

      expect(logSpy).toHaveBeenCalledWith(
        "- feature/x (Remote removed, merged into origin/main)",
      );
    });

    // The third reason string. Produced by most of the safe shapes above,
    // where the regex accepts any replacement — and quoted verbatim on the
    // cleanup page, so drift between code and docs would otherwise be silent.
    it("names the reason a worktree with no directory qualified", async () => {
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
        withVerdict({ pathExists: false }),
      ]);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
      mockConfirm.mockResolvedValue(false);

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: false },
      });

      await cleanup.run();

      expect(logSpy).toHaveBeenCalledWith("- feature/x (Path does not exist)");
    });

    // N1: an uncountable worktree an agent is living in lands under the
    // uncountable heading, not the agent one, because the agent probe keeps
    // the uncounted ahead and declines it. The session still has to be named.
    it("names the agent session on an uncountable worktree", async () => {
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
        withVerdict({
          branchName: "feature/agent-uncountable",
          ahead: undefined,
          aheadUnknownReason: "no comparison base",
          agent: {
            name: "feature-au-1f",
            pid: 9191,
            live: true,
            interactive: false,
            waiting: false,
          },
        }),
      ]);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: false },
      });

      await cleanup.run();

      const lines = logLines(logSpy);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("Unpushed commits unknown");
      expect(lines[0]).toContain("Agent: feature-au-1f");
    });

    // F-059. A worktree cleanup cannot classify used to reach none of its
    // sets, so the run looked exactly like a run with nothing to do.
    const uncountable = withVerdict({
      branchName: "feature/uncountable",
      ahead: undefined,
      aheadUnknownReason: "no comparison base",
    });

    it("does not report nothing found when a worktree could not be counted", async () => {
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([uncountable]);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: false },
      });

      await cleanup.run();

      expect(spinnerMocks.succeed).not.toHaveBeenCalledWith(
        "No stale worktree branches found.",
      );
      expect(logSpy).toHaveBeenCalledWith(
        "Skipped 1 worktree branch whose unpushed commits could not be counted:",
      );
      expect(logSpy).toHaveBeenCalledWith(
        "- feature/uncountable (Unpushed commits unknown: no comparison base)",
      );
    });

    // #382. A branch with no live remote, ahead of its base with nothing found
    // there, reached none of the headings and was passed over in silence: the
    // run looked like one with nothing to clean up.
    describe("a branch whose commits were not found in the base", () => {
      const unmerged = withVerdict({
        branchName: "feature/unmerged",
        remote: "origin/feature/unmerged",
        remoteExists: false,
        ahead: 9,
        mergedInto: undefined,
      });

      it("names it, and the base it was counted against", async () => {
        vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([unmerged]);
        vi.spyOn(git, "gitGetComparisonBase").mockResolvedValue("origin/main");
        const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});

        (cleanup as any).parse = vi.fn().mockResolvedValue({
          flags: { force: false },
        });

        await cleanup.run();

        expect(spinnerMocks.succeed).not.toHaveBeenCalledWith(
          "No stale worktree branches found.",
        );
        expect(logSpy).toHaveBeenCalledWith(
          "Skipped 1 worktree branch with unpushed commits not found in origin/main:",
        );
        expect(logSpy).toHaveBeenCalledWith(
          "- feature/unmerged (Remote removed, Ahead: 9)",
        );
      });

      // #368's record: its `.git` is gone but its branch was counted from the
      // repository, so it is held back for the same reason and named the same way.
      it("names a record whose directory lost its .git", async () => {
        vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
          { ...unmerged, pathExists: false, prunable: true },
        ]);
        vi.spyOn(git, "gitGetComparisonBase").mockResolvedValue("origin/main");
        const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});

        (cleanup as any).parse = vi.fn().mockResolvedValue({
          flags: { force: false },
        });

        await cleanup.run();

        expect(logSpy).toHaveBeenCalledWith(
          "Skipped 1 worktree branch with unpushed commits not found in origin/main:",
        );
      });

      it("leaves a branch on a live remote unmentioned", async () => {
        vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
          withVerdict({
            branchName: "feature/active",
            remote: "origin/feature/active",
            remoteExists: true,
            ahead: 2,
          }),
        ]);
        const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});

        (cleanup as any).parse = vi.fn().mockResolvedValue({
          flags: { force: false },
        });

        await cleanup.run();

        expect(logSpy).not.toHaveBeenCalledWith(
          expect.stringContaining("not found in"),
        );
      });
    });

    // The regression Phase 3 introduced: this worktree used to be named under
    // the uncommitted-changes heading and then appeared nowhere at all.
    it("names a worktree that is both dirty and uncountable", async () => {
      const dirtyAndUncountable = withVerdict({
        branchName: "feature/dirty-uncountable",
        ahead: undefined,
        aheadUnknownReason: "no comparison base",
        uncommittedChanges: 3,
      });
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
        dirtyAndUncountable,
      ]);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: false },
      });

      await cleanup.run();

      const lines = logLines(logSpy);
      expect(lines).toHaveLength(1);
      // Both facts survive: why it could not be counted, and the work in it.
      expect(lines[0]).toContain("Unpushed commits unknown");
      expect(lines[0]).toContain("3 uncommitted changes");
    });

    // The widened condition F-059 records: nothing the gather returns may be
    // held back and unmentioned. Active work is not "held back" — a worktree
    // tracking a live remote was never cleanup's business — so the rule is
    // about the uncountable ones, and it is checked by construction here.
    it("reports every uncountable worktree exactly once", async () => {
      const dirty = withVerdict({
        branchName: "feature/d",
        path: "/path/to/project.worktrees/feature/d",
        ahead: undefined,
        aheadUnknownReason: "no comparison base",
        uncommittedChanges: 2,
      });
      const withAgent = withVerdict({
        branchName: "feature/a",
        path: "/path/to/project.worktrees/feature/a",
        ahead: undefined,
        aheadUnknownReason: "origin/gone could not be resolved",
        agent: {
          name: "feature-a-1f",
          pid: 9190,
          live: true,
          interactive: false,
          waiting: false,
        },
      });
      vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([
        uncountable,
        dirty,
        withAgent,
      ]);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});

      (cleanup as any).parse = vi.fn().mockResolvedValue({
        flags: { force: false },
      });

      await cleanup.run();

      const lines = logLines(logSpy);
      for (const branchName of [
        "feature/uncountable",
        "feature/d",
        "feature/a",
      ]) {
        const named = lines.filter((line) => line.includes(branchName));
        expect(named).toHaveLength(1);
      }
    });
  });

  // The Linear signal (#114). Expected verdicts come from the plan's D4 matrix and
  // section 4.4, not from `isSafeToRemove`: a canceled issue makes a worktree
  // removable only with no uncommitted changes, no live agent, nothing unpushed
  // and the remote's confirmation of the tip; every other canceled worktree is
  // reported under exactly one heading. `safeToRemove` in each fixture is that
  // table's answer, written by hand; the hold-back probes then re-derive it with
  // the real predicate, which is the behaviour under test.
  describe("a canceled Linear issue", () => {
    const canceled = (
      branch: string,
      key: string,
      over: Partial<WorktreeListEntry> = {},
      remoteConfirmed: boolean | undefined = true,
    ): WorktreeListEntry => ({
      path: `/path/to/project.worktrees/${branch}`,
      branchName: branch,
      remote: `origin/${branch}`,
      remoteExists: true,
      ahead: 0,
      behind: 0,
      pathExists: true,
      uncommittedChanges: 0,
      issue: {
        provider: "linear",
        key,
        state: "canceled",
        ...(remoteConfirmed === undefined ? {} : { remoteConfirmed }),
      },
      safeToRemove: false,
      ...over,
    });

    const liveAgent = {
      name: "feature-agent-1f",
      pid: 9187,
      live: true,
      interactive: false,
      waiting: false,
    };

    const heading = (n: number) =>
      n === 1
        ? "Skipped 1 worktree branch whose Linear issue is canceled but whose commits are not confirmed on its remote:"
        : `Skipped ${n} worktree branches whose Linear issue is canceled but whose commits are not confirmed on their remote:`;

    const run = async (
      list: WorktreeListEntry[],
      flags: Record<string, boolean> = { force: true },
    ) => {
      const listSpy = vi
        .spyOn(git, "gitGetWorktreeList")
        .mockResolvedValue(list);
      const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});
      const mockRemove = vi
        .spyOn(git, "gitRemoveWorktreesWithProgress")
        .mockImplementation(async (worktrees) => worktrees);
      (cleanup as any).parse = vi.fn().mockResolvedValue({ flags });
      await cleanup.run();
      const lines = logSpy.mock.calls.map((call) => String(call[0] ?? ""));
      const removed = (mockRemove.mock.calls[0]?.[0] ?? []).map(
        (wt: WorktreeListEntry) => wt.branchName,
      );
      return { listSpy, lines, removed };
    };

    const headings = (lines: string[]) =>
      lines.filter((l) => l.startsWith("Skipped"));

    it("asks the gather for the issue signal and routes its warning to warn", async () => {
      const warnSpy = vi
        .spyOn(cleanup, "warn")
        .mockImplementation((input) => input);
      const { listSpy } = await run([safeWorktree]);

      expect(listSpy).toHaveBeenCalledWith({
        includeAgents: true,
        includeIssues: true,
        onIssueWarning: expect.any(Function),
      });
      const { onIssueWarning } = listSpy.mock.calls[0][0] as {
        onIssueWarning: (message: string) => void;
      };
      onIssueWarning("Linear: nope");
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith("Linear: nope");
    });

    it("lists a canceled, pushed, clean worktree with its reason and removes it", async () => {
      const wt = canceled("feature/eng-123", "ENG-123", {
        safeToRemove: true,
      });
      mockConfirm.mockResolvedValue(true);
      const { lines, removed } = await run([wt], { force: false });

      expect(lines).toContain(
        "- feature/eng-123 (Linear issue ENG-123 canceled, no unpushed commits)",
      );
      expect(headings(lines)).toHaveLength(0);
      expect(removed).toEqual(["feature/eng-123"]);
    });

    it("removes it under --force too", async () => {
      const wt = canceled("feature/eng-123", "ENG-123", {
        safeToRemove: true,
      });
      const { removed } = await run([wt], { force: true });

      expect(removed).toEqual(["feature/eng-123"]);
    });

    it("keeps naming a deleted remote as the reason when the issue is not what qualified it", async () => {
      const wt = canceled("feature/eng-5", "ENG-5", {
        remoteExists: false,
        safeToRemove: true,
      });
      mockConfirm.mockResolvedValue(false);
      const { lines } = await run([wt], { force: false });

      expect(lines).toContain(
        "- feature/eng-5 (Remote removed, no unpushed commits)",
      );
    });

    it("holds back one with unpushed commits, names it under the new heading and removes nothing", async () => {
      const wt = canceled(
        "feature/eng-124",
        "ENG-124",
        { ahead: 2 },
        undefined,
      );
      const { lines, removed } = await run([wt]);

      const at = lines.indexOf(heading(1));
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toBe(
        "- feature/eng-124 (Ahead: 2, Linear ENG-124: canceled)",
      );
      expect(headings(lines)).toHaveLength(1);
      expect(removed).toEqual([]);
    });

    // #382: with no live remote and commits not found in the base, a canceled
    // worktree also answers the unmerged heading's predicate. It is named once,
    // under this heading, which outranks that one.
    it("names a canceled worktree with no live remote under this heading only", async () => {
      vi.spyOn(git, "gitGetComparisonBase").mockResolvedValue("origin/main");
      const wt = canceled(
        "feature/eng-126",
        "ENG-126",
        { remoteExists: false, ahead: 2 },
        undefined,
      );
      const { lines, removed } = await run([wt]);

      expect(lines).toContain(heading(1));
      expect(headings(lines)).toHaveLength(1);
      expect(removed).toEqual([]);
    });

    it("holds back one level with its tracking ref whose remote did not confirm the tip", async () => {
      const wt = canceled("feature/eng-125", "ENG-125", {}, false);
      const { lines, removed } = await run([wt]);

      const at = lines.indexOf(heading(1));
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toBe(
        "- feature/eng-125 (Linear ENG-125: canceled)",
      );
      expect(headings(lines)).toHaveLength(1);
      expect(removed).toEqual([]);
    });

    it("pluralises the heading and counts it as held back when nothing else is removable", async () => {
      const list = [
        canceled("feature/eng-124", "ENG-124", { ahead: 2 }, undefined),
        canceled("feature/eng-125", "ENG-125", {}, false),
      ];
      mockConfirm.mockResolvedValue(true);
      const { lines, removed } = await run(list, { force: false });

      expect(spinnerMocks.info).toHaveBeenCalledWith(
        "No stale worktree branches can be removed safely.",
      );
      expect(spinnerMocks.succeed).not.toHaveBeenCalled();
      expect(lines).toContain(heading(2));
      expect(mockConfirm).not.toHaveBeenCalled();
      expect(removed).toEqual([]);
    });

    it("reports the new heading beside a removal", async () => {
      const list = [
        safeWorktree,
        canceled("feature/eng-125", "ENG-125", {}, false),
      ];
      const { lines, removed } = await run(list);

      expect(lines).toContain(heading(1));
      expect(removed).toEqual(["feature/safe"]);
    });

    it("reports a confirmed, pushed worktree with uncommitted changes under the uncommitted heading only", async () => {
      const wt = canceled("feature/eng-126", "ENG-126", {
        uncommittedChanges: 3,
      });
      const { lines, removed } = await run([wt]);

      const at = lines.indexOf(
        "Skipped 1 worktree branch that has uncommitted changes:",
      );
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toContain("feature/eng-126");
      expect(headings(lines)).toHaveLength(1);
      expect(removed).toEqual([]);
    });

    it("reports an unconfirmed one with uncommitted changes under the new heading only, with the count", async () => {
      // Plan 4.4 does not say which heading wins here. The uncommitted probe
      // re-derives the verdict with the count zeroed and the tip is still
      // unconfirmed, so it declines the entry; the new heading claims it and
      // its details carry the count.
      const wt = canceled(
        "feature/eng-127",
        "ENG-127",
        { uncommittedChanges: 2 },
        false,
      );
      const { lines, removed } = await run([wt]);

      const at = lines.indexOf(heading(1));
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toBe(
        "- feature/eng-127 (2 uncommitted changes, Linear ENG-127: canceled)",
      );
      expect(headings(lines)).toHaveLength(1);
      expect(removed).toEqual([]);
    });

    it("reports a confirmed one with a live agent under the agent heading only", async () => {
      const wt = canceled("feature/eng-128", "ENG-128", { agent: liveAgent });
      const { lines, removed } = await run([wt]);

      expect(lines).toContain(
        "Skipped 1 worktree branch with a live agent session:",
      );
      expect(headings(lines)).toHaveLength(1);
      expect(removed).toEqual([]);
    });

    it("reports a confirmed one with an agent and uncommitted changes under the agent heading only", async () => {
      const wt = canceled("feature/eng-129", "ENG-129", {
        agent: liveAgent,
        uncommittedChanges: 2,
      });
      const { lines } = await run([wt]);

      expect(lines).toContain(
        "Skipped 1 worktree branch with a live agent session:",
      );
      expect(headings(lines)).toHaveLength(1);
    });

    it("reports an unconfirmed one with a live agent under the new heading only", async () => {
      // Not decided by the plan: the agent probe re-derives the verdict and an
      // unconfirmed tip still declines it, so the new heading claims it. The
      // session is named, like the uncountable heading: it is the more
      // actionable fact.
      const wt = canceled(
        "feature/eng-130",
        "ENG-130",
        { agent: liveAgent },
        false,
      );
      const { lines } = await run([wt]);

      const at = lines.indexOf(heading(1));
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toBe(
        "- feature/eng-130 (Agent: feature-agent-1f, Linear ENG-130: canceled)",
      );
      expect(headings(lines)).toHaveLength(1);
    });

    it("reports a canceled worktree whose ahead count could not be taken under the uncountable heading only", async () => {
      const wt = canceled(
        "feature/eng-131",
        "ENG-131",
        { ahead: undefined, aheadUnknownReason: "no comparison base" },
        undefined,
      );
      const { lines } = await run([wt]);

      expect(
        lines.filter((l) => l.includes("could not be counted")),
      ).toHaveLength(1);
      expect(headings(lines)).toHaveLength(1);
    });

    it("never reports a worktree whose issue is not canceled under the new heading", async () => {
      const wt = canceled("feature/eng-132", "ENG-132", { ahead: 2 });
      wt.issue = { provider: "linear", key: "ENG-132", state: "started" };
      const { lines } = await run([wt]);

      expect(headings(lines)).toHaveLength(0);
    });

    it("keeps the signal under --ignore-agents", async () => {
      const wt = canceled("feature/eng-133", "ENG-133", { agent: liveAgent });
      const { lines, removed } = await run([wt], {
        force: true,
        "ignore-agents": true,
      });

      expect(removed).toEqual(["feature/eng-133"]);
      expect(lines).toContain(
        "Removing 1 worktree branch despite a live agent session:",
      );
    });

    it("still holds an unconfirmed one back under --ignore-agents", async () => {
      const wt = canceled(
        "feature/eng-134",
        "ENG-134",
        { agent: liveAgent },
        false,
      );
      const { lines, removed } = await run([wt], {
        force: true,
        "ignore-agents": true,
      });

      expect(removed).toEqual([]);
      expect(lines).toContain(heading(1));
    });

    it("prints one warning and removes what it would have without the signal when the lookup failed", async () => {
      const warnSpy = vi
        .spyOn(cleanup, "warn")
        .mockImplementation((input) => input);
      vi.spyOn(git, "gitGetWorktreeList").mockImplementation((async (
        options: { onIssueWarning?: (message: string) => void } = {},
      ) => {
        options.onIssueWarning?.(
          "Linear: Authentication failed; canceled issues were not considered.",
        );
        return [safeWorktree, unsafeWorktree];
      }) as any);
      vi.spyOn(cleanup, "log").mockImplementation(() => {});
      const mockRemove = vi
        .spyOn(git, "gitRemoveWorktreesWithProgress")
        .mockImplementation(async (worktrees) => worktrees);
      (cleanup as any).parse = vi
        .fn()
        .mockResolvedValue({ flags: { force: true } });

      await cleanup.run();

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        "Linear: Authentication failed; canceled issues were not considered.",
      );
      expect(mockRemove).toHaveBeenCalledWith([safeWorktree]);
    });
  });

  it("fails naming --force, without asking, when non-interactive and not forced", async () => {
    setNonInteractive(true);
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([safeWorktree]);
    vi.spyOn(cleanup, "log").mockImplementation(() => {});
    const mockRemove = vi
      .spyOn(git, "gitRemoveWorktreesWithProgress")
      .mockImplementation(async (worktrees) => worktrees);
    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });

    await expect(cleanup.run()).rejects.toMatchObject({
      message:
        "no default for confirmation to delete the stale worktrees; pass --force",
      oclif: { exit: 2 },
    });
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });
});

/**
 * What `cleanup` does to the Herdr spaces of the worktrees it deletes.
 *
 * The held-back case is the one that matters most here: `cleanup` routinely
 * selects a set and removes a subset of it, so "close what was removed" and
 * "close what was found" come apart on every ordinary run — unlike `remove`,
 * where they usually coincide.
 */
describe("cleanup command — the herdr closer", () => {
  const gitRootPath = "/path/to/project";
  const safePath = `${gitRootPath}.worktrees/feature/safe`;
  const dirtyPath = `${gitRootPath}.worktrees/feature/stale-dirty`;

  const safe = {
    path: safePath,
    branchName: "feature/safe",
    remote: "origin/feature/safe",
    ahead: 0,
    behind: 0,
    remoteExists: false,
    pathExists: true,
    uncommittedChanges: 0,
    safeToRemove: true,
  };

  // Held back by isSafeToRemove, so it never enters the removal set — and its
  // space must survive.
  const dirty = {
    ...safe,
    path: dirtyPath,
    branchName: "feature/stale-dirty",
    uncommittedChanges: 3,
    safeToRemove: false,
  };

  let cleanup: Cleanup;
  let mockClose: ReturnType<typeof vi.spyOn>;
  let mockList: ReturnType<typeof vi.spyOn>;
  /** What happened, in the order it happened. D2 is an ordering claim. */
  let calls: string[];
  const mockConfirm = vi.mocked(confirm);

  function setConfig(values: Partial<Record<ConfigName, string>>) {
    vi.spyOn(config, "gitGetConfigValue").mockImplementation(
      async (name: ConfigName) => values[name] ?? "",
    );
  }

  function removalAnswers(entries: (typeof safe)[]) {
    vi.spyOn(git, "gitRemoveWorktreesWithProgress").mockImplementation(
      async () => {
        calls.push("remove");
        return entries;
      },
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    calls = [];
    cleanup = new Cleanup([], { runCommand: vi.fn() } as any);
    vi.spyOn(cleanup, "log").mockImplementation(() => {});
    vi.spyOn(git, "gitGetRootPath").mockResolvedValue(gitRootPath);
    vi.spyOn(git, "gitGetAbsoluteWorktreesPath").mockResolvedValue(
      `${gitRootPath}.worktrees`,
    );
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue([safe, dirty]);
    removalAnswers([safe]);
    vi.spyOn(herdr, "isHerdrInstalled").mockResolvedValue(true);
    mockList = vi
      .spyOn(herdr, "listHerdrWorktrees")
      .mockImplementation(async () => {
        calls.push("list");
        return {
          sourceWorkspaceId: "w5",
          worktrees: [
            { path: gitRootPath, workspaceId: "w5" },
            { path: safePath, workspaceId: "wQ" },
            { path: dirtyPath, workspaceId: "wR" },
          ],
        };
      });
    mockClose = vi.spyOn(herdr, "closeHerdrWorkspace").mockResolvedValue();
    setConfig({ opener: "herdr" });
    mockConfirm.mockResolvedValue(true);
    (cleanup as any).parse = vi
      .fn()
      .mockResolvedValue({ flags: { force: false } });
  });

  it("closes the space of every worktree it removed", async () => {
    await cleanup.run();

    expect(mockClose).toHaveBeenCalledWith("wQ");
  });

  it("reads the listing before the removal, never after", async () => {
    // D2. The removal drops git's record of each worktree, which takes these
    // entries out of Herdr's listing — resolve afterwards and every space is
    // orphaned with nothing said about it.
    await cleanup.run();

    expect(calls).toEqual(["list", "remove"]);
  });

  it("leaves the space of a worktree held back for uncommitted changes open", async () => {
    // §8's manual check, as an assertion. Worth being precise about what holds
    // it: the held-back worktree never enters the removal set at all, because
    // `worktrees` is already filtered to safeToRemove — so this is the closer
    // inheriting isSafeToRemove's verdict and adding no opinion of its own
    // (§2), not the D4 "only what was removed" guard. The failing-removal case
    // below is what pins D4 here.
    await cleanup.run();

    expect(mockClose).not.toHaveBeenCalledWith("wR");
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it("closes nothing when the confirmation is declined", async () => {
    mockConfirm.mockResolvedValue(false);

    await cleanup.run();

    expect(mockClose).not.toHaveBeenCalled();
  });

  it("spawns no lookup when the confirmation is declined", async () => {
    // The closer is resolved after the prompt, so a declined run costs nothing.
    mockConfirm.mockResolvedValue(false);

    await cleanup.run();

    expect(mockList).not.toHaveBeenCalled();
  });

  it("closes nothing when a removal failed and the helper did not return it", async () => {
    // D4, and what actually pins it here: the set was selected and removed, but
    // the helper got through none of it.
    removalAnswers([]);

    await cleanup.run();

    expect(mockClose).not.toHaveBeenCalled();
  });

  it("spawns no herdr process at all for a non-herdr opener", async () => {
    setConfig({ opener: "" });

    await cleanup.run();

    expect(mockList).not.toHaveBeenCalled();
    expect(mockClose).not.toHaveBeenCalled();
    expect(mockRunCapturing).not.toHaveBeenCalled();
  });
});

describe("cleanup command — locale-aware counts", () => {
  // The runtime default locale is fixed when Node starts, so a test cannot set
  // it from inside the process. Supply de-DE wherever formatCount asks for the
  // default, which leaves the real Intl.NumberFormat doing the formatting.
  // de-DE groups four-digit numbers with "." (CLDR), so "1.234" cannot be
  // mistaken for the raw number, and the test does not depend on the machine's
  // own locale. Four digits is the smallest count that proves the grouping.
  const RealNumberFormat = Intl.NumberFormat;
  const count = 1234;
  const formatted = "1.234";

  const makeEntries = (overrides: Partial<WorktreeListEntry>) =>
    Array.from({ length: count }, (_, i) => ({
      path: `/path/to/project.worktrees/feature/w${i}`,
      branchName: `feature/w${i}`,
      remote: `origin/feature/w${i}`,
      ahead: 0,
      behind: 0,
      remoteExists: false,
      pathExists: true,
      uncommittedChanges: 0,
      safeToRemove: true,
      ...overrides,
    })) as WorktreeListEntry[];

  let cleanup: Cleanup;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Intl, "NumberFormat").mockImplementation(function (
      locale?: any,
      options?: any,
    ) {
      return new RealNumberFormat(locale ?? "de-DE", options);
    } as any);
    cleanup = new Cleanup([], { runCommand: vi.fn() } as any);
    vi.spyOn(config, "gitGetConfigValue").mockResolvedValue("");
    (cleanup as any).parse = vi.fn().mockResolvedValue({
      flags: { force: false },
    });
  });

  afterEach(() => {
    vi.mocked(Intl.NumberFormat).mockRestore();
  });

  it("groups the count in the found heading under the pinned locale", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue(makeEntries({}));
    vi.spyOn(cleanup, "log").mockImplementation(() => {});
    vi.mocked(confirm).mockResolvedValue(false);

    await cleanup.run();

    expect(spinnerMocks.info).toHaveBeenCalledWith(
      `Found ${formatted} worktree branches that are marked safe to remove.`,
    );
  });

  it("groups the count in a skipped heading under the pinned locale", async () => {
    vi.spyOn(git, "gitGetWorktreeList").mockResolvedValue(
      makeEntries({ uncommittedChanges: 1, safeToRemove: false }),
    );
    const logSpy = vi.spyOn(cleanup, "log").mockImplementation(() => {});

    await cleanup.run();

    expect(logSpy).toHaveBeenCalledWith(
      `Skipped ${formatted} worktree branches that have uncommitted changes:`,
    );
  });
});
