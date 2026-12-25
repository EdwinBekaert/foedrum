# 2277d. The ledger records a pull request that opened draftless

Date: 2026-12-25 · Status: Accepted · Amends [2263](2263-no-surface-says-to-merge-a-pull-request-that-is-not-ready.md) (a pull request with no draft mark whose repository refused a draft at its open is no draft)

## Context

A repository that cannot have drafts, a private one on GitHub Free, gets its pull request opened ready (ADR 0167).
The ledger kept only its URL, so a pull request with no draft mark read as a draft, as every other one opens.

## Decision

- **The open's result says it**: the ledger keeps the URL alone for a pull request that opened as asked, and `{ url, draftless: true }` for one asked as a draft and opened ready because its repository refused the draft.
- **A pull request with no draft mark is a draft unless its open recorded that.**
  A later mark decides as before.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand.
- A pull request opened before this change in such a repository keeps its URL alone, and reads as a draft until a mark says otherwise.
- Still open: an open a stop ended before its record is found again on GitHub by its branch, and records the URL alone.
- Code: `OpenedPullRequest` in `src/schemas/store.ts`, `githubPullRequests` in `src/github/pull-requests.ts`, `openedDraftless` in `src/engine/pull-request.ts`, `stillDraft` in `src/engine/ready-for-review.ts`.

## Alternatives considered

- **Read the draft state where a surface needs it.** What a surface says is read from the log alone (ADR 2263).
