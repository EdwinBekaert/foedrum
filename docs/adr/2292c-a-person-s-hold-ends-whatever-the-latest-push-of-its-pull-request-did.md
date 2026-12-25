# 2292c. A person's hold ends whatever the latest push of its pull request did

Date: 2026-12-25 · Status: Accepted · Amends [2277c](2277c-the-intake-records-a-person-s-draft-of-a-pull-request-whose-brief-is-current.md) (a held pull request whose latest push pushed nothing is read too)

## Context

The intake read a held pull request only while Foedrum followed it, which a push that pushed nothing ends.
Such a pull request is still there to be marked ready, so every surface went on saying to mark it ready after the person had.

## Decision

- **Each intake pass of `foedrum serve` reads each held pull request that is still its batch's own**: the batch brews or is on tap with it, it has no recorded end, and no one else pushed to its branch.
  What the latest push did, one that pushed nothing or was refused included, does not matter.
- A ready one ends the hold, as before.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand: the first pass records each hold that has ended.
- Only the end of a hold is read so: a person's new draft is still looked for only while the brief is current.
- Still open: a draft Foedrum made itself is no hold and is not read so, so after a push that pushed nothing, surfaces can go on saying to mark such a pull request ready once a person has (`awaitedMark`, `src/engine/ready-for-review.ts`).
- Code: `ownPullRequestOf` in `src/engine/pull-request.ts` and `recordDraftHolds` in `src/engine/ready-for-review.ts`.
- Design: [GitHub](../design/humans/github.md).

## Alternatives considered

- **Follow a pull request whose latest push pushed nothing.** Its checks, brief and fix rounds read the pushed head, which such a push does not give.
