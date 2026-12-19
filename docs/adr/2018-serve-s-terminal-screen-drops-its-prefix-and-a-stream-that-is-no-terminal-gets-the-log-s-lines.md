# 2018. Serve's terminal screen drops its prefix, and a stream that is no terminal gets the log's lines

Date: 2026-12-19 · Status: Accepted · Amends [2005](2005-serve-s-command-lines-lead-as-step-lines-do-and-the-screen-groups-a-batch-s-lines.md) (the screen's first line of a group has no `foedrum serve:`, and its padding is the lead's width alone) and [1666](1666-foedrum-serve-appends-its-lasting-lines-to-a-daily-log-file.md) (a stream that is no terminal prints the line the log keeps)

## Context
On a terminal every first line of a group starts with `foedrum serve: `, 15 columns, and the later lines of the group are padded by those columns too. The terminal is serve's own, so the prefix tells a person nothing there.
A pipe or a file got the same grouped, blank-padded lines as a terminal, so it said less than the day log, whose lines are whole (#2018).

## Decision
- **A terminal's screen drops `foedrum serve: ` from every lasting line it prints**: batch lines, lines about no batch, notices, cleanups, the behind line, the slow loop line.
- **A group's later lines are padded to the width of the lead alone.** What starts and ends a group, and the padding staying at the first lead's width when the columns widen, are as 2005 has them.
- **A stream that is no terminal gets the log's line**: each line printed exactly as the day log keeps it, with the prefix and the batch and its recipe on every line, and no blank padding. Serve decides this from whether it draws live lines, which it does only on a terminal.
- **The day log is unchanged**, the start line included.

## Consequences
- A pipe, a file and the day log say the same, so a search by batch number finds every line of a group in all of them.
- A person who reads serve's output from a pipe sees longer lines than on a terminal.
- No existing Brewery changes anything: the day log's format is the same.

## Alternatives considered
- **Dropping the prefix from the log too.** Tools and the consultant search the log for `foedrum serve:`.
- **Keeping the grouped lines on a stream that is no terminal.** A file would then miss the batch on every line but the first of a group.
