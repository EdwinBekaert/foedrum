# 0558. The watch board leaves a running batch's few words to its attempt lines

Date: 2026-12-05 · Status: Accepted · Amends [0475](0475-the-watch-board-leads-with-the-brewery-issue-s-number-and-puts-a-batch-s-message-on-a-line-under-its-row.md) (the few words of a running batch)

## Context
A row of `foedrum status --watch` said what a running batch does twice: in the row's few-words cell, `mutants #6 started`, and on the running attempt's own line under the row, `  mutants #6 / 13m 18s`, which also says how long it has run (#1452).

## Decision
- When a running attempt's line is drawn under a batch's row, the row's few-words cell is empty: `#118  running      30 attempts / 22h 7m wall  22h 7m`. The attempt's line stays as it is.
- A batch with no running attempt's line keeps its few words: `waiting for you  merge a pull request`, `ready  no step has started yet`, a wait for a check slot.
- When the board is too tall and drops the attempts' lines (ADR 0475), the rows keep their few words, so a row still says what runs.
- `foedrum status` without `--watch` is unchanged.

## Consequences
- A running batch's row is shorter, and what runs is said once, with how long it has run.
- Code: the rows in `src/cli/status-watch.ts`.
- By hand in an existing Brewery: nothing.
