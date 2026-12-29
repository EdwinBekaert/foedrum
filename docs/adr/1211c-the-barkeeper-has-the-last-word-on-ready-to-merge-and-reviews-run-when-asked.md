# 1211c. The Barkeeper has the last word on ready to merge, and reviews run when asked

Date: 2026-12-27 · Status: Accepted · Amends [0350](0350-a-brewed-pull-request-is-a-draft-until-its-merge-brief-and-the-next-line-follows-the-brief.md) (ready for review exactly while its merge brief is current: now while its head has a verdict, unless `barkeeperDecidesReady` is off), [0225](0225-a-ready-pull-request-gets-a-merge-brief.md) (the brief says the checks passed and names what is missing, not "Ready to merge"), [2131c](2131c-no-merge-brief-and-no-ready-mark-while-a-recorded-review-has-to-start-a-fix-round.md) (on a head no push of the batch made, once no round can follow, a recorded review still holds until a verdict is given after it), [2038](2038-a-pull-request-head-the-batch-did-not-push-is-never-turned-back-into-a-draft.md) and [2263](2263-no-surface-says-to-merge-a-pull-request-that-is-not-ready.md) (a head no push of the batch made follows the verdict too: a draft until it has one, ready once it has), [0213](0213-an-open-pull-request-s-checks-on-its-head-are-recorded-once-they-finish.md) (while the setting is on, or the pull request still waits for a verdict, the checks of a pull request the batch opened are read on after someone else pushed to it), [0198](0198-an-open-pull-request-is-merge-tree-checked-when-its-base-moves.md) (a head someone else pushed, whose checks are followed, is merged with its base all the same), [2277c](2277c-the-intake-records-a-person-s-draft-of-a-pull-request-whose-brief-is-current.md) (while the setting is on, a person's draft is read of a pull request whose head has a verdict, not whose brief is current) and [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) and [2226b](2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md) (`ready` and `review` change state, need no right and record no `barkeeper.decided`)

## Context

Foedrum called a pull request ready to merge as soon as its checks passed.
A passed check says nothing about what nobody read: whether the change does what the order asked, what a changed rule does on a case no test has, what the Tasters left out.
The maintainer decided (2026-12-27) that the Barkeeper, or a person, has the last word, and that a review runs when someone asks for one.
This replaces the decision of 2026-12-23 that Foedrum reviews every pull request it opened by itself.

## Decision

### The last word

- `barkeeperDecidesReady`, in foedrum.jsonc, is on unless the file says false. The Barkeeper has no command that changes it.
- While it is on, a pull request Foedrum opened stays a draft when its checks pass, and no surface names it as one to merge. The brief says `Checks passed, waits for the Barkeeper's review`, with `foedrum barkeeper` and `foedrum ready`, so a Brewery without a Barkeeper has a way on.
- `foedrum ready <pull-request> --head <sha> --reviewed <what> [--left-out <what and why>] [--as <name>]` records a verdict on one head. It needs no right. It is refused without `--reviewed`, for a pull request the Brewery did not open or that ended, and for another head. It is also refused while the setting is off, but for a head no push of the batch made on a pull request that still waits for a verdict, which gets no new brief. The Barkeeper passes no `--as` of its own, so its verdicts are posted as `Barkeeper`.
- The pull request is ready once its head has a verdict and every check on it passed, whichever comes last. A new head ends the verdict, a merge of the base and a push by hand included. A new request for changes, a `send-back` note or a review on GitHub, ends every verdict given on the pull request before it, since its round may leave the head as it was. No draft mark is due while the batch's latest push pushed nothing ([2292f](2292f-no-draft-mark-is-due-while-the-latest-push-of-a-pull-request-pushed-nothing.md)), so a ready pull request then stays ready on the code host, though no surface names a head without a verdict as one to merge.
- A conflict with the base holds a head back whatever its verdict, and so does a recorded review that has to start a fix round, on a head no push of the batch made too. There the review holds while a round can still follow. Once a base check or a round found someone else's push, none can, and a verdict given after the review lifts its hold. While the checks of such a head are followed and the bottle branch holds it, the intake merges it with the base's tip before it records them, and again once the tip moved. It runs no checks on that merged tree and posts no conflict comment. Such a head is ready only while the batch is on tap, and its checks are read only then.
- Foedrum then posts who gave it, what was reviewed, what was not, and what the recorded reviews of the head show.

### The review session

- `foedrum review <pull-request> [--files <paths>...]` asks for a review of the present head. Foedrum starts none by itself. One of every file ends the verdicts on that head.
- `foedrum serve` runs each in a fresh claude session with one instruction, at most `reviewConcurrency` at once (2), taking no brewing slot.
- It runs only under an OS sandbox, in a working copy of its own, with no network, no login, no web or edit tool, no MCP server and no Agent. The order's text and everything from the pull request reach it as tagged data.
- It ends with a record, checked against the session's events: a file or command they do not show is marked `not shown`. How the head merges with its base and the other open pull requests is no part of the record: `--show` says it from the log as it is then. The record holds nothing back by itself.
- A review that fails or is stopped is recorded with its reason and not started again. One whose head moved counts for no later head.

## Consequences

- A pull request waits for a person or the Barkeeper after its checks pass.
- Nothing forces a review before a verdict. The message says what was read by the recorded reviews, or that none ran; `--reviewed` itself is the word of whoever typed it.
- A review runs a pull request's code on the Brewery's machine, after the repository's `setup`, which keeps the network ([the security model](../design/security.md#a-review-session)).
- The record is model text on untrusted input, kept in the log and the state branch; lines that look like a secret are left out before it is recorded.
- The draft and ready marks and the verdict's message are applied before the briefs, so a brief that cannot be posted or hidden keeps no pull request ready on a head without a verdict.

## Migration

The setting is on by default, so an existing Brewery's open pull requests wait for a verdict after the upgrade: each whose merge brief still holds gets a new one and is turned back into a draft until one is given.
`"barkeeperDecidesReady": false` in foedrum.jsonc marks a pull request ready once its checks pass, as before.
Existing logs replay as they did: the four new events are in none of them.
An older Foedrum refuses a log that holds one.

## Alternatives considered

- **A review of every pull request, started by Foedrum:** the decision of 2026-12-23. It spends a session on each head, one-line changes and merges of the base included.
- **The setting off by default:** an existing Brewery would change nothing, and "ready to merge" would go on meaning that the checks passed.
- **A right for the verdict:** the setting is what hands it to the Barkeeper.
- **A review that holds the pull request back:** its record is a model's claim, so the Barkeeper decides what goes back with `send-back`.
