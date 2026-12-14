# 1570. `foedrum drop` records that a sub-order is not built and no longer keeps its order open

Date: 2026-12-06 · Status: Accepted · Amends [0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md) (a sub-order a person dropped no longer waits for a correction, and its Brewery issue is closed with a comment), [0293](0293-a-split-order-ends-once-every-sub-order-merged-and-the-engine-closes-it.md) (the order ends once every sub-order its latest breakdown keeps merged or was dropped) and [1496](1496-foedrum-merged-records-a-sub-order-s-work-merged-in-a-pull-request-no-batch-opened.md) (`foedrum merged` refuses a sub-order dropped) · Amended by [1660](1660-a-sub-order-waits-on-the-blocked-by-links-of-its-brewery-issue.md)

## Context
A split order ends once every sub-order its latest breakdown keeps merged (ADR 0293).
A sub-order the approved plan marked not ready carries `needs-refinement` and keeps its order open until a person corrects it (ADR 0285); a cancelled one keeps it open until a person orders it again or plans the order again (ADR 0293); since ADR 1496 a person can record a sub-order merged in a pull request no batch opened.
Nothing records that a person decided a sub-order is **not built**.
Brewery #136 had five sub-orders: one done by hand, three merged, and #148, not ready, which the maintainer left out because the git count is measured again first and any repeat still worth it becomes its own issue.
Its Brewery issue was closed, but #136 stayed On tap with "see to what keeps the order open (#148)" and held an open-order slot; `foedrum cancel` was refused, since the order's batch was on tap, and planning #136 again would spend a plan and its review on an order whose work was done.

## Decision
- **`foedrum drop <issue>... <reason>`** records that the sub-orders named are not built, and why.
  The reason is one argument of words, required.
  It reads no pull request: a person's decision needs none, so it has no code-host read and is terminal-only.
- **One `sub_order.dropped` event per sub-order**, with the reason, who and from where (`by`, `via`) and when, issued through the command log as every terminal command is.
  It belongs to its order's latest batch when it is recorded (`batchId`), as `sub_order.merged` does (ADR 1496): the state branch files it there and rack's archive forgets it with that batch.
- **decide refuses the whole command, and records nothing for any sub-order, when one is refused**, with why and the line to type: no reason, or one of white space only; an issue that is no sub-order of a split order; a sub-order dropped already; a sub-order merged already, by a batch or by `foedrum merged`; a sub-order whose latest batch can still end in a merge of its own, to end first with `foedrum cancel`; a sub-order named twice.
  A sub-order with no batch, or with a cancelled one, is accepted.
  `foedrum merged` refuses a sub-order dropped.
- **The fold keeps the record on the sub-order (`dropped`)** through later breakdowns; a second record of one sub-order, a record of what is no sub-order or of one recorded merged, and one under a batch that is not its order's are refused by the fold.
  It counts no pull request as merged and adds no merge, so what depends on it stays held, `code` and `release` alike: what they needed was not built.
- **From then on a dropped sub-order no longer keeps its order open**: `orderEnd` counts it as done and leaves it out of what is left, so the order ends once every other sub-order merged, a claimed order's claim waits for no dropped sub-order (it is released as merged, or as ended without a pull request when every sub-order was dropped), and a dropped sub-order with no batch holds no open-order slot.
  The intake never orders it (`readySubOrders`).
  An order whose every sub-order was dropped ends as well, with no pull request to name.
  Its Done line says `every sub-order merged or dropped (#<n>, …)`, and its closing comment names the pull requests that merged and, in a second paragraph, the sub-orders dropped (`Every sub-order was dropped, not built: #<n>, ….` when none merged).
- **A sub-order that waits for a dropped one keeps its order open, and says so**: it has no batch and never will, since the merge it waits for never comes, so `orderEnd` lists it as left with the reason `waits for a dropped sub-order`, the status comment and `foedrum status` ask a person to see to what keeps the order open, and it holds the open-order slot until they do.
- **Its row says why**: the order's status comment shows `dropped, <reason>`, never who, since the terminal's user name stays out of public text ([0509](0509-every-line-that-names-who-did-something-names-the-github-login-never-the-terminal-user-name.md)); `foedrum status <order>` shows a line `#<n> dropped: <reason> (<by> via <via>)`; a running order does not list it among the sub-orders that brew.
- **Its Brewery issue is closed with a comment that says why**, `Dropped, not built: <reason as plain text>; recorded by <login> via <surface>; Foedrum closes this issue.`, naming the login gh uses or `a person`, then the close, through the ledger (ADR 0296).
  The keys are `dropped.<issue>.comment` and `dropped.<issue>.issue` on the batch the record belongs to, so a later breakdown never writes them again, and rack keeps that batch while they are due (`closeStillDue`).
  An issue a person closed already gets no comment and no second close.
  The command applies them before it returns, on each order batch its records belong to, as `foedrum merged` does.

## Consequences
- A person can end an order whose remaining sub-order will not be built, without cancelling the order or planning it again.
- "Cancelled" still means a person stopped a sub-order and decides later; "dropped" means they decided it is not built.
- A sub-order that waited for a dropped one stays held, and its order shows it as what keeps it open: the person drops it too, or plans the order again.
- Old logs fold as before: they hold no `sub_order.dropped`, and nothing migrates.

## Existing Brewery
Nothing by hand: the command is new, and no file or setting changes.
After the merge, `foedrum drop 148 "measured again first; any repeat still worth it becomes its own issue"` ends Brewery #136.

## Alternatives considered
- **Count a dropped sub-order as merged:** its dependants would be ready, though what they needed was not built, and its row would name a pull request it never had.
- **Cancel the order:** refused while the order's batch is on tap, and it would discard the merged work's order and its close comment.
- **A flag on `foedrum cancel`:** `cancel` ends a batch, not a decision about a sub-order that may have none.
