# 2292d. A retry of the open records a pull request it finds ready as draftless

Date: 2026-12-25 · Status: Accepted · Amends [2277d](2277d-the-ledger-records-a-pull-request-that-opened-draftless.md) (the open also records `draftless` for a pull request it finds already opened and ready)

## Context

An open that a stop ended before its record is found again on GitHub by its branch.
The ledger then kept the URL alone, so a pull request whose repository had refused the draft read as a draft.

## Decision

- **A pull request the open finds already there, which the code host lists as no draft, is recorded as `{ url, draftless: true }`.**
  Its repository refused the draft, or a person marked it ready since: either way it is ready and no draft mark says so.
- One found as a draft, or whose draft state the code host does not say, is recorded as its URL alone.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand.
- A pull request whose open already recorded its URL alone reads as before.
- `draftless` no longer says by itself that the repository cannot have drafts.
- A later mark decides as before.
- Code: `FoundPullRequest` and `pullRequestActions` in `src/engine/pull-request-actions.ts`, `githubPullRequests` in `src/github/pull-requests.ts`, `OpenedPullRequest` in `src/schemas/store.ts`.
- Design: [the openPullRequest action](../design/recipes/open-pull-request.md).

## Alternatives considered

- **Ask GitHub for a draft again to learn whether the repository takes one.** It would turn back a pull request a person marked ready.
