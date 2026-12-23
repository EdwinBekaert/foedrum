# 2015. A sent-back round proven by passing is refused for a skip its change adds

Date: 2026-12-19 · Status: Accepted · Amends [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (a sent-back round that only updates older tests is proven by passing, with checks 1, 2, 3 and 5) and [1798e](1798e-a-gauger-round-that-starts-on-code-and-adds-a-test-is-proven-by-passing.md) (a round on code that adds a test is proven by passing, with the same checks) · Amended by [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md)

## Context
A skip in a line the step added is refused by check 5, which reads the place the test report gives the skipped test.
Node 24's TAP gives a skipped test no line, so in a node repository check 5 finds nothing.
A skipped test is also no added test of a round that only updates older tests: its name is declared in the file at the round's start.
So a sent-back round that only turned `it(` into `it.skip(` was proven by passing, and its verdict named the first round's red tests as what shows the behaviour missing.
A replay of red #6 of Brewery batch #432 showed it (control E: a lone `it.skip(` on a test of a file the base holds, and the same on a file a step of the batch added).
The test-design lens reads the pull request after the proof has passed, so it cannot stop the verdict.

## Decision
- A sent-back round proven by passing, one that only updates older tests or one on code that adds a test, is refused when any file of its own change adds more lines that skip or narrow a test or a suite than it removes: `.skip`, `.only` or `.todo` on `test`, `it`, `describe` or `suite`, or a `skip` or `todo` option, counted as the kind rule counts them.
- The refusal names the file and the first such line the change adds, in the words of check 5's reason.
- A round that removes a skip, or moves an option inside a test without adding a line that skips, stays proven by passing.
- Check 5 stays as it is for reports that give a skip its line.
- No Brewery has to change anything by hand: this is a rule in the verdict, with no new key or file.

## Consequences
- Code: `switchedOffIn` and `judgeMapped` in `src/checks/red-proof.ts`; `declaresMoreTests` reads the same narrowing count.
- Docs: `docs/design/checks/red-proof.md` and a row of `docs/trust-boundaries.md`.
