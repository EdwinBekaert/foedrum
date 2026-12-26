# Escaped defects for the tasting comparison

Defects Foedrum's brewers and Tasters passed, which `node scripts/tasting-compare.ts --escaped` tastes ([ADR 0672](../../docs/adr/0672-tasting-compare-escaped-tastes-the-defects-that-escaped-review-and-keeps-the-score-in-a-history.md)): ones a person fixed by hand, and ones a review after the pull request found. By hand only: it spends tokens, and no CI job or package script starts it.
The files are data: `test/unit/tasting-compare-escaped.test.ts` reads each case's files and checks them.

## One case's files

A folder per case, named for the defect or the change. The name is the case's setup name in the records, but by hand the cases of one change (the same `start` and `head`) are tasted once, recorded under the name of the first of those chosen:

- `order.md`: the order's issue text, its title on the first line, as the brewer had it.
- `case.json`: `start`, the commit the change started from, and `head`, the head brewed before the fix. Both are commits of this repository, whole ids or prefixes, and both must be in the checkout (`git fetch origin`).
- `key.json`: the defects, in the form of `../seeded/key.json`: each one's `id`, `lens` (one of the diff lenses Foedrum ships, the one that should have caught it), `file`, `lines` (ranges in the file at `head`), `what` and `severity` (`blocker`, `major` or `minor`: a finding of a lower one does not find it). A key may also list `noFinding`, each a `file` and `lines` that must get no finding. A line belongs to one defect only, and a defect's `id` is used once in the whole set.

## Adding a case

1. Take a row of the consultant's list of defects fixed by hand (#1211), the `call` ones first, a `bug` issue tied to its pull request, or a submitted review of a pull request's head that sent it back (its body and line comments are the key).
2. Make a folder with the three files above. The lines are those of the defect at `head`, before the fix; a finding whose lines cannot be placed at `head` is left out of the key and named here.
3. Run `node scripts/tasting-compare.ts --escaped --dry-run` to check the case brews, then the unit test.

## Scoring a change

Score a lens, Taster prompt or model change on this set with `--runs 3 or more` (`--runs 3` is the default): the same defect is found in one run and missed in the next, so one run cannot tell two texts apart. Run the set several times per text and compare the totals in `history.jsonl`.

## The history

`history.jsonl` takes one JSON line per run of the set: `date`, `commit` (the last commit that changed a lens or the Taster's prompt), `model`, `effort` (`shipped` when each Taster ran at its own), `claudeVersion`, `setup`, `run`, `found` (the defects found of all), `defects`, `foundIds` (their ids), `others` (the findings on no known defect), `tokens` and `wallMs`. The first lines, the runs of 25 December made with a changed copy of the script ([the measurement](../../docs/design/claude-5-6.md)), are marked `"script": "changed"` and have no `commit`, `foundIds`, `others`, `tokens` or `wallMs`. A pull request that changes a lens or the Taster's prompt shows the score before and after, and says why when it drops.

## The eight cases of the #1748 measurement

Eight cases came from the measurement of the lens change of #1748 (pull request #1762) on 11 December: four heads a review after the pull request sent back (#1737, #1740, #1744, #1745) and four merged heads in which a re-review of 10 December found defects (#1625, #1634, #1655, #1664). Each is a folder named for its pull request.

The measurement's counts are the baseline for these cases, from one run in which one Taster did all four lenses per head: the old lens text found 16 of 38 known findings (6 of 11 major or medium), the new text 17 of 38 (4 of 11 major or medium). Four major or medium findings were missed by both texts. A second run on those four, one lens per Taster as tasting runs, found 2 with the new text alone (#1655's, and #1625's as minor) and 2 others with the new text plus "how to prove it" lines (#1634 by the audit, #1664 by the dating).

What the keys hold differs from the 38 of the measurement, so a run's `defects` is not 38:

- Each key holds one defect for each finding it places at its `head`, 35 in all. #1737's finding about the engine's inputs is two defects, one on its decision record and one on the comment of `src/brewers/attempt-plans.ts:299`. A finding about several files is one defect on one file, as #1744's help text (`src/cli/run.ts`; the answer hint of `src/cli/commands.ts` is not placed) and #1625's minor items (placed on ADR 1612's status line).
- #1655's finding of a step that chooses proposals inside a parallel group was a key that was wrong: the loader already refuses it at that head (`ungrouped`, `src/engine/recipe-files.ts:1079`), so it is not in the key.
- #1634's test gaps and #1744's notes marked "not for this PR" are not in the keys: no line at `head` is named for them.
- The `order.md` of each of the eight is the text the measurement of 11 December gave its Tasters: the issue, and for a sub-order its sub-order issue, plan entry and parent order, with no requirement taken from a finding.
