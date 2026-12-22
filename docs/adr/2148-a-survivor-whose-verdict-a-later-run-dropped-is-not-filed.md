# 2148. A survivor whose line a later run found gone is not filed

Date: 2026-12-22 · Status: Accepted · Amends [2132](2132-mutant-survivors-are-filed-at-the-merge-into-one-open-mutants-issue.md) (a survivor a later run dropped, its line gone, is not filed either) and [0441](0441-after-a-taster-s-round-the-mutant-step-tests-only-the-lines-the-round-changed.md) (the dropped verdict of a line that is gone is recorded on the attempt, not only named in its summary)

## Context
A later run of the mutant step drops the verdict of a mutant whose line a round deleted, rewrote or moved, or whose file it deleted or moved.
A dropped mutant is neither killed nor timed out, so its survivor still counted as alive, and where its code was gone the mutants issue asked for a test of code that was not on main.
Only the summary text of a run that deleted code and added none named what it dropped, and nothing read it.

## Decision
- The `step.finished` of a Brett attempt records the mutants of the round before whose verdict it dropped and whose line is gone, in `droppedMutants`: each its file and line as that round had them, and its original and replacement when the record holds them, a hundred at most.
- A line the round only moved, within its file or to another, is not gone, since its code is still there to test: a line counts as moved when its text, indentation aside, is among the lines the round added. Its verdict is dropped all the same, it is not recorded, and its survivor is still filed.
- A survivor whose drop a later attempt of the step recorded is left out of the note on the pull request and of the mutants issue, as one a later attempt killed is (`goneSince` in `src/engine/mutant-rounds.ts`).
- The survivors of a survivor round the batch went on past are left out the same way.
- Two survivors are one mutant when their file and edit match, as before, so a drop is matched on those, not on the line.

## Consequences
- Only a run that keeps the verdicts of the round before drops one: a run that tests the whole change keeps none, so a survivor it does not judge again is still filed.
- An attempt recorded before this has no `droppedMutants`, so a survivor it dropped is still filed.
- A rewritten or deleted line whose text the round also added elsewhere counts as moved, so its survivor is still filed.
- An older Foedrum cannot read a `step.finished` that holds `droppedMutants`.
- By hand in an existing Brewery: nothing.
- Code: `keptOf` in `src/checks/mutant-run.ts`, `goneSince` and `survivorsOfRefusedRounds` in `src/engine/mutant-rounds.ts`, `cappedOf` in `src/engine/mutants-cap.ts`, and `MutantPlace` in `src/schemas/events.ts`.
- Design: [tasting](../design/recipes/tasting.md) and [events](../design/engine/events.md).
