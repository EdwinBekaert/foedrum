# 1211d. A follow-up review reads what changed, and a pull request waits until another one is merged

Date: 2026-12-29 · Status: Accepted · Amends [1062](1062-serve-tells-what-waits-through-a-command-the-engineer-chooses.md) (the notify command is also told of a wait for a closed pull request, and told again of a pull request once it is ready after a wait), [1211c](1211c-the-barkeeper-has-the-last-word-on-ready-to-merge-and-reviews-run-when-asked.md) (a pull request that waits for another one is not ready, whatever its verdict and `barkeeperDecidesReady` say, and a review may be a follow-up of the last one), [0350](0350-a-brewed-pull-request-is-a-draft-until-its-merge-brief-and-the-next-line-follows-the-brief.md) (a pull request that waits is a draft, also while its merge brief is current), [2263](2263-no-surface-says-to-merge-a-pull-request-that-is-not-ready.md) (waiting for another pull request is one more reason not to be ready, and the lane label asks for an answer once the other was closed), [2038](2038-a-pull-request-head-the-batch-did-not-push-is-never-turned-back-into-a-draft.md) and [2292f](2292f-no-draft-mark-is-due-while-the-latest-push-of-a-pull-request-pushed-nothing.md) (a wait turns such a pull request into a draft all the same), [2301a](2301a-nip-refuses-a-closed-or-marked-issue-and-a-draft-marked-ready-after-an-empty-push-is-recorded.md) (after a push that pushed nothing Foedrum itself marks ready the draft a wait made)

## Context

A review after a fix started from nothing: it did not get the problems of the earlier review, or know which commits were new.
A pull request of a split order says in its body which sibling to merge after ([ADR 0292](0292-the-pull-requests-of-one-order-name-each-other-and-the-merge-order.md)), which is text only, and nothing recorded that a pull request waits for any other one.
The maintainer decided (2026-12-27) that whoever asks for a review chooses whether it is a follow-up, that its record holds nothing back, and that Foedrum splits no big change over reviewers.

## Decision

### The follow-up review

- `foedrum review <pull-request> --follow-up` asks for a review of what changed since the commit the last finished review read, merges of the base included. Without the flag a review reads every changed file, or those `--files` names, as before. Foedrum starts neither by itself.
- A finished review is one that ended with a record, one of named files and a follow-up included.
- The command refuses a follow-up with no finished review, with no new commit, and with `--files`. A commit read last that left the branch's history is found by `foedrum serve`, which fetches the head: the review is recorded as failed, and no session starts. A refusal for the first two, and that failed record, name the command for a full review.
- The session gets every problem the finished reviews recorded that none answered as solved, with its number, place and evidence, in nonce tags as data. It answers each as solved or still there, with evidence. The record shows one without an answer as not answered, and the next follow-up gets it again.
- A problem keeps a number of its own on its pull request: the fold gives one whose number is taken a new one, since a session numbers from 1 each time.
- The record says it was a follow-up, from which commit to which, and that the rest of the change was not read again. The message of a verdict says so when the latest recorded review of the head was one.
- A follow-up ends no verdict and holds nothing back.

### Merge after another pull request

- `foedrum merge-after <pull-request> <other>` records that the first, an open one the Brewery opened, waits until the other, an open one by anyone in a repository of the Brewery, is merged. `--clear` takes it back. Both record who did it and from where.
- It needs no right. A person and an assistant may give it, and the Barkeeper only while `barkeeperDecidesReady` is on.
- A wait that would close a circle is refused, naming the pull requests in it.
- While it waits the pull request is a draft, whatever its checks, verdict and head say, and no surface names it as one to merge. Foedrum posts no merge brief and no verdict message for it meanwhile, and says what it waits for in a comment on it, in the status comment and in `foedrum status`.
- Once the wait ends it is made ready by the usual rules. After a push that pushed nothing, or on someone else's head, no brief comes, so a draft mark made for a wait records that it was the wait's, and Foedrum undoes it once the checks on the head passed, with a verdict where one is waited for. While that draft is still to be undone, `foedrum serve` reads the checks on the head also past someone else's push and with `barkeeperDecidesReady` off. A person marking such a draft ready on someone else's head is recorded too, while the pull request is still the batch's own.
- `foedrum serve` reads the other pull request on each intake pass. Merged ends the wait. Closed without a merge keeps it, and every text says so: it waits for a person's decision, the lane label is `foedrum:awaiting-answer` and the notify command is told. A pull request it was told of as ready is told again once it is ready after a wait.
- A public text names the other pull request only where `mayName` lets it, else as one in a private repository.
- The `merge after` lines of a split order's pull request bodies stay as they were and set no wait.

## Consequences

- A wait is read from GitHub only by `foedrum serve`, so a merge ends it at serve's next intake pass.
- The Barkeeper needs no right to take a wait back, also one a person set.
- A merge brief posted before the wait stays on the pull request and still says it is ready to merge.
- A comment that says what a pull request waits for is never edited or removed, so it stays after the wait ended.
- The problems of earlier reviews, a model's text, reach the next reviewing session as data.

## Migration

A Brewery changes nothing by hand, and a pull request with no follow-up and no wait behaves as before.
Existing logs replay: the three new events and the new fields are in none of them.
A review record in an existing log whose problems share a number folds with numbers of their own.
An older Foedrum refuses a log that holds a wait or a follow-up.

## Alternatives considered

- **A follow-up started by itself on each new commit:** the plan's entry. Whoever asks chooses, and a full review stays one command away.
- **A follow-up that holds ready until each problem is solved:** the record is a model's claim, so the Barkeeper decides what goes back.
- **A big change split over reviewers by files:** whoever asks can give each review its own `--files`, and the message of a verdict lists the changed files no review read.
- **The wait taken from the plan's merge order:** it knows only the sub-orders of one order, and a wait may be for any pull request.
