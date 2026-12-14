# 1496. `foedrum merged` records a sub-order's work merged in a pull request no batch opened

Date: 2026-12-06 · Status: Accepted · Amends [0211](0211-the-intake-starts-ready-sub-orders-at-their-order-s-rank-once-their-blockers-merged.md) (a blocker is done also when a person recorded its work merged), [0293](0293-a-split-order-ends-once-every-sub-order-merged-and-the-engine-closes-it.md) (a sub-order recorded merged counts as merged for the order's end, and its Brewery issue is closed), [0296](0296-a-target-repository-s-pull-request-names-no-brewery-issue-and-the-engine-closes-it.md) (a sub-order's Brewery issue is also closed by its order's batch, under `merged.<issue>.comment` and `merged.<issue>.issue`) and [0336](0336-small-rough-edges-of-the-self-brew-trial.md) (rack also keeps a batch while such a close is due) · Amended by [1570](1570-foedrum-drop-records-that-a-sub-order-is-not-built-and-no-longer-keeps-its-order-open.md)

## Context
A split order's sub-order counted as done only when one of its own batches opened a pull request that merged, recorded as `pull_request.ended` on that batch (ADR 0211, ADR 0293).
When a person did a sub-order's work by hand, in a pull request no batch opened, Foedrum never learned of it.
Brewery #136 was split into five sub-orders, four of them blocked by `count` (#144); a brewer's sandbox could not run the count, so #144's batch was cancelled and the count merged by hand.
#145 to #147 were then held for ever, #136's status comment named #144 as cancelled, and no command could say "this sub-order's work merged in that pull request": ordering #144 again could not help, and planning #136 again would throw away a plan that was still right.
A cancelled sub-order keeps its order open until a person orders it again or plans the order again (ADR 0293), and that stays: what was missing is the third case, the work on the base done another way.

## Decision
- **`foedrum merged <issue>... <pull-request>`** records that the sub-orders named did their work in that pull request; one pull request may hold the work of several, as a bottle's does.
  The command reads the pull request's state through gh as serve's intake does (`TargetTracker.pullRequest`), before anything is recorded, and refuses one that is not merged or cannot be read, and one on another host than the one gh reads (`githubApi`'s), whose URL would be recorded and linked as typed while gh read another.
  It takes positionals after its list of issues, so the pull request comes last (`after` in the command registry).
- **One `sub_order.merged` event per sub-order**, with the pull request, who and from where (`by`, `via`) and when, issued through the command log as every terminal command is, so serve may be running.
  It belongs to its order's latest batch when it is recorded (`batchId`), which the state branch files it under and rack's archive forgets it with ([0383](0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md)): an event of no batch would outlive the order's events, and the fold of what is left would refuse it.
  It is not a `pull_request.ended` on a batch: a never-brewed sub-order has no batch, and a cancelled batch's lane stays cancelled.
- **decide refuses the whole command, and records nothing for any sub-order, when one is refused**, with why and the line to type: an issue that is no sub-order, or that its order's latest breakdown left out; a person's entry (ADR 1266); a sub-order merged already, by a batch or by this command; a sub-order whose latest batch can still end in a merge of its own (not cancelled, and not on tap with every pull request ended), to end first with `foedrum cancel`; a pull request outside the sub-order's repository, compared in any case; a sub-order named twice.
  A sub-order with no batch at all is accepted.
- **The fold keeps the record on the sub-order (`merged`)** through later breakdowns, and puts the pull request among the merges at the next position, as `pull_request.ended` does, so a release recorded after it holds it (ADR 0216).
  A second record of one sub-order, a record of what is no sub-order, and one under a batch that is not its order's are refused by the fold.
- **From then on the sub-order counts as merged everywhere a batch's merged pull request counts**, through the two readers everything else reads: `mergedOf` (the ready set and its dependants, `code` and `release`, the release waits, a claimed order's split) adds the recorded pull request, and `subOrderPullRequests` gives the sub-order that pull request as its own, merged (the order's end and close, the sibling section of its siblings' pull requests, the order's status comment).
  The intake never orders it.
- **Its row says a person recorded it**: the order's status comment shows `merged by hand (<login> via <via>)`, naming the login gh uses or `a person`, never the terminal's user name the event keeps ([0509](0509-every-line-that-names-who-did-something-names-the-github-login-never-the-terminal-user-name.md)); `foedrum status <order>`, the terminal's own surface, shows a line `#<n> merged by hand: <pull-request> (<by> via <via>)`, since a never-brewed sub-order has no row on the board.
- **Its Brewery issue is closed as a merged batch's is**, with a comment that names the pull request and who recorded it by the login gh uses (ADR 0509), then the close, through the ledger (ADR 0296).
  The keys are `merged.<issue>.comment` and `merged.<issue>.issue` on the batch the record belongs to (`closeOn`), so a later breakdown of the order never writes them again under its new batch, and rack keeps that batch while they are due (`closeStillDue`).
  An issue a person closed already is found closed: no comment and no second close, as for a batch's close.
  The command applies them before it returns, on each order batch its sub-orders' records belong to, as `recipe` applies its effects (ADR 0355).

## Consequences
- A person can end a sub-order whose work no brewer could do, and its dependants and its order go on; the first use records #144 of Brewery #136 merged in the pull request that holds its count.
- "Cancelled" still means a person stopped a sub-order and decides later; "merged by hand" means its work is on the base, in a pull request that merged.
- `foedrum order <n>` on a sub-order recorded merged is left as it is: it orders a new batch, as for any ended issue, and the record still counts as its merge.
- Old logs fold as before: they hold no `sub_order.merged`, and nothing migrates.
- The record is a person's word for which work the pull request holds: Foedrum checks that it merged and is in the sub-order's repository, not what it changed.

## Existing Brewery
Nothing by hand: the command is new, and no file or setting changes.

## Alternatives considered
- **A `pull_request.ended` on the sub-order's latest batch:** a never-brewed sub-order has none, and the cancelled batch would read as on tap with a merge it never opened.
- **Close the sub-order's Brewery issue under its own latest batch:** a never-brewed sub-order has none; the order's batch is always there.
- **Key the close on the order's current latest batch:** a later breakdown would make it due again under the new batch; `closeOn` fixes it at the record.
- **An event of no batch, which the fold ignores once its sub-order is gone:** it would stay top-level on the state branch for ever after rack archived its order, and a fold that ignores a record it cannot place would also ignore a wrong one.
