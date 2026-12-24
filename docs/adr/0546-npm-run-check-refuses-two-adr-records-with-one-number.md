# 0546. `npm run check` refuses two records in `docs/adr/` with one number

Date: 2026-12-04 · Status: Accepted · Amends [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) (the steps of `npm run check`) and [0249](0249-the-push-gate-runs-no-tests.md) (the steps the push gate runs) · Amended by [1455](1455-a-new-adr-takes-the-number-of-the-issue-it-closes.md) and [2082](2082-a-unit-test-reads-every-decision-record-through-the-adr-index.md)

## Context
Batches that brew side by side each take the next free ADR number on their own base. On 2026-12-04 three of them took 0541: #1405 merged first, and the consultant renamed #1406's record to 0542 and #1408's to 0543 by hand.
`rebuild` in `scripts/adr-index/core.ts` already refuses two records with one number, but only `/brew-last-call` runs `scripts/adr-index.ts`, at a milestone's end.
Its `--check` cannot join `npm run check`: a pull request adds its record as a new file only, and the README table and the older records' back links are rebuilt at the last call, so `--check` would fail on every pull request that adds a record.

## Decision
- The rule is a function of its own, `numberClashes` in `scripts/adr-index/core.ts`: from the names in `docs/adr/` it keeps the records and reports each later file that takes the number of an earlier one, naming both, in name order. `rebuild` calls it, with the same wording.
- `scripts/check-adr-numbers.ts` lists `docs/adr/` of the working folder, prints each clash as `docs/adr/<a> and <b>: two records numbered N` and exits 1. It reads no file text and runs none of the index's other checks.
- `scripts/check.ts` runs it as the last step of `npm run check`, so the push gate (`npm run check -- --no-tests`) and CI (`npm run check -- --all`) run it too.
- Green does not run it. Green runs the repository's configured checks, which take the names `build`, `typecheck`, `lint`, `format` and `test` (`src/schemas/primitives.ts`), and none of them is `npm run check`. A batch that took a number `main` has since taken is therefore not stopped by green after its base merge. The push gate and CI stop it, and a new check name for green would be a change of the engine, which is a decision of its own.
- A brewer or person whose record clashes with a record on `main` renumbers their own record to the next free number and updates its references. The line is in `CONTRIBUTING.md`, beside the rule to take the next free number. The edits under `.claude/` are left to a person: they add the same line to `.claude/rules/hand-sessions.md`, beside the rule to merge `origin/main` before choosing a number, and the guard to the steps listed in `.claude/rules/check-and-tests.md`; until they do, those two files do not carry it. No file under `defaults/brewers` says how an ADR is numbered.

## Consequences
- Two records with one number fail `npm run check` at once, naming both files, instead of at the next last call.
- Renumbering the batch's own record is not an edit of a merged record, so [the rule against editing a merged record](../../.foedrum/house-yeast/a-new-adr-leaves-older-records-alone.md) is not broken by it.
- The README table and back links stay a last-call job: the check does not read them.

## Alternatives considered
- **`node scripts/adr-index.ts --check` in `npm run check`:** fails on every pull request that adds a record, as above.
- **A check name for green that runs the guard:** an engine change, where the order asks for a script and a prompt line.
- **A number reserved per batch:** needs a place every batch reads and writes before it takes the number, which is more than a check that names the clash.
