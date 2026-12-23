# 0586a. A later head of a pull request nobody in users opened waits for a person's foedrum pr

Date: 2026-12-23 · Status: Accepted · Amends [2058](2058-serve-starts-the-later-round-of-a-reviewed-pull-request-once-it-is-ready-green-and-quiet.md) (serve starts the later round of a reviewed pull request, and ends a round of it that stopped at a moved head, only when Dependabot or a login in `users` opened it, in place of "whoever opened it")

## Context
[1208a](1208a-foedrum-pr-claims-an-open-pull-request-and-holds-its-batch-to-the-head-a-person-approved.md) holds a claimed pull request to the head a person approved.
[2058](2058-serve-starts-the-later-round-of-a-reviewed-pull-request-once-it-is-ready-green-and-quiet.md) lets serve order each newer head once a person answered `post` to one of the pull request's briefs, whoever opened it.
A brief answered `post` says that its text may be posted, and approves no later head.
`users` in `foedrum.jsonc` already names who may order work: whose Brewery issue is ordered ([0041](0041-untrusted-input-in-per-prompt-nonce-tags.md)) and whose intake label counts ([0359](0359-the-intake-takes-an-issue-only-when-someone-in-users-added-its-labels.md)).

## Decision
- **Serve starts a later round by itself only for a pull request that `dependabot[bot]` or a login in `users` opened** (`startsByItself`, `src/engine/bump-orders.ts`), under the gates of 2058, which stay as they are.
- **Any other pull request needs a person's `foedrum pr <alias>#<n>` for each head**, the approval of 1208a. Serve reads neither its checks nor its facts for a round, and orders nothing.
- **A round of such a pull request that stopped at `head_moved` stays stopped**, whoever ordered it: a person cancels it and runs `foedrum pr` at the head they approve.
- **The first round is unchanged**: serve orders only a bump GitHub proves ([1880](1880-serve-orders-a-dependabot-bump-github-proves-and-orders-it-again-at-a-moved-head.md)), and `foedrum pr` any other.

## Consequences
- Every head of an outside contributor's pull request that a batch runs is one a person approved.
- A fix an outside contributor pushes waits until a person runs `foedrum pr`; serve does not announce it. The round is still a later round, which judges the earlier findings and reads the commits since.
- Who opened the pull request decides, not who pushed the head: a login in `users` answers for the branch of a pull request it opened.
- A pull request whose author's account is gone counts as nobody's in `users`.
- Existing Brewery: nothing by hand.

## Alternatives considered
- **A setting of its own for the automatic start.** `orderDependabot: false` already stops it for a repository, and a default that asks no person would stay the common case.
- **GitHub's author association in place of `users`.** It says who may write in the repository, not who the Brewery takes orders from.
