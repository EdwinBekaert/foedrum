# 2107b. The Decisions section names who typed each entry, as the event recorded it

Date: 2026-12-22 · Status: Accepted · Amends [0497](0497-public-text-names-the-github-login-of-who-answered-never-the-terminal-user-name.md) and [0509](0509-every-line-that-names-who-did-something-names-the-github-login-never-the-terminal-user-name.md) (the status comment's Decisions section names the recorded `by`, not the GitHub login), [0492](0492-an-out-doc-s-keys-are-the-ones-its-prompt-gives-never-those-of-the-repository-it-works-on.md) (the out doc contract without the commit lines is held to 1,800 characters, not 1,600), [1832](1832-a-person-s-answer-and-rewind-notes-travel-with-the-batch-as-decisions.md) (the fold keeps answers and rewinds with no note too, each entry with who typed it and how it came), [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md), [0349](0349-a-group-s-round-back-carries-every-finding-of-the-round.md) and [0191](0191-the-step-a-findings-route-goes-back-to-records-a-disposition-for-each-finding.md) (a finding that names a doc goes to the docs step or is listed for it, and the route's brewer answers none of those), [0971](0971-a-documentation-step-at-the-end-of-the-build-writes-the-docs-the-change-made-stale.md) (a findings round can send the batch to the docs step, and findings left to it keep it from being skipped), [0064](0064-test-first-recipes-when-onblocked-and-a-red-proof-required.md) (a round of docs findings runs a docs step the batch skipped, and does not make it Stuck), [0221](0221-foedrum-lenses-reports-each-lens-s-findings-their-ends-and-its-tokens.md) (`step.finished` keeps the findings of a Taster that approves with one about a doc too, not only those of a round blocked by findings)

## Context
[ADR 2107](2107-a-person-s-answers-are-the-batch-s-decisions-and-a-round-of-docs-findings-goes-to-the-docs-step.md) keeps a person's answers as decisions, lists them on the status comment and sends a round of docs findings to the docs step.
It does not say which name the status comment gives an entry, or that the out doc contract's limit moved, and its status line names none of the records above whose rules it changes.

[ADR 0497](0497-public-text-names-the-github-login-of-who-answered-never-the-terminal-user-name.md) and [ADR 0509](0509-every-line-that-names-who-did-something-names-the-github-login-never-the-terminal-user-name.md) have every line of the status comment that names who did something give the GitHub login gh uses.
That login is the driver's, so every entry would read alike whoever typed it, a person who answered with `--as <name>` included.

## Decision
- **The Decisions section names the recorded `by`**, `as <name>` included, escaped as any text on the comment is.
  Every other line of the status comment, the plan comment and the Brewery issue's comments stays as ADR 0509 has it.
- **The out doc contract is held to 1,800 characters**, with the commit lines or without them, to make room for the rule that a question names what it is about.

## Consequences
- A terminal records the computer's user name as `by`, which is often a person's name, so the Brewery issue shows it to everyone who reads that issue.
  An answer given in a comment records a GitHub login.
- Nothing by hand in an existing Brewery.
  The answers are folded from events it already holds, so the status comment of a batch that has not ended gets the section with what was answered before the upgrade too.

## Alternatives considered
- **Name the GitHub login, as the other lines do.** It would not tell two people, or a person and whoever answered for them with `--as`, apart.
