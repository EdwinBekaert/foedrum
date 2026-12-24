# 1771. A burst of serve's lasting lines redraws its live lines once, in one write

Date: 2026-12-11 · Status: Accepted · Amends [1667](1667-foedrum-serve-keeps-one-live-line-for-each-batch-on-a-terminal.md) (how a lasting line goes over the live lines, and how a frame of them is written) · Amended by [1993](1993-serve-clears-the-scrollback-when-a-narrower-window-pushes-its-live-lines-into-it.md)

## Context
ADR 1667 has a lasting line clear serve's live lines, write the line, and draw the lines again.
Serve often prints several lasting lines in one pass (a step's end, a loop's timing, another step's end), so the lines were wiped and drawn again once for each, and the terminal flickered: on 11 December, with six batches brewing, five lasting lines of one pass drew the six live lines five times.
Each frame was also several writes and cursor moves, so a terminal could show one half drawn.

## Decision
- A lasting line clears the live lines when they are on screen, writes the line, and starts a burst of 50 ms when none is on; a lasting line during the burst is written with nothing to clear.
- While a burst is on, a redraw of the lines (their own timer's, a resize's, or the one after a lasting line) draws nothing and keeps the lines it asks for; when the burst is over the last of them is drawn, once.
- Clearing the lines, as serve does when it stops, drops the lines a burst keeps, so nothing is drawn after it.
- A frame of the live lines is one string written at once: the cursor moves and clears of ADR 1667's in-place redraw as the escapes a terminal reads.
- The board of `foedrum status --watch` and the one live line of `foedrum brew` are unchanged.

## Consequences
- Five lasting lines in a burst clear the live lines once and draw them once; the lines stand still for at most 50 ms after a lasting line.
- The in-place redraw counts its rows in one function that the board and the live lines share; the board writes its frame by calls, the live lines by one string.
- No event, schema or engine change; a Brewery has nothing to change by hand.
