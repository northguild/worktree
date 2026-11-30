import path from "node:path";
import { z } from "zod";
import { InvalidValueError } from "./prompt.js";
import { isValidBranchName } from "./validators.js";

/**
 * The input of a Claude Code worktree hook is untrusted (plan #279 D4):
 * settings, plugins and `remote-control` all feed the pipe, and the remove
 * event deletes. Everything here refuses with an `InvalidValueError`, which
 * `BaseCommand.catch` turns into one stderr line and exit 2, before anything
 * has run.
 */

/** This plan's number: the documented inputs are a few short fields. */
export const CLAUDE_HOOK_INPUT_MAX_BYTES = 65536;

export type HookStdin = AsyncIterable<Buffer | string> & { isTTY?: boolean };

export type HookInput =
  | { event: "WorktreeCreate"; name: string; sessionId: string | undefined }
  | {
      event: "WorktreeRemove";
      worktreePath: string;
      sessionId: string | undefined;
    };

const eventSchema = z.object({ hook_event_name: z.string() });

const createSchema = z.object({
  name: z.string({ error: "WorktreeCreate input needs a string `name`" }),
  session_id: z.string().optional(),
});

const removeSchema = z.object({
  worktree_path: z
    .string({ error: "WorktreeRemove input needs a string `worktree_path`" })
    .refine((value) => path.isAbsolute(value), {
      error: "`worktree_path` must be an absolute path",
    }),
  session_id: z.string().optional(),
});

/** Reads stdin to the cap, as `readBriefStdin` does for `--agent-stdin`. */
export async function readHookStdin(stdin: HookStdin): Promise<string> {
  // Reading a terminal would wait for a person who was never told to type.
  if (stdin.isTTY) {
    throw new InvalidValueError(
      "The hook input must be piped in, but stdin is a terminal.",
    );
  }

  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stdin) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    bytes += buffer.length;
    // Stops at the cap rather than buffering what will be refused anyway.
    if (bytes > CLAUDE_HOOK_INPUT_MAX_BYTES) {
      throw new InvalidValueError(
        `The hook input is over ${CLAUDE_HOOK_INPUT_MAX_BYTES} bytes.`,
      );
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function firstIssue(error: z.ZodError) {
  return error.issues[0]?.message ?? "the hook input is not valid";
}

/** One JSON object, dispatched on `hook_event_name` (D1); unknown fields are ignored. */
export function parseHookInput(text: string): HookInput {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new InvalidValueError("The hook input is not valid JSON.");
  }

  const base = eventSchema.safeParse(json);
  if (!base.success) {
    throw new InvalidValueError(
      "The hook input must be a JSON object with a string `hook_event_name`.",
    );
  }

  switch (base.data.hook_event_name) {
    case "WorktreeCreate": {
      const input = createSchema.safeParse(json);
      if (!input.success) {
        throw new InvalidValueError(firstIssue(input.error));
      }
      return {
        event: "WorktreeCreate",
        name: input.data.name,
        sessionId: input.data.session_id,
      };
    }
    case "WorktreeRemove": {
      const input = removeSchema.safeParse(json);
      if (!input.success) {
        throw new InvalidValueError(firstIssue(input.error));
      }
      return {
        event: "WorktreeRemove",
        worktreePath: input.data.worktree_path,
        sessionId: input.data.session_id,
      };
    }
    default:
      throw new InvalidValueError(
        `Unsupported hook event "${base.data.hook_event_name}"; expected WorktreeCreate or WorktreeRemove.`,
      );
  }
}

function hasControlCharacter(value: string) {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Checks a worktree name and returns the directory it will live in, which is
 * inside `worktreesRoot` (`<root>.worktrees`) or the name is refused (D4). The
 * branch rules come first; the rest closes what they allow and a path would
 * not: a leading dash (read as an option), a control character, and a `.` or
 * `..` segment that resolves out of, or sideways inside, the root.
 */
export function resolveWorktreeName(
  name: string,
  worktreesRoot: string,
): string {
  const refuse = (reason: string) =>
    new InvalidValueError(`Invalid worktree name: ${reason}.`);

  const valid = isValidBranchName(name);
  if (valid !== true) {
    throw refuse(valid.replace(/^Branch name /, "").toLowerCase());
  }
  if (name.startsWith("-")) {
    throw refuse("it starts with a dash");
  }
  if (hasControlCharacter(name)) {
    throw refuse("it contains a control character");
  }
  if (name.split("/").some((part) => part === "." || part === "..")) {
    throw refuse("it has a `.` or `..` segment");
  }

  const target = path.resolve(worktreesRoot, name);
  if (!target.startsWith(`${path.resolve(worktreesRoot)}${path.sep}`)) {
    throw refuse("it does not resolve inside the worktrees directory");
  }
  return target;
}
