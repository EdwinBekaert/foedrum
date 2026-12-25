# 2287. The mutant step runs the sent-back survivors before the new mutants

Date: 2026-12-25 · Status: Accepted · Amends [2280](2280-with-test-first-off-a-mutant-step-s-survivor-round-goes-to-the-first-step-that-ran.md) (the survivors a step runs again run before the mutants Brett newly proposes)

## Context

With test-first off, the mutant step's next attempt runs each sent-back survivor's edit again beside the mutants Brett proposes (ADR 2280).
The new mutants ran first and the survivors after them.
When a new mutant used up the step's time, a sent-back survivor ended `notJudged`.
Only a `survived` mutant is listed as a survivor, so that one was not noted on the pull request and did not reach the leftovers issue: it showed only as a "not judged" line.

## Decision

The mutant step runs the sent-back survivors first, then the mutants Brett newly proposes, in Brett's order.
A survivor Brett proposes again counts as a survivor, so it runs before the new mutants, and it still runs once, with one record.

## Consequences

- When the step's time runs out, it runs out on a new mutant before a sent-back survivor.
  That new mutant ends `notJudged`, which blocks nothing and is not filed.
- Survivors that together need more than the step's time still leave the last of them `notJudged`.
- Existing Brewery: nothing by hand.

## Alternatives considered

- **Listing a sent-back survivor left `notJudged` as a survivor.** It would report as survived a mutant no run judged in that attempt.
