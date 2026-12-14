# 1798h. The count of an attempt's commits leaves out the merges of the base and what they brought

Date: 2026-12-13 · Status: Accepted · Amends [0074](0074-git-commit-grants-fixed-git-rules-and-done-needs-a-commit.md) (which commits the count of a brewer's `done` counts: no longer a merge of the base the engine recorded, nor the commits it brought)

## Context
The engine merges the base into a brewer's worktree before the attempt starts, so the attempt's branch can hold a merge, and the base's commits under it, after the start commit. The count after the stream was every commit after the start, so a Gauger round that committed nothing counted the merge and read as a round with a commit: its `done` with no commit (ADR 1798g) was settled as one with changes (#319).
ADR 1798c reads a merge as the base's only at a base tip the ledger recorded, which a brewer cannot write; a brewer can merge the same tip itself, so the count tells the engine's merge by the commit the ledger recorded for it.

## Decision
- The plan of a brewer that produces commits names `baseMerges`: each merge of the base the ledger recorded for the batch that made a commit, as its base tip and its commit, in the order recorded. A kept merge and one with conflicts made no commit and are not named. Both runners hand them to `countCommits`.
- `countCommits` leaves out a recorded merge that lies on the branch after the start, and every commit its tip holds. A merge is the engine's by its recorded commit alone: a brewer's own merge of the same tip, with or without a resolution, is counted whole, and so is a merge of a branch the brewer made.
- A tip or a commit that is no full commit sha makes the count `uncounted`, and no git runs; git failing on a read is `uncounted` with git's first line.

## Consequences
- A Gauger round that committed nothing after a recorded merge of the base counts none, as a round after no merge does; a Finer's `unchanged` after it succeeds.
- Cost: with merges recorded, one `git rev-list --merges` of the range, then the count with the tips hidden, its revisions passed on stdin so a base that grew by hundreds of commits fits the command line; with none recorded, the two calls as before.
- The paths and the secret scan still read the whole range after the start.
- Code: `countCommits` in `src/workspace/attempt-commits-git.ts`, `commitsOf` in `src/brewers/claude-runner.ts` (the interactive runner counts through it), the plan's `commits` in `src/brewers/attempt-plans.ts`.
- By hand in an existing Brewery: nothing.
