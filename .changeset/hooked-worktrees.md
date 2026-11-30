---
"@northguild/worktree": minor
---

Add `worktree claude-hook`, so Claude Code's `--worktree`, subagent isolation and background sessions can create and remove worktrees through this tool (the `WorktreeCreate` and `WorktreeRemove` hooks), and copy the gitignored files a root `.worktreeinclude` names.
