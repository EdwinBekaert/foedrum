# 2292f. No draft mark is due while the latest push of a pull request pushed nothing

Date: 2026-12-25 · Status: Accepted · Amends [0350](0350-a-brewed-pull-request-is-a-draft-until-its-merge-brief-and-the-next-line-follows-the-brief.md) ("Turned back into a draft" and "Ready for review exactly while its merge brief is current": a ready pull request is not turned back while its latest push pushed nothing)

## Context

No merge brief can come for a pull request while the latest push of its batch pushed nothing.
A ready one was still turned back into a draft, with no brief to mark it ready again.
That included one whose person's hold had just ended ([2292c](2292c-a-person-s-hold-ends-whatever-the-latest-push-of-its-pull-request-did.md)): Foedrum would undo the person's mark.

## Decision

- **No draft mark is due while the batch's latest push pushed nothing** (`empty` or `refused`).
  A later push that pushes something brings the draft mark back, under the rules it had.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand.
- Such a ready pull request stays ready on the code host, though it has no current brief.
- A pull request Foedrum turned into a draft before such a push stays one until a person marks it ready.
- Code: `readyForReviewEffects` in `src/engine/ready-for-review.ts` and `pushedNothing` in `src/engine/pull-request.ts`.
- Design: [GitHub](../design/humans/github.md).

## Alternatives considered

- **Keep turning it back into a draft.** Nothing of Foedrum's could then mark it ready while that push stays the latest.
