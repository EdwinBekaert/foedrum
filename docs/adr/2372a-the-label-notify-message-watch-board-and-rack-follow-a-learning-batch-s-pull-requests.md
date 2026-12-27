# 2372a. The label, notify message, watch board and rack follow a learning batch's pull requests

Date: 2026-12-27 · Status: Accepted · Amends [2360c](2360c-a-learning-batch-on-tap-follows-the-pull-requests-of-its-write-step.md) (the lane label, the notify message, the watch board's line of pull requests and rack's check take a learning batch's pull requests too), [0383](0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md) (a learning batch on tap is not finished while a pull request it opened is open) and [2366](2366-the-overview-lists-held-tickets-read-from-github.md) (the start text cuts a held ticket's texts, and its read of the held tickets has a deadline)

## Context

2360c left the pull requests a learning batch follows out of what reads the lane's list alone.
So an open one had no lane label and no notify message, and rack could archive its batch, once its issue was closed, while the pull request was still open.

The Barkeeper's start waited for its read of GitHub with no line and no limit of its own, and put a held ticket's title and `Not ready:` line into the prompt at any length.

## Decision

- The lane label, the notify message and the watch board's line of pull requests take the followed pull requests (`followedPullRequests`, `src/engine/approved-plan.ts`).
- Rack keeps a learning batch while one of them has no recorded end.
  It does not wait for the status comment to show the end, since the log records that only for a batch whose lane lists its pull requests.
- The board still draws live batches only.
- `foedrum barkeeper` says that it reads the held tickets from GitHub before it does, and gives their whole read one deadline of 60 seconds.
  The blockers of ten tickets are read at once.
- The start text cuts a held ticket's title and its `Not ready:` line to 300 characters each.

## Consequences

- `foedrum brew`, the refusal of an `order` while a pull request is open and whether the order has ended still read the lane's list alone.
- Rack may archive a learning batch before its status comment shows how its pull requests ended.
- A held ticket the deadline cut off from its blockers stays listed, with its blockers said to be unread.
- **Migration:** none.

## Alternatives considered

- **Count a learning batch as ended everywhere once its pull requests ended:** it changes the order's end, the status comment's last revision and the pauses as well, and a comment already shown as open would never count as showing the end.
