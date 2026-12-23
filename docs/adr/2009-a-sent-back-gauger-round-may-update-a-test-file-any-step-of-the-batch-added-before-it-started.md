# 2009. A sent-back Gauger round may update a test file any step of the batch added before it started

Date: 2026-12-19 · Status: Accepted · Amends [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) and [0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) (which files a round may update) and [1968](1968-a-findings-round-on-code-that-updates-older-tests-may-edit-a-kind-s-test-and-a-helper.md) (which kind's test or helper is held) · Amended by [2124b](2124b-a-gauger-round-is-read-without-what-a-merge-of-the-base-brought-in.md) and [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md)

## Context
A sent-back round that only updates tests is proven by passing, and the files it could update were those the batch's base holds or an earlier Gauger round added.
A test file a code step added was neither, so a round that only removed a redundant test from it was proven red, had no test to make fail, and stopped the batch until a person moved it.

## Decision
A file any step of the batch added before the round started counts as held, the same as one the base holds: the Cellarman's, the Finer's, a Blender's or an earlier Gauger round's.
The proof reads the files git lists at the commit the round's worktree started at, besides the base's files and the earlier Gauger rounds' additions it read before.
The rest of each rule stays: which rounds are sent back, the proof of a round that adds a test, the rewrite of a first round's line, and who may edit a kind's test or a helper.
A file the batch never held, code, and any other file in no test area still make the round proven red.

## Consequences
- No Brewery has to change anything by hand: this is a rule in the red proof's verdict, with no new key or file.
- A file a code step added and removed again before the round started, then written again by the round, is not held.
- Code: `sentBackOf` in `src/checks/mapped-proof.ts`.
