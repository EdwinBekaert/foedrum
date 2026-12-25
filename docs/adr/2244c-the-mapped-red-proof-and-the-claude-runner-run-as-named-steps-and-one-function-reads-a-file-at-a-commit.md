# 2244c. The mapped red proof and the claude runner's run are named steps, and one function reads a file at a commit

Date: 2026-12-25 · Status: Accepted

## Context

`proveMapped` in `src/checks/mapped-proof.ts` was one body that took 13 positional parameters, and the claude runner's run in `src/brewers/claude-runner.ts` was one body whose parts shared loose variables of a closure.
The red proof decides whether tests prove a change and the runner runs every session: a mistake in either can let a check pass bad work or stop every batch.
Nothing said what each part of either one read or wrote.
Two functions also read one file at a commit with `git cat-file blob`: `readBlob`, under a time limit of 10 seconds, and `readFileAt`, under git's default.

## Decision

- `proveMapped` takes one `Proof`, which names what is proven, what it runs, and where and until when.
  It calls its steps in order, each a function of its own: `clearReports`, `runTestCheck`, `runKinds`, `readModuleReports`, `placeReports`, `readAtStart`, `roundTests`, `roundKills`, `judgedRound` and `verdictOf`.
- A step is given what earlier steps found as arguments, and a step that ends the proof returns its `AttemptEnd`.
  The proof's `failed`, `stuck` and `cancelled` ends share one list of readings, which the kinds' runs add to.
- The steps of one attempt's run of the claude runner are functions that share one `AttemptRun`, which the supervisor's stall clock reads too.
  `attemptRun` holds their order: the plan, the setup, claude, the settling, the checks before the end with their one send-back, the lockfile refresh and the copy of the out doc.
- `readFileAt` in `src/checks/step-commits.ts` is the one read of a file at a commit, and its caller gives the time limit.
  The reads of a mutant's file give it `READ_MS`, 10 seconds: in the mutant step, in a survivor claim and in the red proof's kills.
  The red proof's reads of the files it judges give none, so git's default of 60 seconds ends them.
- The read is in `step-commits.ts` because `mutant-run.ts` imports that file, and a read in `mutant-run.ts` would make an import cycle ([ADR 1861](1861-npm-run-check-refuses-a-ring-of-imports-that-load-code-in-src.md)).

## Consequences

- The proof makes the same checks in the same order, with the same verdicts and the same wording, so an existing Brewery has nothing to change by hand.
- The mutant step's reason for a file git could not read says `git exited with null` when git ended with no exit code and wrote nothing on stderr.
- Older records that place a rule in `proveMapped` are not edited: what [1798f](1798f-a-findings-routed-gauger-round-on-code-may-correct-a-line-the-first-round-added.md) and [1968](1968-a-findings-round-on-code-that-updates-older-tests-may-edit-a-kind-s-test-and-a-helper.md) place there is in its steps.

## Alternatives considered

- **Keep the two bodies whole:** what each part reads and writes would stay unsaid.
- **Give every read of a file at a commit one time limit:** it would change when a read of one of the two kinds ends, in a change that keeps behaviour as it is.
