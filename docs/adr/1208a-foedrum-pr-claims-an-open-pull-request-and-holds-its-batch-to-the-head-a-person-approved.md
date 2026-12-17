# 1208a. foedrum pr claims an open pull request and holds its batch to the head a person approved

Date: 2026-12-17 · Status: Accepted · Amends [0043](0043-target-repository-issues-as-a-work-queue-claimed-by-a-ref.md) (a claimed pull request gets the label and no assignee and no claim comment) and Amends [0105](0105-foedrum-order-orders-an-issue-again-as-a-human-command-recorded-on-batch-ordered.md) (a person's order may claim a pull request, not only an issue) and Amends [0144](0144-a-claimed-target-issue-gets-a-brewery-issue-that-is-its-order.md) (the Brewery issue of a claimed pull request names its head and never copies its title)

## Context
A person may want Foedrum to work on a pull request that someone else opened. Whoever opened it, and whoever pushes to its branch, controls its head, its title and its body; none of them is approved by a label or by `users`. A batch that read the pull request as it stands at each attempt would brew whatever was pushed last.

## Decision
- **`foedrum pr <alias>#<n> [--head <sha>]`** reads the pull request through gh (`githubPullRequestReads`, `src/github/pull-requests.ts`): its state, its head commit, its base branch and the login that opened it, never its title or body. It refuses one that is not open, and refuses `--head` when it is not the head the pull request has now, naming both, before anything is claimed or recorded. `--head` is a full 40-character sha in either case, never a short one: a prefix of seven characters can be ground to match a commit pushed after the person looked. A bare `#<n>` is refused: a pull request is in a target repository, which only an alias names.
- **The claim is the issue claim.** It creates `refs/foedrum/claims/issues/<n>` as `foedrum order` does (a pull request's number is an issue's number, and the intake never takes a pull request), so a second Brewery is refused with its holder's name. The pull request gets the `foedrum:claimed` label and nothing else: no assignee and no claim comment, since its author keeps it.
- **`batch.ordered` records what was approved**: `claimedPullRequest { head, base, author }`, optional because only this order has it. The batch is `<alias>-<n>`, or `<alias>-<n>-<k>` when ordered again, which records the head the pull request has then.
- **Its Brewery issue** is opened with the title `Pull request <owner/name>#<n>` and a body that names the head, never the pull request's title or body.
- **The claim is held until the pull request ends, in every lane.** The intake records `pull_request.ended` for the claimed pull request whatever the batch's lane (`claimedPullRequestOf`), `admit` accepts it, and the release (the label off, a comment, the Brewery issue closed on a merge, the ref last) is due once it merges or closes; a cancel releases it too.
- **The head is read before each attempt starts** (`headCheck`, `createPullRequestHeadCheck`, `src/engine/pull-request-claims.ts`), by every step. A head that is not the approved one starts no attempt and sticks the batch on the new stop `head_moved { stepId, approved, now }`, whose only option is `cancel`: a person orders the pull request again at the head it has now. A read that fails starts nothing, spends no attempt and is read again at the next tick.
- **Only `foedrum pr` orders a claimed pull request again.** `order`, `recipe` and `brew`, by its Brewery issue's number or its alias, refuse it and name `foedrum pr <alias>#<n>`, since any other order would record no approved head and brew whatever was pushed last.

## Consequences
- A claimed pull request that merges or closes releases its claim and does not end its batch: a batch has no end but a cancel, which a person's name signs, and nothing signs one for a pull request. The batch keeps its lane, and a person cancels it. Ending it with the pull request is for a later decision record.
- The stop kind adds a case to each switch over stop reasons (the stuck texts, the status comment, `foedrum status`, the fingerprint, the batch state).
- The release comment of a claimed pull request does not ask to unassign it.
- This order builds no input that gives a brewer the head, the base or the author; it holds the batch to the head and records them.
- An older Foedrum cannot read `head_moved` or `claimedPullRequest`; a Brewery with several drivers updates them together.

## Alternatives considered
- **Read the pull request's head at each attempt without a record.** It would brew whatever was pushed last, with nobody having approved it.
- **Reuse `order_changed`.** Its answer, `continue`, approves the issue as it is now; a moved head has no approval to record, so it would ask again at once.
- **Copy the pull request's title into its Brewery issue, as an issue's is.** Whoever opened the pull request writes it, and it would reach the Brewery unchecked.
