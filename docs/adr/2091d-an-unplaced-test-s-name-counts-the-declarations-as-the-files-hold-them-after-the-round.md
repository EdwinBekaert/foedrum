# 2091d. An unplaced test's name counts the declarations as the files hold them after the round

Date: 2026-12-22 · Status: Accepted · Amends [1702](1702-a-test-the-report-places-at-no-line-is-an-older-one-when-a-changed-test-file-quoted-its-name-at-the-round-s-start.md) (how many declarations of a name answer the unplaced tests of that name) · Amended by [2144b](2144b-a-test-a-round-moves-to-another-file-is-no-added-test.md)

## Context
1702 takes an unplaced test as an older one once for each declaration of its name in the files as they were at the round's start.
The red proof added to that count what a round's renaming edits gain for the name, and never took off what they drop.
A round that renamed `it('X')` to `it('Y')` in one file and added a new `it('X')` in another kept the one declaration of `X`, so the new test was read as the older one and a round a mutant step sent back owed no kill for it.

## Decision
- **The count is the declarations as the files hold them after the round:** those at its start, plus those its renaming edits add, less those they drop.
- A renaming edit is, as in [2016](2016-a-round-that-renames-or-rewrites-the-first-round-s-tests-adds-no-test.md), the change of a test file that removes a line opening a `test(` or `it(` call and adds no more of them than it removes.
- A name the run reports unplaced more times than that count is an added test.

## Consequences
- A new test that takes the name of one the same round renamed away is an added test.
- A declaration is any quoting of the name, so a dropped string that only happens to hold it, such as a label, is taken off too, and the rule stays fail-closed.
- No Brewery has to change anything by hand.
