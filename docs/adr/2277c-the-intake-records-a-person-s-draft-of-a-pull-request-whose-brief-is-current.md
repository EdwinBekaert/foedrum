# 2277c. The intake records a person's draft of a pull request whose brief is current

Date: 2026-12-25 · Status: Accepted · Amends [0350](0350-a-brewed-pull-request-is-a-draft-until-its-merge-brief-and-the-next-line-follows-the-brief.md) (the intake also records a mark, with nothing to apply: a draft mark for a hold it finds, and a ready mark for one that ended, whether or not the brief is current), [1818](1818-a-merged-tree-check-runs-no-coverage-and-a-draft-pull-request-waits-for-ready-before-its-whole-suite-run.md) (a person's hold is also found while no draft mark is due, and ends once the pull request is ready again) and [2263](2263-no-surface-says-to-merge-a-pull-request-that-is-not-ready.md) (a pull request a person makes a draft while its brief stays current is seen as one, and a recorded hold is taken back)

## Context

A person's draft was found only when Foedrum was about to turn the pull request into one itself.
While its merge brief stayed current no draft mark was due, so every surface went on saying to merge a pull request a person had turned into a draft.

## Decision

The rule in full is on the [GitHub page](../design/humans/github.md).

- **Each intake pass of `foedrum serve` reads the draft state** of each open pull request Foedrum marked ready whose brief is still current and that has no recorded hold, after it recorded the checks and the reviews, which say whether a brief is still current.
- **A draft it finds is a person's hold**, recorded under the key of the pull request's next draft mark as `{ held: true }`, as the driver records one it finds, so no brief marks it ready while the hold lasts.
- **A held pull request that is ready again is held no more**: each pass also reads the draft state of each one whose batch is on tap or brewing and that Foedrum still follows, its brief current or not, and records a ready one under the key of its next ready mark as `{ ready: true }`.
- **The ledger is read again once GitHub answered**: a mark the driver recorded meanwhile leaves nothing to record.
- **A pull request whose brief is no longer current is the driver's**: it turns it back into a draft, and records a hold when it finds it one already.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand: the first pass records each hold that is there.
- Each pass reads each such pull request once, through the cached reads, where an unchanged answer costs no rate limit.
- A draft state that cannot be read records nothing, the pass says so, and the next pass reads it again.
- `foedrum brew` alone runs no intake pass, so it sees no such draft.
- A surface says it from the pass that records it, not from the moment the person turns the pull request.
- Still open: a held pull request whose latest push pushed nothing is followed no more, so its hold stays, and a surface goes on saying to mark it ready after the person did.
- Code: `recordDraftHolds` in `src/engine/ready-for-review.ts`, called by `createIntake` in `src/engine/intake.ts`, which `src/cli/serve.ts` gives the draft reader.

## Alternatives considered

- **Have the driver read the draft state on each tick** while a brief is current. A tick comes every few seconds, and what a person does on GitHub is the intake's to poll.
