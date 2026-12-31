# 2425. An order's approval is checked where its text is read

Date: 2026-12-31 · Status: Accepted · Amends [0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md) (closes the gap it left between the driver's check and the plan's read of the body), [1192f](1192f-a-proof-whose-source-issue-changed-asks-the-engineer-to-continue-or-skip.md) (so does the plan of a proof, for its source's issue), [1727](1727-a-claimed-issue-s-text-is-scanned-for-secrets-before-any-brewer-reads-it.md) (no edit made after the scan reaches the attempt either), [1729](1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md) (the gate reads the parts again also when the sanitizer changed none), [0071](0071-the-openpullrequest-action-two-effects-of-the-batch.md) (a claimed issue's pull request takes the title that was approved), [0088](0088-out-doc-text-that-looks-like-a-secret-is-left-out-of-the-pull-request-and-the-status-comment.md) (an order's title is read for secrets too before a pull request takes it) and [1211c](1211c-the-barkeeper-has-the-last-word-on-ready-to-merge-and-reviews-run-when-asked.md) (a review reads a claimed issue's text only as it was approved)

## Context
A claimed issue's author, who is often outside `users`, can edit it at any time.
[ADR 0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md) checks its approval before an attempt starts, and accepted that an edit made in the seconds between that check and the plan's read of the body reaches one attempt.

[ADR 1729](1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md) then put the sanitizer between the two, a `claude` run with a deadline of 10 minutes, so the seconds became up to 10 minutes and no record said so.
An edit made while it ran was read again only when the sanitizer had changed something.
When it had not, the attempt started, and its brewer read the live body: text that nobody approved, no scan read and no sanitizer cleaned ([#2425](https://github.com/EdwinBekaert/foedrum/issues/2425)).
The batch's public claim marks tell the author when to edit.

The title has the same gap: the pull request takes it when it opens, which can be days after the check when the batch waits for an evaluation.
It also has one of its own: [ADR 0088](0088-out-doc-text-that-looks-like-a-secret-is-left-out-of-the-pull-request-and-the-status-comment.md) left it unread for secrets, as text a person wrote, so a token in the title of a private Brewery issue could become public.

A review session reads the issue too, whenever a person or the Barkeeper asks for one, and nothing checked its approval there.

## Decision
- **The plan of an attempt checks the approval after it read the body** (`textOf`, `src/brewers/attempt-input-texts.ts`), with the driver's own order check (`createOrderCheck`).
  The check comes after the read, so an edit the text holds is one the check sees.
  It asks about the title and the body alone: a comment the approval does not cover is left out by itself ([ADR 0373](0373-a-label-approved-order-s-brewers-read-every-comment-made-before-its-approval.md)).
- **A change fails the plan**, so no brewer starts: `the input "order" was not read: the issue changed after it was approved, before the brewer read it`.
  It is not retried by itself; the batch goes Stuck, and the attempt a person's retry schedules asks the question of ADR 0368.
- **A prove attempt's plan checks its source's issue the same way**, up to the later of the source's approval and the one a person's continue gave that proof.
  A proof refused here asks nobody and leaves no batch Stuck: like every prove attempt that fails for good, its rule goes to its next source, or the list is asked without it.
- **The gate reads the parts again after every sanitizer run.** With nothing to edit, every part the sanitizer was given must be as it was, its text and its time.
  Else the gate fails, no attempt is spent, nothing is recorded as checked, and the order check asks the engineer at the next tick.
- **A claimed issue's pull request takes the title its approval approved** (`githubOrderTitle`, `src/github/order-activity.ts`): the one before the first `renamed` event the approval does not cover, or the one it has now when there is none.
  A claimed pull request's titles are compared with the moment it was ordered, as its changes are ([ADR 2268](2268-a-pull-request-serve-ordered-is-compared-with-its-order-and-a-proven-bump-s-text-is-not-checked.md)).
  It is no question, since the change is brewed already and the approved title is known.
- **A title that looks like a secret is not posted**, of a claimed issue or a Brewery's: the order's reference stands in its place, or `Brewed by Foedrum` when the pull request closes no issue (`pullRequestText`, `src/engine/pull-request.ts`).
- **A review reads a claimed issue's text only as it was approved** (`reviewedIssue`, `src/engine/reviewed-issue.ts`): it asks the order check after it read the body, as the plan does.
  When the title or the body changed, a line that says so stands in place of the text and the review goes on.
  Failing it would leave the pull request without any review for good, since a batch on tap asks the engineer nothing about its issue.
  When the check cannot read the issue, the review fails with that reason.

## Consequences
- The gap of ADR 0368 is closed for the body and the title, however long the gates run.
- The gate's own read stays useful beside the plan's check: it catches the edit made in the long part of the window without spending an attempt, and asks at once.
- An issue or a comment deleted while the sanitizer runs also fails the gate once; the next tick runs the sanitizer again on what is left.
- **Cost.** A fresh attempt that reads a claimed order's body makes the order check's reads once more: one point of the GraphQL limit, and conditional requests that answer 304 when nothing changed.
  A sanitizer run with nothing to edit costs one more read of the parts, a pull request that opens one conditional read of the events, and a review of a claimed issue's pull request the order check's reads.
- An existing Brewery need change nothing by hand.

## Alternatives considered
- **Hand the brewer the text the gate read.** It would need no second check, but the gate and the plan are apart, and the text would have to be kept outside the event log between them.
- **Run the order check again after the sanitizer, and leave the plan alone.** The window would be seconds again, not closed.
- **Give the review the approved text of an edited issue.** GitHub keeps the edits of a body, but Foedrum reads only who made them and when, and the diff and the pull request's own text say what the change is.
- **Refuse a changed title too.** The effect would be tried again at every tick until the step's deadline, for a rename that touches no code.
