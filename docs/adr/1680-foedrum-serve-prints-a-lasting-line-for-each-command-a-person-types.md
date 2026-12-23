# 1680. `foedrum serve` prints a lasting line for each command a person types

Date: 2026-12-09 · Status: Accepted · Amends [0434](0434-foedrum-serve-prints-a-lasting-line-for-what-a-person-must-know.md) (what its lasting lines are found from) · Amended by [1873](1873-as-names-who-typed-a-command-for-the-user-and-by-records-it.md) and [1939](1939-serve-prints-a-command-line-within-a-few-seconds-from-a-timer-beside-its-loop.md)

## Context
A person's command is an event in the store, and serve folds it on its next tick, but serve printed no line for it.
A person who typed `foedrum rewind`, `approve` or `answer` while serve ran saw nothing in serve's output or in its log until a step ended, minutes later, and a second person watching the log could not tell whether the command had landed.
The lines of ADR 0434 are found by comparing two folded states, which cannot say who did something, from where, or what note came with it.

## Decision
- Serve prints one lasting line for each command a person types, found from the events the command wrote, not from a comparison of states.
  A line names the batch as the other lines do, what was done, and `by <person> via <surface>` as the event holds them, for example `#254 (foedrum#1667) rewound to gauge by edwin via terminal: "<note>"`.
  Like every lasting line, it is also appended to the day's serve log (ADR 1666).
- Each tick reads the events after a cursor, then the state, and prints the command lines before the lines found from states.
  The cursor starts at the store's last event id once the driver is wired, so the history before this serve's start prints nothing.
- A command that writes several events is said once, by the event that tells what it did: an answer to the questions of a step by the batch's resume, with its count of answers, and a recipe a person chose by its choice.
- An event no person caused (serve's own, the engine's, a brewer's, a recipe a label or the router chose) prints nothing.
- A note, a reason and an answer's text pass through the one-line cut of a Stuck sentence (120 characters, never inside a character outside the BMP), then through serve's printable filter.
- The words are one switch over every event type, with a `never` check: a new event type is a compile error until it gets a case that says a line or says that it has none.
  A test lists each event type a person causes (one whose schema takes `by` and `via`) and fails until it has a line.

## Consequences
- A command typed while serve runs shows its line in the terminal and in the day's log within one tick.
- A command typed before serve's start, or between the start of the process and the moment the driver is wired, prints no line.
