# 1798h. The count of an attempt's commits leaves out the merges of the base and what they brought

Date: 2026-12-13 · Status: Accepted · Amends [0074](0074-git-commit-grants-fixed-git-rules-and-done-needs-a-commit.md) (which commits the count of a brewer's `done` counts: no longer a merge of the base the engine recorded, nor the commits it brought)

## Context
The engine merges the base into a brewer's worktree before the attempt starts, so the attempt's branch can hold a merge, and the base's commits under it, after the start commit. The count after the stream was every commit after the start, so a Gauger round that committed nothing counted the merge and read as a round with a commit: its `done` with no commit (ADR 1798g) was settled as one with changes (#319).
ADR 1798c reads a merge as the base's only at a base tip the ledger recorded, which a brewer cannot write.

## Decision
- The plan of a brewer that produces commits names `baseTips`: each base tip the ledger recorded for the batch, whatever its merge came to, once and in the order recorded. Both runners hand them to `countCommits`.
- `countCommits` leaves out a merge when each of its parents after the first is, or is in, a recorded tip, and its combined diff (`git diff-tree --cc`) is empty, and, when it left one out, every commit a recorded tip holds. A merge with a resolution of its own, a merge of a branch the brewer made, and a merge of a branch built on a tip are counted whole.
- A tip that is no full commit sha makes the count `uncounted`, and no git runs; git failing on a read of a merge is `uncounted` with git's first line.

## Consequences
- A Gauger round that committed nothing after a recorded merge of the base counts none, as a round after no merge does; a Finer's `unchanged` after it succeeds.
- Cost: with tips recorded, one `git rev-list --merges` of the range, then for each merge one `rev-list --count` and, for a base one, one `diff-tree`; with none recorded, the two calls as before.
- The paths and the secret scan still read the whole range after the start.
- Code: `countCommits` in `src/workspace/attempt-commits-git.ts`, `commitsOf` in `src/brewers/claude-runner.ts` (the interactive runner counts through it), the plan's `commits` in `src/brewers/attempt-plans.ts`.
- By hand in an existing Brewery: nothing.
