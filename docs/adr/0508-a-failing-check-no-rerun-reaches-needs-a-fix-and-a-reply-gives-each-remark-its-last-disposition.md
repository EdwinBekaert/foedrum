# 0508. A failing check no rerun reaches needs a fix, and a reply gives each remark its last disposition

Date: 2026-12-02 · Status: Accepted · Amends [0432](0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md) (when a failing check may be judged `not-this-changes`, what the stop after its rerun leaves a retry, and which disposition a remark's reply shows) · Amended by [0530](0530-a-check-that-never-ran-the-tests-runs-again-and-counts-no-round.md) and [1794](1794-a-review-remark-is-answered-in-its-own-thread-and-a-fixed-one-resolves-it.md)

## Context
ADR 0432 lets the Cellarman judge a failing check `not-this-changes` with no commit, after which the engine runs the failed Actions jobs again once. The read of its pull request (#1323) found three defects:

- A failed check that is no Actions job (a commit status, another app's check) has no run to run again, so `judgedNotOurs` is false for it, and a round that offered `not-this-changes` and promised a rerun went round again on the same head until its rounds were used.
- A person's retry after the stop `cause: { kind: 'rerun' }` scheduled a round with no cause again: it offered `not-this-changes` and promised a rerun, though the head's one rerun was done, so the batch stopped again at once.
- The reply on a pull request read only the review round's own out doc, so a dismissal that a Taster contested and a later findings round fixed was posted as dismissed.

## Decision
- **`not-this-changes` is offered only when a rerun follows.** A failing-check round is answered with no commit by `not-this-changes` only when every failed check has an Actions run and the head's checks have not run again yet. Otherwise it is offered `fixed` or a question, and its route input says why: a failed check has no Actions run, or the checks already ran again and failed again, so no rerun comes. The runner accepts no `done` without a commit for it.
- **A round on the same head whose checks cannot be rerun stops the batch at once.** When a round already went back for the failing checks of a head and a failed check has no Actions run, the batch is Stuck (`pull_request_failed`) with `cause: { kind: 'no_rerun' }`, however many rounds are left, instead of another round on the same head. A retry of that stop, and of the stop after the rerun, goes back along the route with no cause and offers no `not-this-changes`.
- **A reply gives each remark the last disposition of the run.** Each remark of a review round shows the disposition a later findings round gave the same file and line, before the next round sent back from the pull request, else its own round's. A disposition with no file is never a remark's.
- **The Cellarman prompt** says a round that dismisses every remark needs no commit only when every remark was given: a review with more than 30 comments, or one no longer kept, gives none (version 28).

## Consequences
- A failure only a person can rerun reaches the person with a reason, not after the rounds are used.
- An existing Brewery that keeps its own copy of the Cellarman prompt must take version 28 by hand, or its Cellarman keeps promising a rerun that no round can have.
- A reply posted before a later findings round answers a remark again is not posted again: it shows what the run knew then.
