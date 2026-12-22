# 2147. A resolution in a test file a merge left unmerged is not the attempt's loss

Date: 2026-12-22 · Status: Accepted · Amends [0501](0501-a-line-main-changed-through-a-base-merge-is-not-the-attempt-s-to-keep.md) (a kept merge's resolution in a file the merge left unmerged, which the guard now excuses)

## Context
When main and the batch changed the same hunk of a test file, the brewer that concludes the kept merge (the Blender, or the fix step in a recipe without one) combines the two in the merge commit, and the combined text can need a line the Gauger added rewritten.
ADR 0501 excused only the copies main took out, never the step's own, so the testsUnchanged guard refused that resolution.
The Blender has no findings route, so no hand-over sends the lines to the Gauger, and a retry runs the same merge with the same result: the batch ends Stuck.
On 2026-12-22 batch `foedrum-2089-2` did so: `blend` #4 and #5, on a merge of main at `b2b17984b` conflicting in `test/unit/intake-later-rounds.test.ts`, each failed "the attempt changed or removed 3 lines of the tests of step gauge".

## Decision
- In a test file a kept merge of the base left unmerged, what that merge's resolution changed is not the attempt's loss, the Gauger's own lines included, for the attempt that concludes the merge and for every later attempt of the batch.
- The guard reads which files were left unmerged from the ledger's kept merge records of the batch: a merge on the line has the files of every record whose base is its second parent.
- Per such merge and file, a line's excused copies are those the merge's first parent held, counted no higher than the step left them, less those the merge commit holds. They are not capped at the older copies, as main's are.
- So a resolution that drops a copy added since the step excuses none of the step's, and a line the attempt dropped before the merge is not in the first parent and stays the attempt's.
- Main's takings in such a file are among the excused copies and are not counted a second time; a line main wrote again there still cancels an earlier merge's takeout.
- A file no record names is read as before (ADR 0501): a Gauger line its merge commit drops that main did not take out fails the attempt, as does a line the attempt drops in a commit of its own.
- The rule for older test files (ADR 0358, ADR 0485) is unchanged.

## Consequences
- A conflict round that has to rewrite a line of the Gauger's passes the guard, and the rounds after it do too.
- No red proof reads that rewrite: a resolution can weaken or drop any test in a file that conflicted. The recipe's checks and Tasters read the merged tree.
- A record names at most 50 files and counts the rest, so a test file past them is excused nothing.
- Old ledger records are read as they are: each kept merge already names its files. A batch stopped by this failure is retried once serve runs this change.
- Code: `readBaseMerges` in `src/checks/tests-guard.ts`; `takenByBase` and `changedTestLines` in `src/checks/tests-unchanged.ts`.

## Alternatives considered
- A findings route for the Blender, so the guard's hand-over sends the lines to the Gauger: each such conflict would cost a Gauger round for a combination the merge already states.
- Excusing only the hunks that held conflict markers: the ledger records files, not hunks.
