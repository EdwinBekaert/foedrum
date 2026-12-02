# 0501. A line main changed through a base merge is not the attempt's to keep

Date: 2026-12-02 · Status: Accepted · Amends [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (what a merge brings in, for the lines the Gauger added) and [0458](0458-the-tests-guard-counts-a-line-the-proven-step-moved-once.md) (the copies the tip should hold: less those main took out)

## Context
The testsUnchanged guard keeps every test line the Gauger committed in each later Cellarman or Finer attempt (ADR 0274, ADR 0358).
It counts a line as the copies the file held where the Gauger started, plus those the Gauger added, less those it removed (ADR 0458), against the file at the attempt's tip.
Nothing between the Gauger's tip and the attempt's tip is left out.
When green merged the base into the task tree before the attempt, or a fix round started with a merge of the base (ADR 0226, ADR 0244, ADR 0461), and main had changed one of the Gauger's test files, the Gauger's copy of a line main rewrote was gone from the tip though the attempt never touched the file, and the guard failed the attempt.
On 2026-11-30 Brewery #65 (#1177) started implement #12 and #13 at `842bb3ed`, a merge of main that brought in #1292, which rewrote part of `test/unit/brewer-runner.test.ts`; both attempts failed "the attempt changed or removed a line of the tests of step gauge", and every later attempt failed the same way until a rewind to green skipped the guarded steps.

## Decision
- The guard leaves out a Gauger line that main took out through a base merge: every merge on the first-parent line from the Gauger's tip to the attempt's tip, the merges before the attempt (green's) and those inside it (a fix round's start merge), every one, not only the latest.
- Per merge, in each guarded test file, a line's copies main took out are the copies the file held where main branched from the line (the merge base of the merge's two parents) less those it holds at the merge's second parent, when that is more than none, and no more than the merge itself took out of the copies the line held before it (the first parent's less the merge commit's, none when the merge lost none): a copy the Gauger and main both took out, such as an older copy the Gauger moved and main deleted, is gone once, so it is the Gauger's to keep and no part of main's. The merges' copies are summed per line, a copy main wrote in a later merge cancelling one it took out in an earlier one, and a line with copies left over is main's; the guard subtracts them from the copies the tip should hold (the count of ADR 0458).
- A merge is one of the base when its second parent holds none of the proven step's commits: the guard asks `git merge-base --is-ancestor` of the oldest commit on the first-parent line of the step's range (where it started to its tip). The base never holds the proven step's commits, while a branch the brewer made from any of them does, the first included, since each later commit holds the first. A merge of such a branch is not read, so a Gauger line the brewer drops on it is the attempt's loss. The guard reads git, never the ledger's merge records, which name one merge per check attempt and none of the commits that make it.
- The merge's own resolution never adds to what main took: the merge commit only bounds it, from above. A Gauger line a kept merge's resolution drops (ADR 0244) is not main's when main never touched it: the guard still names it, as it names a line the attempt drops itself, so a line main rewrote and a line main never touched are told apart by the count. A line main rewrote and the resolution dropped is counted as main's, since the merge lost what main took.
- The Gauger's tip is where the range of the Gauger's commits ends, which after a rewind is where the rewind put the batch (ADR 0495): the merges are read from there, never from a tip the rewind dropped.
- The rule for older test files (ADR 0358) is unchanged: the attempt's own stretches between merges, the merge's resolution not read. A conflict of a base merge in a test file the base holds is still resolved in the merge commit (ADR 0485).

## Consequences
- An attempt that starts after a merge of main that rewrote a Gauger line, and changes no test, passes.
- An attempt that itself drops a Gauger line after such a merge still fails: main's copies are counted once, so the attempt's own loss is the rest.
- A merge whose resolution drops a Gauger line main never touched fails.
- A brewer can still branch from before the Gauger's first commit, rewrite an older test line there and merge it: that merge counts as main's, as what any merge brings in to the older test files already does (ADR 0358), and the guard still holds the tip to the copies main's side left.
- When the step committed nothing, no merge holds a commit of it, so every merge counts as one of the base.
- Cost: one listing of the step's range, when a merge needs it; per merge on the line, one `git merge-base --is-ancestor`; and for a merge of the base one `git merge-base` and four reads of the guarded files (`ls-tree`, `cat-file`): where main branched, at main's tip, at the merge's first parent and at the merge commit, each bounded as the tip's are, the ancestry question under the same 10 s deadline.
- Code: `readBaseMerges` and `guardTests` in `src/checks/tests-guard.ts`; `takenByBase` and `changedTestLines` in `src/checks/tests-unchanged.ts`.
- By hand in an existing Brewery: nothing; an attempt stopped by this failure is retried once serve runs this change.
