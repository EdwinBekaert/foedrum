# 1640. Serve reminds every five minutes while the database stays busy

Date: 2026-12-07 · Status: Accepted · Amends [1623](1623-no-command-holds-the-write-lock-while-it-folds-and-serve-waits-out-a-busy-database.md) (the line serve says on each pass of a busy wait)

## Context
Serve's own write that finds the database busy says so, waits a pass and goes again (ADR 1623).
A command that never lets go of the lock makes serve say the same line each pass, about every 10 s (the pass's 5 s wait and SQLite's own 5 s busy timeout), with no end, while no batch moves.

## Decision
- **One line, then a reminder every five minutes.** The first busy write of a wait says the line of ADR 1623. A wait that lasts says `the database is busy for N minutes, …; still trying` at 5, 10, 15 minutes and on, N being the minutes waited. The count starts at the first busy answer of the write and starts again for the next write that gets one.
- **Serve never gives up.** It waits as long as the lock is held, and goes on when it lets go; a stop ends the wait, as before. Ending serve would lose the two hours again that ADR 1623 saved, and a stuck lock is for a person to see in the lines.
- **No new record.** `foedrum status` and the board show nothing of the wait, and the reminder does not name the process that holds the lock: SQLite keeps no holder record. A record for them would be a new decision.

## Consequences
- A busy database costs the terminal one line, then one line per five minutes.
- A stuck lock still holds every batch: serve's alive record is not renewed during the wait, so `foedrum status` says serve is not running after two minutes (ADR 1376).
