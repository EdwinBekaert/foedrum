# 2005. Serve's command lines lead as step lines do, and the screen groups a batch's lines

Date: 2026-12-19 · Status: Accepted · Amends [1970](1970-serve-s-lines-about-a-batch-show-its-recipe-in-a-column-after-the-batch.md) (command lines keep their text) and [1666](1666-foedrum-serve-appends-its-lasting-lines-to-a-daily-log-file.md) (the log keeps the line as printed) · Amended by [2018](2018-serve-s-terminal-screen-drops-its-prefix-and-a-stream-that-is-no-terminal-gets-the-log-s-lines.md)

## Context
A step's line starts with the batch and its recipe in two padded columns, a command's line with the bare batch name, so the two do not line up and the eye cannot scan one column.
A run of lines about one batch also repeats the same prefix on every line (#2005).

## Decision
- **A command's line about one batch leads with the same cells as a step's line.** A pause, continue or rank of one order leads with the latest batch of its issue.
- **A line about no batch keeps its shape**: `paused all`, `wind-down started`, a rank of an order with no batch.
- **The screen says the lead once for a group.** Of the lines of one batch under one recipe that follow each other, the first shows `foedrum serve:` and the cells, each after it blank padding and its text.
- **The group is decided by the line printed just before**, across ticks and the command lines said beside the loop.
- **A line about serve as a whole ends the group**: a notice, a cleanup, the line of a wait for an evaluation issue, the state branch's own lines, `still running`, the slow loop line.
- **The padding is as wide as the group's first lead**, so a group stays aligned when another batch widens the columns.
- **The serve log keeps every line whole**, since a person and tools search it by batch number.

## Consequences
- The text of a command's line and of a step's line starts in the same column.
- A screen line inside a group does not name its batch by itself; its line in the log does.
- After another batch widens the columns, a group's later lines on screen are narrower than the log's.

## Alternatives considered
- **Grouping in the log too.** A search by batch number would miss every line but the first of a group.
- **A new group when the columns widen.** It repeats the prefix though neither the batch nor its recipe changed.
