import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  CLAUDE_HOOK_INPUT_MAX_BYTES,
  parseHookInput,
  readHookStdin,
  resolveWorktreeName,
} from "./claude-hook-input.js";

// Expected values come from the plan's D4 (what is accepted and refused) and
// §4.1 (exit 2 for bad input), not from the implementation.
function piped(text: string | string[]) {
  return Object.assign(Readable.from(Array.isArray(text) ? text : [text]), {
    isTTY: undefined,
  });
}

describe("readHookStdin", () => {
  it("returns what was piped, whole", async () => {
    expect(await readHookStdin(piped('{"a":1}'))).toBe('{"a":1}');
  });

  it("refuses a terminal rather than waiting for a person", async () => {
    const stdin = Object.assign(Readable.from([]), { isTTY: true });
    await expect(readHookStdin(stdin)).rejects.toThrow(/terminal/);
  });

  it("refuses input over the 64 KiB cap", async () => {
    expect(CLAUDE_HOOK_INPUT_MAX_BYTES).toBe(65536);
    const over = "x".repeat(CLAUDE_HOOK_INPUT_MAX_BYTES + 1);
    await expect(readHookStdin(piped(over))).rejects.toThrow(/65536/);
  });

  it("stops at the cap across chunks", async () => {
    const half = "x".repeat(CLAUDE_HOOK_INPUT_MAX_BYTES / 2 + 1);
    await expect(readHookStdin(piped([half, half]))).rejects.toThrow(/65536/);
  });

  it("accepts input of exactly the cap", async () => {
    const exact = "x".repeat(CLAUDE_HOOK_INPUT_MAX_BYTES);
    expect(await readHookStdin(piped(exact))).toHaveLength(
      CLAUDE_HOOK_INPUT_MAX_BYTES,
    );
  });
});

describe("parseHookInput", () => {
  it("reads a WorktreeCreate input and ignores unknown fields", () => {
    expect(
      parseHookInput(
        JSON.stringify({
          hook_event_name: "WorktreeCreate",
          name: "feature-auth",
          session_id: "s1",
          cwd: "/elsewhere",
          extra: { a: 1 },
        }),
      ),
    ).toEqual({
      event: "WorktreeCreate",
      name: "feature-auth",
      sessionId: "s1",
    });
  });

  it("reads a WorktreeRemove input with an absolute worktree_path", () => {
    expect(
      parseHookInput(
        JSON.stringify({
          hook_event_name: "WorktreeRemove",
          worktree_path: "/repo.worktrees/x",
        }),
      ),
    ).toEqual({
      event: "WorktreeRemove",
      worktreePath: "/repo.worktrees/x",
      sessionId: undefined,
    });
  });

  it.each([
    ["invalid JSON", "{nope"],
    ["empty input", ""],
    ["a non-object (array)", "[]"],
    ["a non-object (string)", '"WorktreeCreate"'],
    ["null", "null"],
    ["no event", '{"name":"x"}'],
    ["a non-string event", '{"hook_event_name":1,"name":"x"}'],
    ["an unknown event", '{"hook_event_name":"SessionStart","name":"x"}'],
    ["a create with no name", '{"hook_event_name":"WorktreeCreate"}'],
    [
      "a create with a non-string name",
      '{"hook_event_name":"WorktreeCreate","name":5}',
    ],
    [
      "a non-string session_id",
      '{"hook_event_name":"WorktreeCreate","name":"x","session_id":3}',
    ],
    ["a remove with no worktree_path", '{"hook_event_name":"WorktreeRemove"}'],
    [
      "a remove with a relative worktree_path",
      '{"hook_event_name":"WorktreeRemove","worktree_path":"x/y"}',
    ],
  ])("refuses %s", (_label, text) => {
    expect(() => parseHookInput(text)).toThrow();
  });

  it("marks a refusal as a usage error, exit 2", () => {
    try {
      parseHookInput("{nope");
      expect.unreachable();
    } catch (error) {
      expect((error as { oclif?: { exit?: number } }).oclif?.exit).toBe(2);
    }
  });
});

describe("resolveWorktreeName", () => {
  const root = "/work/repo.worktrees";

  it("puts a plain name directly under the worktrees directory", () => {
    expect(resolveWorktreeName("feature-auth", root)).toBe(
      "/work/repo.worktrees/feature-auth",
    );
  });

  it("allows a slash-separated branch name", () => {
    expect(resolveWorktreeName("feat/x", root)).toBe(
      "/work/repo.worktrees/feat/x",
    );
  });

  it.each([
    ["empty", ""],
    ["a parent segment", "../x"],
    ["an inner parent segment", "a/../../x"],
    ["a current-directory segment", "a/./b"],
    ["an absolute path", "/x"],
    ["a leading dash", "-D"],
    ["a double dot", "a..b"],
    ["a newline", "a\nb"],
    ["a NUL", "a\0b"],
    ["a DEL", "a\u007fb"],
    ["a tab", "a\tb"],
    ["a space", "a b"],
  ])("refuses %s", (_label, name) => {
    expect(() => resolveWorktreeName(name, root)).toThrow();
  });
});
