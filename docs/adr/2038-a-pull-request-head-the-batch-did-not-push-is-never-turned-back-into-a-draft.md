# 2038. A pull request head the batch did not push is never turned back into a draft

Date: 2026-12-19 · Status: Accepted · Amends [0350](0350-a-brewed-pull-request-is-a-draft-until-its-merge-brief-and-the-next-line-follows-the-brief.md) ("Turned back into a draft": what counts as someone else's push for the draft mark)

## Context
ADR 0350 says Foedrum changes nothing on a pull request once someone else pushed to it, and names the signals: a base check's `branchMoved`, or a round that found the branch moved or gone.
The checks on a new head are read before any base check, and a base check records `branchMoved` only when the base moved too.
So after someone else pushed, the head's checks outdated the brief and `foedrum serve` turned the ready pull request back into a draft, with nothing that made it ready again (#2038).

## Decision
- **For the draft mark, a head no push of the batch made is someone else's push** (`headNotPushed`, `src/engine/pull-request.ts`): the head of the pull request's latest checks record, as GitHub gave it, is the commit of none of the batch's recorded pushes.
- **Every round's commit counts as the batch's**, since an earlier round's head stays on record until a newer head's checks are read.
- **Only the draft mark reads it.** `openOf`, the check reads, the merge brief and the status comment keep their rules.

## Consequences
- A pull request whose head someone else pushed stays ready once its checks are read, though it has no current brief.
- The head comes from the log, with no read of GitHub beside the check reads: a push that lands after a pass read the checks, or while the batch brews and none are read, is not seen by a draft mark due before the next read.
- **What an existing Brewery must do:** nothing in its files. A pull request already turned into a draft this way is not made ready by this change: while its head is one the batch did not push, it has no current brief, so a person marks it ready by hand (`gh pr ready <number>`), and it then stays ready.
