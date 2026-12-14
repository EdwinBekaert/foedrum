# 1797b. A rebuild makes the change and the earlier findings from git and the batch as it stood then

Date: 2026-12-13 · Status: Accepted · Amends [1797a](1797a-rebuild-makes-the-inputs-a-past-attempt-read-from-the-state-cut-at-its-start.md) · Amended by [1797c](1797c-a-proof-runs-with-the-inputs-it-can-make-and-the-list-names-those-that-changed.md)

## Context
[ADR 1797a](1797a-rebuild-makes-the-inputs-a-past-attempt-read-from-the-state-cut-at-its-start.md) ends a rebuild's list where the engine's own inputs begin and refuses a Taster, Brett and the two Finers, which get the change, the change since the round before and the earlier findings.
So no proof of a rule a default Taster or a Finer taught can run.

## Decision
- **The change** is read by the code a fresh attempt reads it with, `git log` and `git diff` in the clone, with the same arguments, limits and cut, from where the batch's change started to the commit the original's worktree started at.
  It starts at the base a merge on the line to the original's tip, or its own start merge, brought in; with none, at the commit the batch started at.
  Brett after a Taster's round starts at the commit the Brett attempt before it tested, the whole change when the base was merged in since.
- **The round's change** of a later round of a diff lens starts at the commit the round before reviewed, and is none when that commit is off the line to the commit the original started at, or the base was merged since.
- **The earlier findings** are the rounds of the batch as it stood when the original started, each finding on one line.
- **The text is model and person text,** read by git from commits the batch's records name and cut to the limits of a fresh attempt; a git failure fails the rebuild, naming the commit.
- **The batch as it stood** also holds the commits the batch started at as the attempts it keeps give them, so an attempt that started later moves no start.
- **A brewer that reads the Brewery's rules** is still refused, unless it is a prove attempt, whose rules are made another way.
  A resumed original is still refused, as 1797a has it.

## Consequences
- The rebuild asks git again for each range: a Taster of a diff costs two reads, and a later round four.
- A commit a force-push removed from the clone fails the rebuild, naming it.

## Alternatives considered
- **Record the change's text in the log:** it holds model and person text, which [ADR 1192a](1192a-a-brewer-attempt-records-digests-of-the-brewer-file-inputs-and-rules-it-read.md) keeps out.
- **Leave the change out of a rebuild:** the digest compared would not be the original's, and the proof would report a change that never happened.
