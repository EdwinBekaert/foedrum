The status comment and the watch board read plainly
## Today

Found on Brewery issues #26, #27 and #28 and in `foedrum status --watch` on 2026-11-19 (frictions 8, 9, 13, 14, 16, 24).

- **A failed check names every line with its whole path:** `❌ green: attempt 1 failed: 36 changed lines no test runs: scripts/tasting-compare/harness.ts:158, scripts/tasting-compare/harness.ts:159, …`. It names ten and counts the rest (`uncoveredReason`, `MOST_NAMED`, `src/checks/uncovered.ts:102-114`), and the status comment cuts the line. The line under it, `outside every code area: docs/adr/…`, reads as part of the failure, though ADR 0274 (`:65`) says such files never fail the check (`coverageLines`, `src/engine/status-comment.ts:983-1000`).
- **A Stuck batch** says `green used its 1 attempt; the last: …` while green ran twice (`src/engine/status-comment.ts:293`: the count is the current round's attempts, `roundAttempts`, `src/engine/decide.ts:898`), says nothing of the checks that passed, and its `Next:` line (`:768`, `moving` at `:739`) lists the options as bare words, `retry, skip, recipe, rewind, cancel`, when the batch is called by its issue number (`optionOffered`, `:173`).
- **`2 handover lines: foedrum handover 27`** does not say what a handover is (fixed by docs/design/humans/github.md:5-6 and ADR 0340:43).
- **A raw timestamp:** `waits for its checks on df73a48c since 2026-11-19T13:11:21.291Z` (`:564`), which ADR 0386 (`:41`) left out of its UTC-minute rule.
- **The watch board** starts each row with the batch's age (`203m 11s`, read as time worked though nothing had run) and its ids (`src/cli/status-watch.ts:44-56`; ADR 0179, ADR 0188), so on a 68-column terminal the step and the reason were cut.

## What to build

- [ ] A failed check's reason names each file once with its line ranges: `36 changed lines no test runs, all in scripts/tasting-compare/harness.ts: lines 158–159, 249–256, …`.
- [ ] The status comment says under a failed check what happens next, from the route the engine took (a round back to the named step, or Stuck), not from the check's stored reason; and it shows the "outside every code area" files as information under their own words, not as part of the failure.
- [ ] A Stuck batch's message says how many times the step ran in all, which checks passed, and each option with its full command and what it does.
- [ ] The handover line says what it is: `2 notes the brewers left (proposals, not used by this batch): read them with foedrum handover 27`.
- [ ] Times in the status comment are in ADR 0386's UTC minute, `since 2026-11-19 13:11 UTC`, with no relative part, so the comment is not edited every minute; the terminal (`foedrum status`, the board) adds the relative part, `(4 min)`.
- [ ] The watch board leads with the step and what it waits for, and the batch's age says it is an age.
- [ ] A new ADR, number 0428, amends ADR 0340 and ADR 0386, and the board's ADR 0179 and ADR 0188 where it changes them.

**Compatibility:** none before the first publish (M7): change a format, field or name everywhere at once, with no optional field, alias or fallback kept for data written before it.

Size: about 880 lines with tests and review rounds, from the code read on 2026-11-19 (about 195 lines of code). The totals and the engine's receipts are a separate issue. Blocked by serve's lasting lines, which share `src/cli/serve.ts`.
