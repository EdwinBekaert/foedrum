# 2400. A recorded review is still read after someone else pushed

Date: 2027-01-01 · Status: Accepted · Amends [0382](0382-a-review-that-asks-for-changes-sends-a-batch-back-along-its-pull-request-route.md) (the pass also reads the reviews of a pull request someone else pushed to, while a recorded one waits)

## Context

The intake read the reviews of a pull request only while the batch followed it.
Once someone else pushed to its branch, a recorded review that asked for changes stayed on record: a dismissal on GitHub was never seen, and nothing else cleared it.

## Decision

- **A pull request someone else pushed to is read while a recorded review from GitHub waits on it** (`recordReviews`, `src/engine/pr-reviews.ts`): one the batch's ledger opened, that has not ended, while the batch brews or is on tap with it.
- **The record follows GitHub as for any other**: a request for changes dismissed or approved since leaves it, and a review submitted since that asks for changes is recorded.
- **None of its reviews sends the batch back.**
- **A `send-back` note alone has nothing read**: it is no review GitHub lists.

## Consequences

- Dismissing or approving on GitHub clears a recorded request for changes of such a pull request at the next pass.
- A "Comment" review stays on record, since no later state of its reviewer takes it back.
- A new review recorded there ends the verdicts given on the pull request, as any new request for changes does.
- Each such pull request costs the conditional review requests of a followed one until no recorded review waits.

## Alternatives considered

- **A command that clears a recorded review**: a second way to say what a dismissal on GitHub already says.
