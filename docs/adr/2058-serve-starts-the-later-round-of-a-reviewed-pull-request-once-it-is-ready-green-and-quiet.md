# 2058. Serve starts the later round of a reviewed pull request once it is ready, green and quiet

Date: 2026-12-20 · Status: Accepted · Amends [1880](1880-serve-orders-a-dependabot-bump-github-proves-and-orders-it-again-at-a-moved-head.md) (a pull request a guest tasting reviewed, a Dependabot bump or a person's, gets its later round from serve when its new head is ready, green and quiet, in place of 1880's cancel and new order at a moved head; serve still never orders the first guest tasting of a person's pull request) · Amended by [2089](2089-a-commit-that-credits-claude-fails-the-attempt-and-the-readings-its-reviews-found-loose-are-tightened.md) and [2091b](2091b-later-round-after-is-refused-on-a-recipe-that-is-no-guest-s.md)

## Context
[1209](1209-a-later-round-of-a-guest-tasting-judges-the-earlier-findings-and-reads-the-new-commits.md) builds what a later round of a guest tasting does: it judges the findings its earlier rounds left open and reads the commits since. Nothing starts it but a person's `foedrum pr`. A pull request's author pushes a fix, and the review waits until a person remembers; when serve ordered the batch, the push even stops it at `head_moved`, and for a Dependabot bump serve cancels it and reviews the new head from the start, as a first round. A later round on a head still being pushed to, on a draft, or on a head whose CI is red would judge a change its author is not done with.

## Decision
- **Reviewed.** A pull request is reviewed when a person answered `post` to the brief of one of its rounds and the ledger holds the comment that posted it (`briefPosted`). A round answered `stop` counts for nothing, and a brief still waiting for an answer is the person's to answer first.
- **Serve starts the later round of a reviewed pull request, whoever opened it, when all of these hold at a head no batch of the pull request recorded:** it is ready for review, which the repository's listing says (a listing that does not say counts as a draft); every check run and commit status on that head finished and passed, and there is at least one, since a head with none has nothing to show it green by; and the newest push is at least `laterRoundAfter` old.
- **`laterRoundAfter`** is a duration field of the guest-tasting recipe (`"30m"`), 15 minutes when the recipe sets none or the Brewery has no such recipe.
- **The push time is when serve first read the head.** GitHub gives no push time of an ordinary push: a commit's dates are its author's, and a rebase or a push of older commits keeps them. Serve keeps, in memory, the head it first read for each reviewed pull request and when; a newer head replaces it and starts the wait again, while a draft or a red head leaves it be, so a pull request made ready after the quiet period starts at once. A restart of serve starts the wait again. A head serve first reads late counts as pushed late, which only delays the round.
- **The order is the one `foedrum pr` makes**, as in [1880](1880-serve-orders-a-dependabot-bump-github-proves-and-orders-it-again-at-a-moved-head.md): the claim, then `batch.ordered` with `claimedPullRequest { head, base, author }` at the head it read, once per head, counted against `concurrency` and `openOrders`, with no `by`. The checks are read last, after the draft and quiet gates and the read of the pull request, and only for a reviewed pull request, so a repository's other pull requests cost nothing. A pull request the archive holds a batch of gets no later round, since the store forgot its heads.
- **A pull request a Brewery batch opened gets none.** `openingBatchOf` tells it apart, as `foedrum pr` does: its reviews send its batch back along its own route ([0432](0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md)).
- **A moved head ends the round serve ordered.** A batch serve ordered for a reviewed pull request that stops at `head_moved` is cancelled by serve, signed `foedrum`, whatever the new head is; the next pass starts the round of the new head under the gates above. A batch a person ordered keeps the rule of [1208a](1208a-foedrum-pr-claims-an-open-pull-request-and-holds-its-batch-to-the-head-a-person-approved.md) and stays stopped, since the person who ordered it approved a head and serve cancelling it would undo that order; serve starts no later round of that pull request until the person cancels the batch or orders it again. A pull request no guest tasting reviewed keeps 1880's rule, including a bump's cancel and new order.
- **`orderDependabot: false`** keeps serve from ordering anything by itself in that repository, a later round included; `foedrum pr` still works.

## Consequences
- A fix pushed to a reviewed pull request is judged without a command, once its CI is green and its author has been quiet for a while.
- A later round of a Dependabot bump is a later round, which reads the commits since the head last read, never a first review of the new head.
- A person's pull request is still never reviewed by serve before a person ran `foedrum pr` and answered its brief `post`.
- A repository without CI never gets a later round from serve; `foedrum pr` is the way there.
- The wait restarts when serve does, and a head pushed while serve was down is waited for from the moment serve reads it.

## Alternatives considered
- **The commit's date as the push time.** The author's clock and history set it, so an old commit pushed now reads as quiet.
- **The start time of the head's check runs.** A repository whose CI does not run on a push, or runs late, has none to read.
- **A webhook for the push.** Serve polls; a receiver is a service to run for one date.
- **Start the round at once when the checks pass.** A pull request pushed to again within minutes would be judged twice.
