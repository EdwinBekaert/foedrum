# 0480. A person's retry or answer of a routed attempt carries its route in a pass's rounds

Date: 2026-11-29 · Status: Accepted · Amends [0461](0461-an-on-fail-route-counts-its-rounds-per-pass-and-a-conflict-at-a-check-step-s-base-merge-goes-back-along-it.md) (a pass begins at, and a route counts, the attempt a person's retry or answer stands in for, through its round's route) and [0064](0064-test-first-recipes-when-onblocked-and-a-red-proof-required.md) (a conflict whose `goto` step the batch skipped is Stuck on the conflict's own summary, not on `step <from> routes back to step <goto>, which was skipped`) · Amended by [1982](1982-a-pilot-s-panel-decides-with-a-person-what-follows-each-finding.md)

## Context
[ADR 0461](0461-an-on-fail-route-counts-its-rounds-per-pass-and-a-conflict-at-a-check-step-s-base-merge-goes-back-along-it.md) finds where a pass begins and counts a route's rounds from the `route` an attempt's event records. A person's retry after a Stuck schedules the step's next attempt with `retry: true` and no route, and an answer with `answered: true` and no route; the rest of the engine reads such an attempt's route through `roundRouteOf`, which follows it back to the attempt that carried the route ([ADR 0325](0325-a-step-counts-its-attempts-per-round.md)). Counting by the recorded route misses it, so when a Stuck abandoned a routed attempt before it started and a person retried it, the route was on neither attempt:

- A pass begun by a retried fix round began no pass, and green had no round left in it: the batch was Stuck with `attempts exhausted at green after 1` though a new pass had begun.
- A retried green round counted for nothing, so the pass got a second round.

Found on #1223's review (2026-11-28). Its tests modelled the person's follow-up with a route, which `decide` never records.

## Decision
- **A round is its routed attempt and the retries and answers of it.** A pass begins, and an `onFail`, `onBlocked`, `onFindings` or `onPullRequestFail` route counts, through each attempt's round route (`roundRouteOf`), not the route its event records.
- **A pass begins at an attempt whose round route is a later step's and that started.** A retry or answer of such a round that started is on the path at its own place; one that did not start begins no pass.
- **A round counts once.** A routed attempt and its retries and answers are one round, placed at the first of them that started. In a pass, a round none of whose attempts started, which a Stuck abandoned, is no round; a round whose routed attempt a Stuck abandoned before it started counts through the retry or answer that replaced it. A per-run or a life count keeps an unstarted round, as ADR 0369 counts it.
- **A conflict route's input where the start merge kept no conflict says what became of the base.** For a check step's conflict, as for a pull request's: the base merged into the worktree without a conflict, is in it already, or is not merged into it, worded as the pull request's conflict route says.
- **A conflict whose `goto` step the batch skipped is Stuck on the ending.** The reason keeps the ending's own summary, which names the conflicting files, instead of `step X routes back to step Y, which was skipped`.

## Consequences
- A pass begun by a retried fix round gives green its round; a retried green round takes the pass's round once.
- A batch Stuck by the old count at `attempts exhausted` after a retry gets its round when this ships.
- **Migration: none in a Brewery's files.** The counting reads events already recorded.

## Alternatives considered
- **Record the route on the person's follow-up:** `decide` would copy it, an event shape the rest of the engine, which follows the retry back, does not need.
