# 2091. A round that only moves lines tests nothing only when the batch's whole change shows them as moved

Date: 2026-12-22 · Status: Accepted · Amends [2062b](2062b-a-line-the-change-only-moved-is-no-mutant-candidate-and-the-adr-list-reads-moved-lines-as-the-mutants-step-does.md) (its fourth Consequences bullet) and [2062c](2062c-a-kept-verdict-is-mapped-through-the-lines-a-round-moved-though-they-are-no-mutant-candidate.md) (its second Consequences bullet)

## Context
2062b and 2062c say that a round which only moves lines says it changed no line of code.
2062b's own decision says otherwise for a later round: it reads the round's range and the batch's whole change, and a line is old code only when both show it as moved.
A round that moves a line the batch wrote moves it in the round's range, while the whole change still shows it as written.

## Decision
- **A round that only moves lines runs no unmutated run and no mutant only when the batch's whole change also shows each of those lines as moved.**
- A line the batch wrote stays a candidate when a round moves it, as 2062b's decision has it.

## Consequences
- The two bullets this record amends hold for a round that moves old code only.
- No code changes: the mutants step already does this.
