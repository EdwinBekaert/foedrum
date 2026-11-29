# 0474. A Gauger round the Cellarman sent back that only updates older tests is proven by passing

Date: 2026-11-29 · Status: Accepted · Amends [0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md) (check 4, a test fails, does not apply to such a round) and [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (the Gauger's round for an older test passes the red proof)

## Context
An older test that the order's change breaks is the Gauger's to update ([ADR 0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md)).
When the Cellarman finds one after the first round, it ends blocked with findings, and the recipe's `onBlocked` route sends the batch back to the Gauger, whose round starts at its own latest success, without the code.
The red proof then proves that round only when a test fails in a test file the round's step changed (check 4, [ADR 0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md)).
A round that only updates older tests has nothing new to make fail: the behaviour it guards is the order's, which the first round's red tests already pin, and they still fail on the tree without the code.
So the round could never pass the red proof and the batch was Stuck (#1204: green found 12 older tests whose fake git did not answer `merge-base`, the Gauger fixed the fakes, and the red proof refused it since nothing was missing).

## Decision
- **A round proven by passing.** A round of the proven step (`Recipe.proven`) is proven when checks 1, 2, 3 and 5 of `judgeMapped` hold and no test fails, if all of these are true of it:
  - its findings route came from the Cellarman's step (below), on `why: "findings"`; a retry or an answer in the round counts as the round, as `roundRouteOf` reads it ([ADR 0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md), [ADR 0118](0118-retrymode-resume-loads-and-an-answer-resumes-the-session-that-asked.md));
  - it changed at least one file, and every file it changed lies in a test area of the effective map (or in an inline module) and is held by the batch's base: its own change is read from where its worktree started to its success, the base's files with `ls-tree` in the clone;
  - it added no test, read from the run's reports by the place each gives its tests (as check 5 reads a skip): every test of the run has a place, and none lies in a line the round added, unless a line the round removed from that file holds the test's name as a string literal (in `'`, `"` or backticks), which makes it an older test whose declaration the round edited; a name no removed line quotes whole counts as a new test. A report that places a test nowhere cannot tell, so the round is proven red.
- **The first round's red tests are the proof.** The verdict names them as what shows the behaviour missing: the `tests` of the first Gauger success in the batch's current run (not before a rewind or a recipe choice, [ADR 0357](0357-after-a-round-back-a-group-runs-again-only-its-every-round-children-and-those-with-findings.md)), as `shownBy`, which the check step's success carries as `output: { shownBy }`.
  They showed the behaviour missing in the first round's red proof; this round's run is not asked to show it again, since a test that still fails already proves the round as before, and the Cellarman's green run is where they pass.
- **Check 5 still holds.** A skip the report places in a line the step added refuses the round; a skip the base had does not.
- **The first round's red tests stay as written.** A round that removed a line the first round added to the same file (its own change from where its worktree started to the branch it committed on; lines compared trimmed, those with no letter or digit such as `});` left out) is proven red, since it may have weakened a red test; and after a rewind the round is only sent back when the current run has an earlier success, so a round that is its own first round is proven red.
- **Any other round is proven red as before:** the first round, a round that adds a test, one that changed a file the base does not hold or any code, one that changed nothing, one a mutant step's or a Taster's findings route sent back, and one the red proof itself sent back by its failure.
  A round that still has a failing test is proven by it as before.
- **The Cellarman's step** is a step whose brewer in the recipe the round was scheduled under (as [ADR 0310](0310-the-driver-wiring-finds-an-attempt-s-brewer-in-the-recipe-it-was-scheduled-under.md) finds a brewer) has the `testsUnchanged` guard, the one that keeps the red proof's tests (`cellarman` of the check runner's options, wired in `src/cli/driver-wiring.ts`); the default Cellarman and Finer carry it. A runner given no such answer proves every round as before.
- The Cellarman still starts from the red proof's tip ([ADR 0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md)); the start rule, the guard and the recipes do not change.

## Consequences
- A batch whose Cellarman sent older tests back is no longer Stuck on the red proof after the Gauger fixed them.
- A Gauger could update an older test to pass without its change being needed; the first round's red tests are the only proof the round leans on, so the test-design lens reads that round's diff as it reads any.
- A round that adds a test, even beside an older test's update, is proven red: the Gauger names the new test and it must fail.
- No event, schema or recipe field changes. `CheckRunnerOptions` has one more optional field, `cellarman`.

## Alternatives considered
- **Run the first round's red tests again on the round's tree.** The round starts at the first round's success, so its run already holds them; a second run would show the same.
- **Let the Cellarman change the older tests itself.** It is what the guard of [ADR 0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) refuses: the change would come after the code.
- **Tell the Cellarman's route by its step id.** deep-brew and nip both name it `implement`, but a Brewery's recipe may not; the guard on the brewer tells the step whatever its id.
