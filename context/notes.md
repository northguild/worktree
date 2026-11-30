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
