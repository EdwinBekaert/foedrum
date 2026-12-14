# 1816. A Brett attempt's line names the engine's test runs, and its unmutated runs are recorded

Date: 2026-12-12 · Status: Accepted · Amends [0436](0436-the-engine-s-own-work-gets-receipts-and-the-receipts-end-with-the-batch-s-total.md) (the engine's own work in a receipt) and [0313](0313-the-engine-runs-brett-s-mutants-in-scratch-trees-against-a-fresh-baseline.md) (what the step's end records)

## Context
Serve's line for a step names the brewer's own run: `#324 mutants #1 succeeded (12s, 6 input, 1,658 output tokens)`.
The engine's work in the same attempt was not in it: its mutant runs took 294, 91 and 46 seconds, and the unmutated run of each set of test files, one more scratch tree with its setup and tests, was recorded nowhere. The step took 12.7 minutes.
The receipts and `foedrum status` read the same way, so a step whose time is the engine's looked fast, and on 12 December this hid for a day that a mutant tree's setup took up to 178 seconds.

## Decision
- **The unmutated runs are recorded.** A Brett attempt's `step.finished` has `baselines`: one record, its `durationMs`, for each unmutated run the engine started, in the order they ran, at most five (a round holds at most that many mutants). A run that did not run still took its time, and a throw while judging keeps what ran. None when no run started.
- **The engine's time in a Brett attempt is its test runs:** each baseline, and each mutant whose run took time. A mutant that never ran and a verdict a later round kept took none.
- **Serve's line names it beside the brewer's** when the attempt ran any: `#324 mutants #1 succeeded (12s brewer, 7m 21s in 4 test runs, 6 input, 1,658 output tokens)`. An attempt with no run keeps its line.
- **The receipts and `foedrum status` hold it in the engine's time:** the attempt's `mutants` line and the batch total's `engine` figure add the baselines. The pull request's "brewed" line counts the brewers' time and is as it was.

## Consequences
- Old logs have no `baselines`: their attempts count the mutants' runs alone, as before.
- Existing Brewery: nothing to change.
