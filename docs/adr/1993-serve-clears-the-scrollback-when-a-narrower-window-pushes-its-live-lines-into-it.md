# 1993. Serve clears the scrollback when a narrower window pushes its live lines into it

Date: 2026-12-19 · Status: Accepted · Amends [0189](0189-the-status-board-outlasts-a-failed-read-and-counts-rewrapped-rows.md) (that a terminal that gets narrower keeps every rewrapped row on screen, for serve's live lines) and [1771](1771-a-burst-of-serve-s-lasting-lines-redraws-its-live-lines-once-in-one-write.md) (what a frame of the live lines is) · Amended by [2091e](2091e-serve-clears-its-live-lines-from-the-second-column-whenever-they-may-start-at-row-0.md)

## Context
ADR 0189 has a redraw go back up by the screen rows the old lines take at the width now, because terminals rewrap the lines when the window gets narrower and were taken to keep every row on screen.
tmux 3.5a does not: it rewraps the lines but keeps the cursor on its screen row, so the rows above row 0 go into the scrollback, and cursor-up stops at row 0.
The way up then leaves the top of the lines in the scrollback, where nothing can erase it, as a copy under which the new lines are drawn.
It showed on 18 December, when #1976's recipe column made a batch's line about 130 characters in a window of 185 columns, so any narrower client wrapped it (#1993).

## Decision
- The live lines' terminal listens to the stream's resize before any handler of serve does, and keeps listening while lines are on screen, so a resize between the last handler stopping and the clear still counts. It keeps a lower bound of the screen row the lines start on: it grows by a row with each lasting line, up to the bottom row, and is cut to what the lines leave room for when they are drawn.
- When the cursor, at that bound, has fewer rows above it than the lines take at the width now, rows of the lines may be in the scrollback, and it marks it so. When the lines sit far enough down, the rows pushed are lasting lines above them and the scrollback is left alone.
- The next frame, or the next clear that takes the lines off, then also writes `ESC [ 3 J`, which clears the scrollback; a frame is still one write, with the escape first. The mark is dropped once it is written.
- When the cursor, at that bound, has exactly as many rows above it as the lines take at the width now, and that is more than they took when drawn, nothing of the lines is in the scrollback, but they start at row 0 all the same.
- Lines that may start at row 0, after a frame that cleared the scrollback or in that case, are a problem for tmux (`scroll-on-clear`, on by default): it moves the whole screen into the scrollback when it is cleared from its top left corner. A clear of such lines therefore starts one column on, clears down, and then clears the first column; the lines stay that way until a lasting line is written over their first row.
- A terminal that keeps every rewrapped row on screen is not told apart from one that does not: for it the clear only empties a scrollback that held no rows of the lines. The count of rows going back up is unchanged.
- The board of `foedrum status --watch` and the one live line of `foedrum brew` are unchanged.

## Consequences
- After a narrower resize that pushes rows of the lines into the scrollback, the terminal's whole scrollback is gone, not only the copies: lasting lines serve printed before it can no longer be scrolled back to. A resize that leaves the lines their rows, and a wider one, clears nothing.
- The bound is a lower bound: until serve has printed lasting lines enough to fill the screen, a window that started with serve low on its screen may be taken for one with the lines near the top, and its scrollback is cleared when it need not be.
- No cursor move reaches a row above the screen, so counting rows better cannot remove the copy; clearing the scrollback is the only way to leave none.
- No event, schema or engine change; a Brewery has nothing to change by hand.

## Alternatives considered
- **Clear the whole screen after a narrower resize (`ESC [ 2 J`):** rejected. It does not reach the scrollback, where the copy is, and it also clears lasting lines above the lines.
- **Clear the scrollback on every resize:** rejected. A wider resize and one that leaves the lines their rows push nothing, so the history stays.
- **Tell tmux from other terminals:** rejected. `TERM` and `TMUX` say which program draws the screen, not what it does to its rows on a resize, and other terminals may do the same.
- **Query the cursor row (`ESC [ 6 n`) to clear only when rows were pushed:** rejected. The answer is asynchronous, and the redraw in a resize handler would wait for it.
