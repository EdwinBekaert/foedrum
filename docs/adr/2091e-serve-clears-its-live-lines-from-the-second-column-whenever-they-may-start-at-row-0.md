# 2091e. Serve clears its live lines from the second column whenever they may start at row 0

Date: 2026-12-22 · Status: Accepted · Amends [1993](1993-serve-clears-the-scrollback-when-a-narrower-window-pushes-its-live-lines-into-it.md) (which clears of the live lines start one column on)

## Context
1993 starts a clear one column on for lines that a narrower window left at row 0: after a frame that cleared the scrollback, or when they exactly fill the rows above the cursor.
Lines also reach row 0 with neither, such as those of a serve started on the window's top row.
Their next clear then started in the top left corner, and tmux's `scroll-on-clear` copied them into the scrollback.

## Decision
- **A clear starts one column on whenever the lower bound of the row the lines start on is row 0,** whatever brought them there.
- The mark 1993 keeps for lines a narrower window brought to row 0 stays, since a window that gets wider again does not move them down, though the bound then says it may have.

## Consequences
- The bound starts at row 0, so until serve has printed lasting lines enough to raise it, every clear of the lines starts one column on, those of lines that sit low included; it clears the same rows.
- No Brewery has to change anything by hand.
