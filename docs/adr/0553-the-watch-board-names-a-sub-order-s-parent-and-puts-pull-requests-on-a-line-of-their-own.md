# 0553. The watch board names a sub-order's parent and puts pull requests on a line of their own

Date: 2026-12-05 · Status: Accepted · Amends [0520](0520-the-watch-board-names-a-batch-s-issue-and-pull-requests-on-a-line-under-its-row.md) (the issue and the pull requests share one line under a row, and a pull request in another repository is `PR owner/name#n`)

## Context
On 2026-12-05 the board showed Brewery issue #118, a sub-order of #105, which claims foedrum#1385, with only its pull request under its row, named with its owner: `  PR <owner>/foedrum#1438`.
A sub-order is a Brewery issue ([ADR 0545](0545-a-claimed-order-s-approved-plan-opens-its-sub-orders-under-its-brewery-issue.md)), so the line left out its issue and named neither its parent order nor the issue that order claims.
#1354 asked for the short form without the owner when the owner is the Brewery's (`foedrum#1315`); ADR 0520 wrote `PR owner/name#n` and the code followed it.
And `foedrum#1385` beside `PR #1340` on one line read as one word.

## Decision
- **Under a row come two lines, each only when it has something to name**: first the issue, then the pull requests, both before the message, pause and attempts' lines.
- **The issue line** is `<alias> #<n>` for a claimed batch whose Brewery issue is open, `sub-order of #<parent> | <alias> #<claimed>` for a sub-order whose order claims an issue, and `sub-order of #<parent>` for a sub-order of a Brewery order. A Brewery order has none: its row names it.
  The parent is the sub-order's `SubOrder.order` in the folded state, and the claimed issue is the latest claimed batch whose order is that Brewery issue (`claimOfOrder`, as `partOfClaimed` reads it).
- **The pull request line** is `PR <alias> #<n>` for each pull request, in the order they opened, on one line; a pull request in the batch's own repository, the Brewery's for a Brewery issue, is `PR #<n>`.
- **A repository of the Brewery's owner goes by its alias**: the batch id's, as `foedrum status` names a claimed issue, else foedrum.jsonc's, else the repository's name. A repository of another owner goes in full, `acme/app #7`. A space comes between the name and `#<n>`.
- The board reads the Brewery's `owner/name` and the aliases from foedrum.jsonc once; when it does not read, every repository goes in full.
- When the board is too tall, both lines go with the message and attempts' lines (ADR 0475); the row stays.

## Consequences
- A person reads on the board which claimed issue a sub-order builds toward, and the pull request in the short form #1354 asked for.
- A batch with an issue and a pull request takes one more line of the board's height.
- Code: `issueLine` and `boardNames` in `src/cli/status-watch.ts`; the board's `names` in `src/cli/cli-main.ts`.
- By hand in an existing Brewery: nothing.
