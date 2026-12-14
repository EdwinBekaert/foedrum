# 1192c. A past attempt's inputs are rebuilt from the state branch and its comment mark

Date: 2026-12-10 · Status: Accepted · Amended by [1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md), [1784](1784-a-rebuilt-out-doc-input-refuses-the-state-branch-s-left-out-line.md), [1797a](1797a-rebuild-makes-the-inputs-a-past-attempt-read-from-the-state-cut-at-its-start.md) and [1797c](1797c-a-proof-runs-with-the-inputs-it-can-make-and-the-list-names-those-that-changed.md)

## Context
Issue #278 asks for a later attempt that reads what an earlier one read, to compare the two against the digests of [ADR 1192a](1192a-a-brewer-attempt-records-digests-of-the-brewer-file-inputs-and-rules-it-read.md).
A fresh attempt's step input reads the latest attempt of the step that succeeded, from its worktree while that exists, and an order's comments are all those its approval allows; after a rewind or a retry neither is what an earlier attempt read.

## Decision
- **`rebuildInputs(ref)`** of `createAttemptPlans` makes the inputs of a finished attempt again, from the brewer of its step in the recipe it was scheduled under. It has no caller until the sub-order that compares the digests lands. It rejects for an attempt that is unknown, not finished, without a brewer, without a worktree of its own, or resumed: a resumed attempt reads no inputs, its session holds what an earlier attempt read.
- **A step input** is the state branch's copy of the out doc of the attempt the original read: the latest attempt of the step that had succeeded when the original started (`finishedAt` no later than its `startedAt`). The copy is read at `batches/<batch>/<step>-<attempt>.md` in the state worktree, never from a worktree and never from a later attempt, without its handover. A missing copy fails the input; no other copy is read. An input of a step the recipe lacks is left out, as [ADR 0305](0305-a-step-input-of-a-step-the-recipe-lacks-is-left-out.md) has it for a fresh attempt.
- **The path** is built by `outDocPath`, so a batch id that is no safe path segment and an attempt number that is no positive integer are refused before any file is read.
- **The order's comments** are those up to the highest id per issue that the original's `commentsHeard` records, that one included; an attempt with no mark heard none, and a comment of an issue the mark does not name is left out.
- **The other inputs** (a file, a lens, the order's body) are read as a fresh attempt reads them, a file in the worktree the original made.
- **An input a rebuild cannot make as it was** fails it, naming the input: those from `plan`, `release`, `checks`, `earlier-sections`, `test-line`, `test-changed`, `learnings` and `older-tests`, which a fresh attempt reads from the state of its moment, and the repositories and a plan entry, which the rebuild is not given.
- **An input the engine adds to a brewer's list** fails it too, naming the brewer: a fresh attempt of a Taster, a Brett, a Finer or a polish gets the change, the plan a lens reviews and the findings of an earlier round, and one whose brewer reads the Brewery's rules gets those, none of which a rebuild makes. The inputs a retry, a route or an answer adds to one attempt are not made either; no check refuses them yet.
- **The order's input** names the Brewery issue the order was claimed on, as a fresh attempt's does.

## Consequences
- A copy on the state branch has lines that look like secrets left out and is cut past 256 KiB, so a rebuilt out doc may differ from the text the original read; a later comparison reads that as a difference.
- The approval of the order's comments is read as it stands now, not as it stood then; the mark bounds what is heard.
- The default Taster and Cellarman ask for inputs of those kinds, so they cannot be rebuilt until a later sub-order passes that state in.

### Migration
- None: nothing is stored.

## Alternatives considered
- **Record the attempt each step input read on its source:** a new stored field that changes every test comparing a source; the attempts' finish times already say it.
- **Fall back to the latest copy when one is missing:** it reads what the original did not, and the comparison would report a match it cannot claim.
- **Leave out an input the rebuild cannot make:** the rebuilt list would lack it with no sign, and a comparison could not tell "not rebuilt" from "not read".
