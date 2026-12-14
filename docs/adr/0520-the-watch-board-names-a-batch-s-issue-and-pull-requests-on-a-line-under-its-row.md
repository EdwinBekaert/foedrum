# 0520. The watch board names a batch's issue and pull requests on a line under its row

Date: 2026-12-03 · Status: Accepted · Amends [0475](0475-the-watch-board-leads-with-the-brewery-issue-s-number-and-puts-a-batch-s-message-on-a-line-under-its-row.md) (the board shows no target issue beside a Brewery issue's number) · Amended by [0553](0553-the-watch-board-names-a-sub-order-s-parent-and-puts-pull-requests-on-a-line-of-their-own.md)

## Context
[ADR 0475](0475-the-watch-board-leads-with-the-brewery-issue-s-number-and-puts-a-batch-s-message-on-a-line-under-its-row.md) led each row of `foedrum status --watch` with the Brewery issue's number and showed no target issue beside it, so the board's rows stayed short.
On 2026-12-03 the maintainer watched nine batches and could not tell from the board which issue a row built, nor which pull request to open, without `foedrum status` or the Brewery issue.

## Decision
- **Under each row comes first a line that names the issue the batch builds and its pull requests**, indented by two spaces as the other lines under a row: `  foedrum#1315  PR #1340`. Then the message line, then the running attempts' lines, as ADR 0475 has them.
- **The issue** is the claimed issue as `foedrum status` names it, by the repository's alias when the batch id has one (`foedrum#1315`), else `owner/name#n`. It is left out where the row already names the order: a batch with no Brewery issue, and a batch whose order is a Brewery issue.
- **The pull requests** are the batch's on tap, in the order they opened, else the one its ledger opened (`openedPullRequest`), so a batch a review sent back still names it: `PR #<n>` in the issue's own repository, `PR owner/name#n` in another.
- **A pause goes on a line of its own**, after the message line, `  paused by ann: lunch`, no longer joined to a Stuck reason with `; `: a long reason, cut at the terminal's width, cut the pause off with it.
- With neither an issue nor a pull request, there is no first line. When the board is too tall, the line goes with the message and attempts' lines, before any row.

## Consequences
- A person reads on the board which issue a row builds and which pull request to open.
- A batch takes one more line of the board's height; a short terminal drops it first, as it does the other lines under a row.
- Code: `issueLine` in `src/cli/status-watch.ts`; `boardRow`'s `paused` in `src/cli/status.ts`.
- By hand in an existing Brewery: nothing.
