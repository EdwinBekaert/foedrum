# 2082. A unit test reads every decision record through the ADR index

Date: 2026-12-22 · Status: Accepted · Amends [0546](0546-npm-run-check-refuses-two-adr-records-with-one-number.md) (a unit test reads the records' text too, so more than a milestone's last call reads it, and green can stop a number clash)

## Context
The ADR index refuses the whole folder for one record it cannot read.
Only a milestone's last call ran it over `docs/adr/`, so three records it refused reached `main` and stayed there (#2082).
[ADR 0546](0546-npm-run-check-refuses-two-adr-records-with-one-number.md) gave `npm run check` a guard that reads the file names only, and kept `node scripts/adr-index.ts --check` out of it: that command also fails on a README table and back links that lag, as they do on every pull request that adds a record.

## Decision
- `test/unit/adr-folder.test.ts` gives the `run` of `scripts/adr-index.ts` the records as they are in the repository, with `--check`, and fails on any problem it names.
- It ignores what differs: the README table and the back links stay a last-call job.
- The index skips a file whose name is no record's, so `test/unit/adr-folder-names.test.ts` fails on such a Markdown file in `docs/adr/`, `README.md` apart.

## Consequences
- A record the index refuses, such as one with no `Date: … · Status: …` line, a title with another number than its file name, a link to a number with no record or a number another record has, fails the test.
- A change under `docs/adr/` reaches the test, so `npm run check` runs it, and so do green's closest tests in Foedrum's own Brewery (`node scripts/test-changed.ts`).
  CI runs it with every other test.
- The push gate runs no tests, so it does not run this one, and `scripts/check-adr-numbers.ts` stays the guard for a number clash there.
- Existing Brewery: nothing by hand.

## Alternatives considered
- **`node scripts/adr-index.ts --check` in `npm run check`:** fails on every pull request that adds a record, as ADR 0546 found.
- **The guard `scripts/check-adr-numbers.ts` reads the records' text too:** the push gate would run it, but green does not run `npm run check`, so green would not.
