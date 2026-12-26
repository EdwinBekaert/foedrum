# 2351. A learning batch that ended with no pull request closes its issue

Date: 2026-12-26 · Status: Accepted · Amends [1893](1893-foedrum-jsonc-schedules-are-run-by-serve.md) (the engine closes a learning issue too, not only a cleanup's, when its batch opened no pull request)

## Context

When the checks leave out every proposal of a repitch, no list is asked, but the recipe still runs its `writeLearnings` step.
The step failed because the batch had no answered list, and the batch went Stuck.
A person could skip the step, but the learning issue stayed open, and an open issue holds its schedule off (ADR 1893), so no next repitch opened.

## Decision

- **A batch with no answered list has nothing to write.** Its `writeLearnings` step succeeds with no pull request, and the batch ends.
- **The engine closes the issue of a learning recipe's batch on tap whose write step opened no pull request**, whatever the recipe's name ([ADR 2339](2339-each-role-is-a-setting-and-rack-is-a-schedule.md)), with a comment such as `Repitch ended; Foedrum closes this learning issue.`, through the ledger as a cleanup issue's close (`dueClose`, `src/engine/brewery-closes.ts`).
  That covers a list with every proposal left out, an answer that accepted none, and a write step a person skipped.
- A learning issue whose batch opened a pull request stays open until a person closes it, as before.

## Consequences

- An existing Brewery changes nothing by hand: serve closes the open issue of such a batch once it runs the new code.
- A write step that opened one pull request and was then skipped counts as having opened none, since only a step that succeeded lists them; the issue closes and the pull request stays open.

## Alternatives considered

- **Close every learning issue once its batch ends.** The issue's status comment links the pull requests a person still has to merge.
