# 0495. A step's commits before a rewind end where the rewind put the batch

Date: 2026-11-30 · Status: Accepted · Amends [0478](0478-a-step-s-commits-end-at-the-tip-its-attempt-recorded-when-it-finished.md) (where `stepCommits` ends after a rewind) · Amended by [1798a](1798a-each-round-of-the-gauger-is-read-from-its-own-start-to-its-own-tip.md) and [1930](1930-a-rewind-keeps-the-commits-of-a-gauge-round-that-recorded-no-tip.md)

## Context
ADR 0478 ends a step's commits at the `tip` its latest successful attempt recorded; the testsUnchanged guard reads the tests the Gauger committed in that range, and keeps every line of them in a later attempt.
A person's rewind puts the batch at commits they name (ADR 0357), which may be before that tip: the commits after it are dropped, and the step is not run again when the rewind goes to a later step.
The range still ended at the dropped tip, so the guard compared the rewound tree's tests with tests the batch no longer has, and failed every attempt for changing them.
On 2026-11-30 Brewery #57 (#1214) was rewound to `implement` at `11afb7bc`, the commit before Gauger #7 and #8; the Cellarman changed no test from `11afb7bc`, and its two attempts ended "the attempt changed or removed 43 lines of the tests of step gauge", compared with Gauger #8's tip `fdd35084`.

## Decision
- When a step's latest successful attempt is not in the batch's current run, which the latest rewind began, `stepCommits` ends at the commit that rewind named for the repository of the step's worktree.
- A success after the rewind, in the current run, ends the range at its own tip, as before.
- With no commit named for that repository, the range ends at the tip, as before.

## Consequences
- The guard keeps the tests as the person's rewind left them; a rewind to a later step at a commit after the step's tip also keeps that commit's test lines, which the rewound tree holds.
- The red proof is not run again after a rewind to a later step, so it reads no range ending at a rewind.
- Code: `stepCommits` in `src/checks/step-commits.ts`.
- By hand in an existing Brewery: nothing; a Stuck batch rewound past a step's tip gets a retry once serve runs this change.
