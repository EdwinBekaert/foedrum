# 2373. A small fix of a pull request is pushed after its commit is approved

Date: 2026-12-29 · Status: Accepted · Amends [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (`fix` is a kind of right, and `checkout` a reading command), [2228](2228-the-barkeeper-groups-files-labels-and-closes-issues-and-sends-a-pull-request-back.md) (`send-back` is no longer the only way to change a pull request), [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (the session also reads the head of a pull request it asks for), [2226b](2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md) (what stands gains a column for a small fix, which a stop and a takeover refuse) and [1211c](1211c-the-barkeeper-has-the-last-word-on-ready-to-merge-and-reviews-run-when-asked.md) (a verdict's message names the fixes, and fixes share the limit of review sessions), [0066](0066-the-task-tree-continues-from-the-latest-succeeded-attempt.md) (a pushed fix moves the task tree too), [1798d](1798d-a-gauger-round-starts-at-the-latest-code-a-blocked-cellarman-s-tip-included.md) (the step a red proof proves starts at a pushed fix that is the task tree) and [2124c](2124c-only-the-step-the-red-proof-proves-starts-at-a-blocked-round-s-commits.md) (after a pushed fix, only a blocked round that ran after the push is that step's start), [0198](0198-an-open-pull-request-is-merge-tree-checked-when-its-base-moves.md) (a `branchMoved` recorded beside a head from before a pushed fix no longer passes the pull request over), [0225](0225-a-ready-pull-request-gets-a-merge-brief.md) (the merge brief's changes since it opened name the pushed fixes), [0229](0229-a-merge-brief-whose-head-moved-is-hidden-as-outdated.md) (such a `branchMoved` outdates no brief) and [0202](0202-pause-and-continue-hold-an-order-or-the-whole-brewery-at-its-next-convenient-point.md) (a pause holds no small fix)

## Context
`send-back` returns a batch to its fix step and runs every later step again, about 25 minutes, also for one sentence of a help text.
The Barkeeper had no smaller way, and read each target at its base only, so it could not read the code of the pull request it judged.

## Decision
- **`foedrum checkout <pull-request>`** gives the Barkeeper's session a read-only checkout of an open pull request Foedrum opened, at its present head. It is data: nothing in it loads.
- **`foedrum fix <pull-request> <brewer> <what>`** has one brewer make one change in a session and a worktree of its own, with its own tools, limits and model. The brewers are a setting, `fixBrewers`.
- **The commit waits for an approval that names it.** `--approve <commit>` is refused for any other commit; `--refuse <why>` gives one more try, and a second refusal ends the fix. `--show` prints each commit the push would take, with its author, message and own diff, since all of it is pushed; a change too long to keep there ends the fix.
- **A fix is ordered, answered and pushed only while its batch is on tap**, since a fix round pushes over it.
- **The commit is checked, not the brewer's account of it:** at most `fixLines` changed lines, no binary file, no text a model reads, and for the `gauger` only files the test map names as tests.
- **The push is the batch's own:** the secret scan of every push, never by force, only on the head the fix was ordered on.
- **What follows the push reads the fix's commit as the head the batch pushed.** The merge brief and the verdict's message name each pushed fix, and a `branchMoved` recorded beside a head from before it counts no more.
- **A pushed fix moves the task tree** to its commit, so a later attempt starts there. The step the recipe's first red proof proves starts there too, unless a round that ran after the push ended blocked on findings with a recorded tip.
- **A fix is recorded as effects of the batch's ledger** (`effect.applied`, keys `fix.<n>…`), with who ordered, approved or refused. No new event type.
- **A fix is not a step.** It takes no brewing slot, moves the batch to no lane, shares `reviewConcurrency` with the review sessions, and one runs per pull request. No pause holds it, and a wind-down starts no brewer of one. One that serve stopped in is not started again.

## Consequences
- A small correction takes one brewer session and no round of the recipe.
- The fix has no test run by Foedrum before its push and no Taster: the pull request's checks and its next verdict are what stands behind it, and whoever orders a fix can approve it.
- The brewer gets the order and no input of a recipe, such as the house-yeast rules or the map.
- Its brewer is the Brewery's or the default one, never a repository's own file of that name.
- A repository with no test map that can be read gets no fix by the `gauger`, and tests written inside a code file cannot be told apart from the code.
- An existing Brewery need change nothing by hand: `fixBrewers` and `fixLines` have defaults, the Barkeeper orders no fix until the engineer runs `foedrum grant fix` or confirms one, and a `brewers/barkeeper.md` of its own still gets both commands from Foedrum's guide, though the default file's new lines on them reach it only when copied in.

## Alternatives considered
- **Let the Barkeeper edit the branch itself:** its session has no tool that edits, and its changes would have no brewer's limits.
- **A recipe of one step:** it claims a brewing slot and a batch of its own, and the pull request follows one batch.
- **Push without an approval:** the one who ordered has not seen the change.
- **New event types for a fix:** the ledger already holds what a command did outside the recipe, with who did it.
