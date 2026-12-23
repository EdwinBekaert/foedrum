# 0672. `tasting-compare --escaped` tastes the defects that escaped review and keeps the score in a history

Date: 2026-12-08 · Status: Accepted · Amended by [1770](1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md) and [2046](2046-the-escaped-measure-tastes-through-the-changed-lens-and-also-measures-planted-samples.md)

## Context
A change to a lens or to the Taster's prompt was tried by hand against made-up material (the seeded change, the planted samples) and the three heads of #879. Nothing held the defects Foedrum shipped past its own review, and no score was kept over time.
Since 2026-11-28 the consultant lists on #1211 each defect it fixed by hand after the brewers and the Tasters passed it, with the commit, the file and line, and whether the brewer lacked what it needed (`context`) or had it and decided wrong (`call`). Those are escaped defects with a known place.

## Decision
- `tasting-room/escaped/` holds one folder per escaped defect case: `order.md`, `case.json` (`start`, the commit the change started from, and `head`, the head brewed before the fix) and `key.json` in the seeded key's form. Its README says how a case is added.
- `node scripts/tasting-compare.ts --escaped` brews each case's head as `--real` brews #879's, tastes it with `nip`'s Tasters as they ship, and scores the findings against the case's key by file and line, whatever lens a finding names. It is a mode of its own: not with `--real` or `--plan`.
- Each run of the set adds one line to `tasting-room/escaped/history.jsonl`: the date, the last commit that changed a lens or the Taster's prompt, the model, the setup, the defects found of all, tokens and wall time. A dry run adds to a file under `.foedrum/tmp/` instead.
- Its records are kept per commit of the lenses and the Taster's prompt, so a changed lens is tasted again, and the script refuses to run while a lens or the prompt has a change not committed, so the commit in a line names what tasted.
- It is run by hand, by the person or session that changes a lens or the Taster's prompt; the pull request shows the score before and after, and says why it dropped. No CI job, recipe step or package script starts it, and a test holds that (ADR 0057).

## Consequences
- A lens or prompt change is judged by how many of the defects that really escaped the Tasters find, and the history shows the trend.
- A run costs tokens: the history's tokens and wall time per run are the figure the model watcher needs to size its use of the set (M4's exit, an issue of its own).
- A case is a pair of commits of this repository, so it needs both in the checkout (`git fetch origin`).
- **Migration:** none; the first publish (M7) has not happened.

## Alternatives considered
- **Score by lens:** the defects were made by the brewers, not by a lens, so the key's lens is only the lens that should have caught it; the score is what the Tasters found of all.
- **Run it in CI or in the recipe:** every run spends tokens, which ADR 0057 leaves to the person who types the command.
