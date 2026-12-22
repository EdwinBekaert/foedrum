# 2129. The search for an issue Foedrum opened starts an hour before its batch was ordered

Date: 2026-12-22 · Status: Accepted · Amends [0144](0144-a-claimed-target-issue-gets-a-brewery-issue-that-is-its-order.md), [0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md), [0356](0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md), [0840](0840-an-unmet-item-and-a-missing-capability-become-follow-on-issues-on-the-target-repository.md), [1896](1896-a-change-of-text-and-code-stops-before-its-pull-request-and-may-hand-its-text-to-split-batch.md) and [2068](2068-a-blocking-brett-step-whose-send-backs-ran-out-files-a-follow-up-issue-and-the-batch-goes-on.md) (which issues the search by an effect's key lists)

## Context
Before Foedrum opens an issue, it searches for one it already opened with the effect's key in its body.
The search listed every issue and pull request its login ever created in the repository, 10 a page, and when none matches, the normal case before an open, it read every page.
At about 2,110 items that took about 143 s on the machine that runs serve, against a deadline of 150 s for one effect.
On 22 December effects passed that deadline. A failed effect is tried again at every tick, and the batches are passed one after another, so each such batch held up every loop.

## Decision
- The search lists only items updated since the batch was ordered (`since` of `GET /repos/{owner}/{repo}/issues`). The key names the batch, so its issue was opened after the order, and an item's `updated_at` is never before its creation.
- `since` is an hour before the recorded order time: that time is this machine's clock and `updated_at` is GitHub's, and an issue the search misses is opened twice.
- An order that recorded no time is searched as before, over every item.
- The page size stays 10, for the answer limit ([ADR 0052](0052-github-reads-rate-limit-pauses-and-the-polling-interval.md)). `since` is the same for every search of a batch, so unchanged pages still answer 304.

## Consequences
- The cost follows how much changed since the batch was ordered, not how old the repository is. A batch that is weeks old still reads more pages than a new one.
- A machine whose clock runs more than an hour ahead of GitHub's can open an issue twice after a run killed between the open and its record.
- How a failed effect is retried does not change: at every tick, with no wait in between.
- An existing Brewery changes nothing by hand.

## Alternatives considered
- **A larger page:** fewer requests, but the longest bodies would pass the client's answer limit, and the list still grows.
- **GitHub's search API:** it is indexed with a delay, so an issue opened just before a kill could be missed and opened twice.
- **A longer deadline:** it must stay below the batch lease, and the loop would wait even longer.
