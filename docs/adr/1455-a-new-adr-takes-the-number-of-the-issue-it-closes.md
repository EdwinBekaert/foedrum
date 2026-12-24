# 1455. A new ADR takes the number of the issue it closes

Date: 2026-12-05 · Status: Accepted · Amends [0546](0546-npm-run-check-refuses-two-adr-records-with-one-number.md) (how a new record is numbered, and what a clash asks for) and [0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md) (what a sub-issue's body says) · Amended by [0847](0847-a-lens-is-a-candidate-to-step-down-when-real-and-seeded-work-agree.md) and [1982](1982-a-pilot-s-panel-decides-with-a-person-what-follows-each-finding.md)

## Context
Every new record took "the next free number" from `main`.
Up to seven Brewery batches and the hand sessions write records side by side, each reading only its own base, so two pull requests often took one number.
[ADR 0546](0546-npm-run-check-refuses-two-adr-records-with-one-number.md) made `npm run check` refuse the clash, and the batch then went back for a round that only renumbered.
On 2026-12-05, #118 (pull request #1438) renumbered its record from 0547 to 0551, then to 0552, then to 0557, and each number was taken by a pull request merged meanwhile; the consultant reserved numbers for hand sessions by hand.

## Decision
- A new record's id is the number of the issue its change closes, fixed when the issue is filed: `docs/adr/<issue>-<slug>.md`, titled `# <issue>. <title>` and cited as `ADR <issue>`.
  A second record in the same change takes a letter: `<issue>b`, then `c`.
- A Brewery sub-order has no issue of its own in the target repository.
  Its records take the number of the issue its order's batch brews and a letter by the sub-order's place in the plan: `1385a` for the first sub-order of the order that claims #1385.
  A Brewery order that claims no target issue gives its own Brewery issue number, as that is the issue its batch brews: `0007a` for the first sub-order of Brewery order 7.
  The number is padded to four digits, the shortest id the guard reads.
- The driver writes that id on one line of each sub-issue's body, `- ADR id <id>: a new record of this sub-order is docs/adr/<id>-<slug>.md, titled # <id>. <title> (ADR 1455)`, so the sub-order's brewers read it with the rest of their order (`bodyOf`, `src/engine/plan-issues.ts`).
  A sub-order past the 26th has no letter left, and its body names no id.
- `scripts/check-adr-numbers.ts` and `scripts/adr-index/core.ts` read an id as four digits or more and an optional lower-case letter (`0526`, `1452`, `1452b`, `10000`), in file names, titles, links and the index's rows, and sort ids by their number, so `1452` comes before `1452b` and `10000` after both.
  Two files with one id still fail, naming both.
- Records 0001 to 0558 keep their numbers.
  New ids start above every old one, as every issue still open is numbered above 1000.
- The rule is in `docs/adr/README.md` and `CONTRIBUTING.md`, which no longer ask a clash to be renumbered; the lines under `.claude/` and `CLAUDE.md` are the consultant's to change.
  No file under `defaults/brewers/` says how a record is numbered.

## Consequences
- Two parallel pull requests never take one id, since two issues never share a number, and no batch goes back for a round that only renumbers.
- Nobody reserves numbers for hand sessions.
- A change with no issue has no id of its own; it needs an issue before its record.
- A sub-order whose repository is not the claimed issue's, or a sub-order of a Brewery order, takes a number that may be another issue's in its repository; the letter keeps it apart from a record named by that issue alone.
  Two Breweries that share a target repository can still give one id to sub-orders of two Brewery orders with one number; the guard names that clash.
- The folder no longer lists records in the order they were written; the index's table lists them by id.
- Existing Brewery: nothing by hand.

## Alternatives considered
- **Keep the next free number, renumber on a clash:** what ADR 0546 left, and the 2026-12-05 rounds show its cost.
- **A number reserved per batch:** needs a place every batch reads and writes before it takes the number; the issue number is such a place already.
- **The sub-order's own Brewery issue number, with no letter:** a Brewery's issues are numbered in another repository than the records, so the number can be a target issue's and clash with the record of the pull request that closes it. A lettered id never clashes with a record named by an issue alone.
