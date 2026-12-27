# 2370. `foedrum approve --blocked-by` signs off a plan that waits for issues

Date: 2026-12-27 · Status: Accepted · Amends [0281](0281-foedrum-approve-signs-off-a-plan-by-its-hash-and-puts-the-batch-on-tap.md) (`approve` may name the issues the plan's sub-orders wait for, and `batch.approved` records them), [0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md) (every issue the approval opens is also linked to each of them before `order.decomposed`), [1660](1660-a-sub-order-waits-on-the-blocked-by-links-of-its-brewery-issue.md) (the intake reads the links of a sub-order of such a plan though its listing counts none) and [0156](0156-a-claimed-order-is-routed-by-its-brewery-issue-s-recipe-label.md) (the intake also lists the Brewery's issues while a plan waits)

## Context

An approval opens a plan's sub-orders at once, and the intake starts each one as soon as nothing holds it.
A plan made ahead and built later is held by a "blocked by" link on each sub-order, but a sub-order exists only after the approval, so a link added by hand can come too late.
The order cannot be paused meanwhile: it is on tap once approved.

## Decision

- **`foedrum approve <issue> --blocked-by <issue>`**, given once or more, names `#<n>` of the Brewery or `<alias>#<n>` of a repository foedrum.jsonc names, at most 20 issues.
- **Each named issue is read on GitHub before anything is recorded.**
  One that does not exist, cannot be read, is closed, is a pull request, is the order itself or is in a repository foedrum.jsonc does not name refuses the whole command, saying which and why.
  An approval that opens no sub-order (a human gate, a pilot's scope, a sub-order's own plan) refuses the option.
- **`batch.approved` records them** as `blockedBy`, left out without the option, so an approval recorded without it replays as before.
- **Foedrum links every issue the approval opens** as "blocked by" each of them, a person's entry and a sub-order that waits for another included, through the ledger with the plan's own links and before `order.decomposed`.
  An issue closed by the time of the link gets the link all the same, and one deleted by then gets none.
  An existing link is found by repository and number.
- **The intake's own rule then holds the sub-orders** ([ADR 1660](1660-a-sub-order-waits-on-the-blocked-by-links-of-its-brewery-issue.md)): none starts while an issue it is blocked by is open.
  The intake reads the links of such a sub-order live before it starts it, since its listing of the Brewery may be older than the link the driver's tick added.
- **What the plan waits for is said** by `foedrum status`, the order's status comment and the plan comment, as `waits for <alias>#<n>` or `waits for #<n>`, until a sub-order starts.
  An issue stops being named sooner when it was closed or deleted as its link was made, or once no open sub-order of the plan has an open link to it: it closed, a person took its links off, or every sub-order closed.
  Only a sub-order decomposed before the intake listed the Brewery counts, and nothing is recorded while that listing fails.
  The intake records that in the ledger, since the comments are made from the log alone; `foedrum status` without `--watch` also reads each named issue as it runs.
- **A person frees the plan** by taking the links off on GitHub, and Foedrum puts none back.

## Consequences

- An issue that is opened again after the ledger has it as no longer waited for holds the sub-orders by its links, and no status names it.
- A link GitHub refuses is a failed effect, which leaves the order undecomposed until the link can be added.
- The intake lists the Brewery's issues while a plan waits, also with no free capacity.
- An existing Brewery need do nothing: the event log, foedrum.jsonc and the Brewery's labels stay as they are.

## Alternatives considered

- **Pause the order until the issue closes.** An approved order is on tap and cannot be paused, and `foedrum continue --all` lifts every pause.
- **Open the sub-orders only once the issue closes.** The sub-issues would not be there to read, and Foedrum would need its own wait beside GitHub's links.
- **Hold them by the recorded approval alone, with no links.** A person could not see on an issue what it waits for, nor free it on GitHub.
