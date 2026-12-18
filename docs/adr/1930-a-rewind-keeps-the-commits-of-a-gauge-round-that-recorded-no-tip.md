# 1930. A rewind keeps the commits of a gauge round that recorded no tip

Date: 2026-12-18 · Status: Accepted · Amends [0478](0478-a-step-s-commits-end-at-the-tip-its-attempt-recorded-when-it-finished.md) (only a round that succeeded has a range) · Amends [0495](0495-a-step-s-commits-before-a-rewind-end-where-the-rewind-put-the-batch.md) (where `stepCommits` ends after a rewind) · Amends [1798a](1798a-each-round-of-the-gauger-is-read-from-its-own-start-to-its-own-tip.md)

## Context
ADR 0478 ends each round of the proven step at the tip its attempt recorded, and only a round that succeeded is one.
A round that ended blocked on its environment or that a stop cancelled records no tip, and a round blocked on its findings records one but is not a success.
When a person's rewind puts the batch at a commit after such a round's commits, ADR 0495 keeps the earlier rounds whole, ending at their tips, and nothing reaches the rewind commit.
The testsUnchanged guard then read the tree the rewind kept as the attempt removing the lines the Gauger had changed in that round.
On batch #370 (#1907) the Gauger's round 1 added `x:1` with tip A, its round 2 changed it to `x:2` in commit C and ended blocked on its environment, and a rewind to `implement` at C failed an attempt that touched no test file with "removed a line ... x:1".

## Decision
- After a rewind, a round of the proven step that began before the rewind, ended with no success or with no tip recorded, and started at or after the last kept round's tip on the line to the rewind commit, adds a range from its start to where the next attempt on the batch's path started, when that commit lies between its start and the rewind commit, and to the rewind commit otherwise.
- Each such round adds its own range, once however many attempts a retry or an answer made of it, so the code another step committed after it lies in none, and a second rewind keeps the commits of the rounds before the first.
- The next attempt is the first one after the round's last attempt that started, even at the round's own start: the range is then empty and adds none.
- A round that began after the rewind scheduled its next attempt is of the run after it and adds none.
- It makes no difference how the round ended: blocked on its environment, cancelled by a stop, blocked on its findings, or failed.
- A rewind at or before the last kept round's tip adds none: the rewind kept no commit of such a round.

## Consequences
- The guard keeps the Gauger's lines as they stand where the rewind put the batch, not as they stood at the last recorded tip.
- A commit the Cellarman made between the round's start and the rewind commit counts as the Gauger's, so a line it added there and removes is refused; a rewind into the Cellarman's code after such a round is not told apart.
- The ranges only change after a rewind; every other reader of `stepCommits` reads the same ranges.
- Code: `stepCommits` in `src/checks/step-commits.ts`.
