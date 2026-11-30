# 0457. The limits are one backstop: claude's `--max-turns`, a hung process and a wall clock

Date: 2026-11-29 · Status: Accepted · Amends [0027](0027-supervisor-lost-and-stalled-attempts.md) (the stall is a hung process, with no turn part), [0042](0042-the-claude-command-line-and-stream-contract.md) (the turns are the main thread's messages, and claude's `--max-turns` is the only turn limit) and [0175](0175-a-turn-overrun-is-retried-by-resuming-its-session-and-keeps-its-out-doc.md) (a deadline or a stall is retried by resuming its session too)

## Context
The reader of claude's stream counted a run's turns two ways: the main thread's message ids while it ran, and the result's `num_turns` once it came. The stall rule subtracted the first count at the last write from whichever count held now, and the runner failed a run whose count passed `maxTurns` after the result, while claude ran under `--max-turns` with its own count.
On 2026-11-27 the Foedrum Brewery's batch 37 (#1204) stopped a Cellarman that had committed and written its out doc: the result's `num_turns` replaced the message count, and 66 "turns without progress" appeared in ten seconds, past its `stall.turns` of 60. Five Gaugers "exceeded" 80 turns with 82 to 160 and finished in 2 or 3 turns when resumed. On 2026-11-28 batch 45 (#1180) stalled a Gauger after 452 turns without a write while it updated 124 older test files, and the stall abandoned 133 uncommitted files. Of the 15 attempts the limits stopped in batches 9 to 37, none was a session going in circles.

## Decision
- **Claude Code's `--max-turns` is the only turn limit.** Claude Code counts and stops the session and says so (`error_max_turns`, ADR 0042). The runner compares no count of its own with `maxTurns` after the result. Every default brewer's `maxTurns` is a far backstop: 300 for the brewers that write (Gauger, Cellarman, Finer, Brewmaster), at least twice the former limit for the others.
- **The stall is a hung process.** A brewer's `stall` is `{ "minutes": N }`: no line at all from claude's stream for N minutes, 30 for every default brewer. A brewer that reads, thinks or waits on a long command is never stalled. The stalled event and the `stall` command keep their `turnsWithoutProgress` field, which is 0 for a brewer's attempt.
- **One turn count.** The turns are the main thread's messages by id, before and after the result: the live line, the receipt and the facts the runner settles on read it. A result's `num_turns` adds none.
- **The deadline stays a wall clock,** 60 minutes for the brewers that write.
- **A limit stop is continued, not thrown away.** A claude stop at `--max-turns` is retried by resuming its session, as ADR 0175 has it. So is a retry of an attempt stopped at its deadline or stalled: the batch's Stuck marks that attempt `limitStopped`, and the retry resumes its session in its worktree whatever the brewer's `retryMode`, with the out doc the stopped run left kept, falling back to a fresh start when the session or its worktree is gone.

## Consequences
- A finished attempt is never thrown away for a count the runner made up; a long run of reads or edits is no longer stalled.
- Claude Code's `--max-turns` is the one place a run's turns end it, so a brewer file's `maxTurns` and a result's `num_turns` need no comparing.
- A stalled or late attempt's out doc is kept as a turn overrun's is (ADR 0175): its runner copies the out doc it left beside the settings file when the stop ends it, and the retry puts the copy back in a worktree that lost it, so the session finds its out doc. A copy that cannot be made changes nothing about how the attempt ended.
- Detecting a session that really goes in circles is a separate idea, kept in M999 (#1215).
- **Migration:** none until the first publish (M7): a brewer file with `stall.turns` is refused.

## Alternatives considered
- **Keep a turn stall with a fixed count:** it judged a count that differed between the stream and the result and stopped sessions that were working.
- **Retry a limit stop at once:** a stalled or late attempt sticks the batch for a person's retry, as before; only what the retry does changes.
