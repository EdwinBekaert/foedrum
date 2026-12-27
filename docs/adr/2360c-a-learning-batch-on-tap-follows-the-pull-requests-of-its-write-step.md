# 2360c. A learning batch on tap follows the pull requests of its write step

Date: 2026-12-27 · Status: Accepted · Amends [1190f](1190f-repitch-writes-what-a-person-accepted-and-its-status-comment-links-the-pull-requests.md) (a learning batch goes on tap with pull requests to follow, and its status comment waits for their merge in place of saying the learnings are written)

## Context

The `writeLearnings` step of a repitch opens pull requests that the batch's lane does not list.
`foedrum status` said the batch had no pull request, and the overview left them out, so the Barkeeper did not list them among what waits on the engineer.

## Decision

- A batch on tap follows the pull requests its lane lists or, when it lists none, those its write step opened, read from the output of the step's latest success (`followedPullRequests`, `src/engine/approved-plan.ts`).
- The batch waits for you with `merge a pull request` while one of them has no recorded end, and then reads as merged or closed, in `foedrum status` and the status comment.
- The intake records their ends, and the overview lists the open ones.
- A learning batch whose write step opened none still reads `no pull request`, and its issue is still closed ([ADR 2351](2351-a-learning-batch-that-ended-with-no-pull-request-closes-its-issue.md)).

## Consequences

- What reads the lane's list alone leaves them out: the lane label, the notify message, the watch board's line of pull requests, `foedrum brew`, the refusal of an `order` while a pull request is open, whether the order has ended and rack's check that a batch is finished.
- Their merge closes no Brewery issue: a person closes the learning issue.
- **Migration:** none by hand. A learning batch already on tap is followed once `foedrum serve` runs the new code.

## Alternatives considered

- **List them on the lane as the batch goes on tap:** every read of the lane's list would then take them, and they are not the pull requests a batch brews, with a brief, a draft mark and fix rounds.
