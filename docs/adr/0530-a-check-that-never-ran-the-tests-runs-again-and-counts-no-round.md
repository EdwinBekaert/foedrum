# 0530. A check that never ran the tests runs again and counts no round

Date: 2026-12-03 · Status: Accepted · Amends [0432](0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md) (a failing check runs again without a round's judgment, when it never ran the tests) and [0219](0219-a-failing-check-on-an-open-pull-request-sends-its-batch-back-to-a-fix-step.md) (a failing check that never ran the tests sends no round back)

## Context
A failing check sent the batch back for a fix round, and only a round's `not-this-changes` ran it again (ADR 0432). A job that never ran the tests, one GitHub cancelled (a newer push, a person's cancel) or gave no runner, was read the same way: it spent a round or stopped the batch though the code was never tested. It happened five times (Brewery #57, #62, #78, #1313/#1314, #1318/#1320).

The maintainer decided on 2026-12-03: a check that never ran the tests is run again without counting a round, and only a check that ran the tests and failed counts.

## Decision
- **Two conclusions say a check never ran the tests:** `cancelled` and `startup_failure`, which the check record keeps by name (`CheckConclusion`) and `neverRan` reads (`src/engine/pr-checks.ts`). The other failed conclusions (`failure`, `timed_out`, `error`, `unknown`) ran the tests or say nothing of it, `stale` and `action_required` need a person or a new push, not a rerun, and `skipped` passes.
- **Failed checks that all never ran the tests run again with no round.** When every failed check of the head is one, and each has an Actions run to run again, the supervisor issues `rerun_checks` (`neverRanDue`, `src/engine/pull-request-fix.ts`), `decide` records `pull_request.checks_rerun` with `never`, the names of those checks, and the batch stays On tap. No round is counted, however many are used.
- **The same check never running twice in a row on the same head stops the batch** with `cause: { kind: 'no_runner' }` (`neverRanAgain`), before any round. A different check that never ran on the second try runs again, and the head's record keeps the names of the latest rerun only.
- **A check that ran the tests and failed counts as before.** A failed check among them, even beside a cancelled job, goes back for a round; so does a failed check with no Actions run to run again, and a test job that fails on the rerun of one that never ran. A head's failed checks judged `not-this-changes` still run again once, and only those reruns stop with `cause: { kind: 'rerun' }` (`judgedRerunOf`): a rerun for checks that never ran the tests after a judged one keeps its mark (`judged` in the batch's rerun record), so judged checks never run again twice.
- **Each rerun of a head has its own effect.** A head can now run again more than once, so the first rerun's effect is `rerun.<head>` and the later ones `rerun.<head>.<n>` (`reruns` in the batch's rerun record), or the ledger would hold the later ones as done and never ask the code host.

## Consequences
- A cancelled job costs one rerun and no round; a runner that never comes costs two runs and a stop that says so, not a stop on rounds used.
- Whether `rerun-failed-jobs` runs a cancelled run's jobs is the code host's: the rerun's reach is not checked in this change, so a run it refuses leaves the head's checks as they are until a person acts.
- A job whose setup step failed before any test ran is not read as never ran: the check record keeps no step, and which step is the test is a repository's to name. It stays a failing check that counts a round, until a later decision names the test step (a `checks.ciTestStep` the order sketched).
- No record of before this decision is read again, and `pull_request.checks_rerun` gains an optional `never`, absent for a judged rerun.
- A batch's open pull requests' rerun record gains `reruns` and `judged`, required: it is folded from the events, so nothing stored has to be read again.
