---
"@northguild/worktree": patch
---
`worktree cleanup` now removes a squash-merged worktree even when the default branch changed lines near the branch's changes before the merge. It checks whether merging the branch would change anything, instead of matching patches. A worktree it still holds back for unpushed commits it cannot find in the base is now named in the output rather than skipped silently.
