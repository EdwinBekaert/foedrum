# 1676. A command shows a moving mark on standard error while it reads and folds the store

Date: 2026-12-09 · Status: Accepted

## Context
Every command that reads or changes the Brewery first reads every stored event and folds them, as `foedrum stuck` does on the maintainer's Brewery (33,296 events on 2026-12-09): about 28–40 s, with nothing on the terminal.
A command that works looks the same as one that hangs, and the maintainer asked for a loading symbol.
`foedrum brew` and `foedrum serve` already draw a moving mark on a terminal (the live line, `src/cli/live-line.ts`).

## Decision
- **The live line's mark, on standard error.** `waitMark` (`src/cli/wait-mark.ts`) draws the live line with no batch and the words `reading the Brewery…` for the length of one call and clears it before it returns, also when the call throws. Standard error, not standard output, so nothing a command prints changes; the live line's gate holds (a TTY, `TERM` not `dumb`, `CI` unset), so a pipe or a script sees nothing.
- **Where it is drawn.** `readBrewery` and `foedrum resume` read and fold under it, `writeBrewery` has the command log fold the store under it before the command's own work, `foedrum status --watch` reads its first board under it, and `foedrum lauter` its read of the batch. Each clears it before it answers. `brew`'s own folds, `serve` and the later boards of a watch, which fold a few events, are not marked.
- **The read and the fold hand the event loop back.** A timer turns the mark only when the loop turns. `foldStore` (`src/engine/fold-slices.ts`) reads the events a slice of `SLICE` (100) at a time (`eventsAfter` takes a limit), folds each and lets the loop turn. It passes one set of the copied maps to every call of `fold`, so the maps are copied once for the whole read: a fold in slices that began each slice with a fresh set copied them once for each slice, and the review of the first version measured the fold of a 34,630-event store going from 1.33–1.41 s to 2.0–2.3 s. The fold names a refused event by its position in the whole log. The fold itself is not made faster here.
- **A stop signal clears the mark.** A listener for a stop signal replaces the default end of the process, so Ctrl+C would leave the mark on the screen. `clearedOnStop` listens for `SIGINT`, `SIGTERM`, `SIGHUP` and `SIGBREAK` while a call runs, clears the line and ends the process with exit code 130; with no terminal it listens for nothing.

## Consequences
- On a terminal a command against a large store shows a moving mark until its result appears; off one its output is byte for byte as before.
- A signal that arrives during a slice is heard at the next turn of the loop, a few milliseconds later.
- The read and fold of a large store cost a little more than one call: the slices, their reads and the turns of the loop.

## Alternatives considered
- **A fold on another thread:** the whole state would be copied back to the main thread, which is the cost the fold was meant to leave.
- **Slices by time, about every 50 ms:** the fold would need a clock it does not otherwise have, and a test could not tell a store that hands the loop back from one that does not without waiting on it.
- **A mark that stands still:** the terminal then shows a frame that never moves, which looks as much like a hang as nothing.
