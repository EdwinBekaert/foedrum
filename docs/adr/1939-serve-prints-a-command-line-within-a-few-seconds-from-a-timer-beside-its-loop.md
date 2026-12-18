# 1939. Serve prints a command line within a few seconds, from a timer beside its loop

Date: 2026-12-18 · Status: Accepted · Amends [1680](1680-foedrum-serve-prints-a-lasting-line-for-each-command-a-person-types.md) (when a command's line is printed)

## Context
Serve read the events of the commands only at the end of a loop pass, after the polls and the tick.
A pass that takes minutes put the line minutes after the command took effect: a consultant's `foedrum approve` took effect at once, and serve said so 2 min 11 s later.
The maintainer could not tell whether the command had landed.

## Decision
- Serve reads the events of the commands every 2 s by the timer beside its loop (the one that renews the heartbeat), also while a poll or a tick runs, and prints their lines.
- The timer and the end of the pass read with one cursor, events before state as before, so each line is printed once, in the order the commands were typed.
- A read that fails leaves the cursor where it was: the next read says what it missed.
- The lines found from states and the cleanup lines stay at the end of the pass.
- A serve whose shell has no timer reads at the end of the pass only.

## Consequences
- A command typed while serve runs shows its line in the terminal and in the day's log within a few seconds, not within one pass.
- A command is read from the store as before: the lines say what the command wrote, not what a tick then did with it.
