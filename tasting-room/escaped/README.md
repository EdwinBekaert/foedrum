# Escaped defects for the tasting comparison

Defects Foedrum shipped past its brewers and its Tasters and a person fixed by hand, which `node scripts/tasting-compare.ts --escaped` tastes ([ADR 0672](../../docs/adr/0672-tasting-compare-escaped-tastes-the-defects-that-escaped-review-and-keeps-the-score-in-a-history.md)). By hand only: it spends tokens, and no CI job or package script starts it.
The files are data: `test/unit/tasting-compare-escaped.test.ts` reads each case's files and checks them.

## One case's files

A folder per case, named for the defect or the change (it is the case's setup name in the records):

- `order.md`: the order's issue text, its title on the first line, as the brewer had it.
- `case.json`: `start`, the commit the change started from, and `head`, the head brewed before the fix. Both are commits of this repository, whole ids or prefixes, and both must be in the checkout (`git fetch origin`).
- `key.json`: the defects, in the form of `../seeded/key.json`: each one's `id`, `lens` (one of the diff lenses Foedrum ships, the one that should have caught it), `file`, `lines` (ranges in the file at `head`) and `what`. A line belongs to one defect only, and a defect's `id` is used once in the whole set.

## Adding a case

1. Take a row of the consultant's list of defects fixed by hand (#1211), the `call` ones first, or a `bug` issue tied to its pull request.
2. Make a folder with the three files above. The lines are those of the defect at `head`, before the fix.
3. Run `node scripts/tasting-compare.ts --escaped --dry-run` to check the case brews, then the unit test.

## The history

`history.jsonl` takes one JSON line per run of the set: `date`, `commit` (the last commit that changed a lens or the Taster's prompt), `model`, `setup`, `run`, `found` (the defects found of all), `defects`, `tokens` and `wallMs`. A pull request that changes a lens or the Taster's prompt shows the score before and after, and says why when it drops.
