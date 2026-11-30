# Notes — claude-code-worktree-hooks (#279)

Non-blocking observations from the gates. Branch-local; `/feature-close` deletes this file.

## Phase 1 — Hook input and `WorktreeCreate`

- Spinner-on-stderr is true by construction (`progress.ts`) but untested: `gitCreateWorktree` is mocked in `claude-hook.test.ts`.
- The checkout-elsewhere and dangling-record refusals are asserted only as exit 2, not by message.
- The description's exit-2 line omits the dangling worktree record that D3 refuses (Phase 4 rewrites the help).
- `hasControlCharacter` lets C1 controls (U+0080–U+009F) through; git accepts them, Claude may mangle the printed path.
- Untested orderings: `--source` resolved after the fetch; D4's "one stderr line"; D2's "no opener or agent".
- The postCreate refusal replaces the original `MissingValueError` without keeping it as `cause` (deliberate: its advice was wrong here).
- On main, not this feature: the name containment check is textual (a symlinked dir under `<root>.worktrees/` could escape it; `branch` shares it); `isValidBranchName` accepts some names git refuses (`a/.b`), exiting 1 instead of 2; a failing `gitListIgnoredEnvFiles` after the tree exists exits 1 without naming the tree (`env.ts:168-175`).

## Phase 3 — `.worktreeinclude` in the copy

- No test pins dedup (a path both env shapes/`copy` and `.worktreeinclude` select is copied once), though `envFilesCopied` is JSON contract.
- The heading switch from "env files" to "files" when `.worktreeinclude` exists is untested.
- The tracked-match test uses a file that is also not ignored; a tracked-and-ignored (`git add -f`) file would isolate "tracked is never copied".
- No test pins the `**/` behaviour (`vendor/` ignored, `**/config.json` → `vendor/x/config.json` copied).
- `env.ts`'s doc comment on the selection now sits on the merge function; `gitListIgnored` has four positional params and no comment.
- With a `.worktreeinclude`, every ignored untracked file is stat'd before the intersection; intersect first for large `target/`/`.next/`.
- Spinner and failure text still say "env files"; `env-files.mdx` "The same applies to a file named under `copy`" omits `.worktreeinclude`.
- `fs.existsSync(.worktreeinclude)` is evaluated twice (`env.ts:100`, `:234`).
- The `**/` bullet's "or is named after the `**/`" compresses Claude's "first name after `**/` is in the directory's path".

## Phase 2 — `WorktreeRemove`

- The hook gates the delete on `risks.length > 0`, not on `losesNothingOnRemove` directly; they agree today, but a drift in `describeRisks` would delete a refused tree.
- The hook's "untracked files" row is the same input as the uncommitted row; the real pin is `git.test.ts` counting `?? c.ts` (on main). `git worktree remove` without `--force` is a second guard.
- "ahead of its base" is counted against `@{u}` where an upstream exists; "upstream or base" would be accurate.
- Untested: a detached HEAD target (the `-f` hint names the path); a `prunable` entry whose directory is still on disk (pruned and `branch -D`'d, directory left).
- If `branch -D` fails after `git worktree remove` succeeded, the message still says git refused to remove the worktree.
- `removeCalls`' `args?.[0] === "prune"` can never match (dead, harmless).
- The re-scan's realpath step is untested (test paths are already real); sessions with no `sessionId` count as "other" and refuse (fails safe); a failed session listing reads as no sessions, as in the gather.
- On main: a gone directory under a symlinked prefix is compared as written, so the hook exits 1 instead of 0 (fails safe).

## Phase 4 — Setup docs, and the command un-hidden

- `claude-hook.mdx` Removal row, "With the hooks" cell, reads as if the hook always keeps both; it deletes them when nothing would be lost (line 70 says so). Suggested: "the worktree and its branch, only when nothing would be lost; otherwise both are kept (the refusals above) and nothing is discarded".
- Dox `retrieval.mrr` 0.716 → 0.682 from corpus growth (lookup-linear-issue 1→2, reworded-cleanup-merged-prs 1→2, fault-long-how-to 4→3); the new page's own wording was fixed so `refusal.quiet` stays 1.
- Claude Code column: "swept … once older than `cleanupPeriodDays`" is imprecise; clean subagent worktrees go at once, the sweep leaves ones holding work.
- "A directory that is already gone exits 0" holds only while git still lists the record; once pruned, the hook exits 1.
- The page's exit-code table and the `--help` text omit the dangling-record exit 2; nothing tests the `--help` content.
- `cleanup` would judge a fresh subagent worktree (no commits, no remote) stale at once unless its session is detected live; whether Claude locks hook-made worktrees is §9 Q3.
- Files beyond the plan's line, needed for the count: `og-cards.test.ts`, `og-art.test.ts`, `chat-handler.test.ts`, `docs/README.md`. `SKILL.md:624` heading still says "use these worktrees" (vocabulary only).
- The plan's §7 claim that `stack.md` miscounted command pages was wrong: 9 at HEAD was right, 10 now.
