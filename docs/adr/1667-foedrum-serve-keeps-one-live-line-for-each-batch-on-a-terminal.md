# 1667. `foedrum serve` keeps one live line for each batch on a terminal

Date: 2026-12-09 · Status: Accepted · Amends [0427](0427-foedrum-serve-keeps-a-live-line-on-a-terminal.md) (that `serve` shows its batches as the parts of one line, and how a lasting line goes over it) · Amended by [1771](1771-a-burst-of-serve-s-lasting-lines-redraws-its-live-lines-once-in-one-write.md) and [1908](1908-serve-s-live-lines-are-columns-and-its-command-lines-name-only-an-as.md)

## Context
ADR 0427 gives `serve` one live line that every batch shares, cut to the terminal's width, so with several batches brewing most of them are cut off. `foedrum status --watch` already draws a board of the live batches, one line each, redrawn in place with no blank frame between two boards and with rewrapped rows counted (ADR 0188, ADR 0189).

## Decision
- On a terminal, by the rule of ADR 0174, `serve` keeps one live line for each batch the driver holds that brews, one under the other at the bottom of the terminal, in place of the one line of ADR 0427. Each line is the mark, then the batch as `brew` draws it (the batch's time of ADR 0456, then its attempts side by side, joined by ` ; `). The mark is the same on every line of a frame and turns on its own timer, as in ADR 0346.
- Each line is fitted to the width on its own, as ADR 0174 and ADR 0453 fit one: ASCII only, cut from its end to the width less one, and less two where a mark is braille. The attempts of a line no longer give up their last parts together; a line that does not fit is cut from its end, and the others stay whole.
- The lines are drawn with the in-place redraw of the status board: back up by the screen rows the old lines take at the width now, each line over the old one, and what is left below cleared, so no blank frame comes between two draws.
- A lasting line goes above the lines: they are cleared, the line is written, and they are drawn again. The lines are cleared before the last line `foedrum serve: stopped`.
- With more lines than the terminal's height less one, the last of the lines says how many batches more there are, `and <k> more batches`, as the board's does (ADR 0188); the last row of the terminal stays free. While the height is not known, every batch is shown.
- With no batch to drive, one line says `waiting for work`. While the driver spends time on a call (ADR 1661) each line says it in place of its batch's attempts. While the Brewery winds down, `winding down: …` (docs/design/humans/pause.md) is a line of its own above the lines of the batches, and with no batch it leads the line that waits for work.
- Where no terminal is given (output piped, `TERM=dumb`, `CI` set) nothing changes: plain lines, and the still-running line of ADR 0427. `brew` keeps its one line.

## Consequences
- Every batch that brews has a line of its own, however many brew at once, up to the terminal's height.
- The in-place redraw is one function in `src/cli/live-terminal.ts`, which the board's terminal and the lines' terminal both use.
