# 1666. `foedrum serve` appends its lasting lines to a daily log file

Date: 2026-12-08 · Status: Accepted · Amends [0434](0434-foedrum-serve-prints-a-lasting-line-for-what-a-person-must-know.md) (where its lasting lines go) · Amended by [1954](1954-the-serve-log-keeps-the-reason-of-a-failed-intake-read-where-a-live-line-is-drawn.md), [2005](2005-serve-s-command-lines-lead-as-step-lines-do-and-the-screen-groups-a-batch-s-lines.md) and [2018](2018-serve-s-terminal-screen-drops-its-prefix-and-a-stream-that-is-no-terminal-gets-the-log-s-lines.md)

## Context
`foedrum serve` printed its lasting lines only to the terminal it ran in.
Anything else that wanted to follow it, such as a second terminal, a watcher script or an agent, had to poll `foedrum status` and compare its output, which missed what happened between two polls and told of some changes late or not at all.
Piping serve through `tee` is no way out: standard output is then no terminal, and the live line the engineer relies on is not drawn (ADR 0174).

## Decision
- Every lasting line `serve` prints, on a terminal or not, is also appended, as it is printed, to the file of the day in `.foedrum/serve-log/` of the Brewery's checkout.
  This holds for the state branch's lines too, since the log is wrapped around the `out` serve prints through.
  The live line is never written there.
- A line is the UTC time to the second, a space, and the line as printed: `2026-12-08T10:15:30Z foedrum serve: stopped`.
  A line break inside one event becomes a space, so the file holds one line per event, and `tail -f` or any watcher can follow it.
- When it opens its log, a serve writes a start line naming Foedrum's version: `<time> foedrum serve: started, version <version>`.
- The log is one file per UTC day, `YYYY-MM-DD.log`.
  The day files of today and the six days before it are kept.
  When serve opens its log, and again when a running serve passes midnight UTC, it removes the day files of earlier days, by the day in the file's name and not by the time the file last changed.
  A file in the folder that is not a day file stays.
- The folder is its own, so the removal never reaches `index.db` or `local.jsonc` beside it.
- `foedrum init` already git-ignores `.foedrum/`, so the log stays out of git, and an existing Brewery changes nothing.
- The log is a record to read, not state: nothing reads it back, which the rule of no mutable state outside the event store allows.
- `serve is not running` is not a serve line: `foedrum status` prints it, and it stays out of the log.

## Consequences
- A second terminal follows serve with `tail -f .foedrum/serve-log/<day>.log`; a watcher reads each line once, with its time, and loses nothing between polls.
- A serve that runs past midnight UTC goes on in the next day's file, and a `tail -f` of the old file does not follow it.
- A Brewery's log holds at most seven days of lines.
- A serve that cannot write its log fails; the folder is the checkout's own, which serve already writes `index.db` in.
