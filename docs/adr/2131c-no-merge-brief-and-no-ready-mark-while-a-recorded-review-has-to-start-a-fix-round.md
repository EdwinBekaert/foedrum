# 2131c. No merge brief and no ready mark while a recorded review has to start a fix round

Date: 2026-12-22 · Status: Accepted · Amends [0225](0225-a-ready-pull-request-gets-a-merge-brief.md) (a pull request is not ready while a recorded review of it has to start a fix round) and [0382](0382-a-review-that-asks-for-changes-sends-a-batch-back-along-its-pull-request-route.md) (a pull request is a draft from when such a review is recorded, not only once its round sent the batch back)

## Context
`readyOf` looked at the checks on the head and at the base check, not at the recorded reviews.
So `serve` recorded a review that asked for changes, posted the merge brief, marked the pull request ready, and only then started the fix round for that review, which turned it back into a draft minutes later (#2131).

## Decision
- **`readyOf` gives no record while a recorded review still has to start a fix round** (`src/engine/merge-brief.ts`), so no brief is posted and the pull request is not marked ready.
  It asks `pullRequestProblem`, the predicate that sends the batch back, and not a rule of its own.
- **A review that starts no round holds nothing**: one a round already acted on, one of a head a person's skip left as it is, and any review where the recipe has no way back from its pull request.
- **A pause does not lift the hold**: the round a pause holds still has to start.

## Consequences
- A pull request already marked ready goes back to a draft as soon as such a review is recorded, before its round starts, under the rules of any draft mark ([ADR 0350](0350-a-brewed-pull-request-is-a-draft-until-its-merge-brief-and-the-next-line-follows-the-brief.md)).
  Its brief stays shown, and the status comment says it no longer holds.
- The `Next:` line of such a batch still says to wait for the merge brief.
- Only a recorded review holds: one submitted after the last read of the reviews does not.
- An existing Brewery need change nothing by hand.

## Alternatives considered
- **Hold back only the ready mark.** The brief would still tell the person that the pull request is ready to merge.
