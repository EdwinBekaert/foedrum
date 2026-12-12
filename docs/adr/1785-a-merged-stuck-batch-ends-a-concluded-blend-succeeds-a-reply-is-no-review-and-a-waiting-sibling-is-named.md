# 1785. A merged Stuck batch ends, a concluded blend succeeds, a reply is no review, and a waiting sibling is named

Date: 2026-12-11 · Status: Accepted · Amends [0296](0296-a-target-repository-s-pull-request-names-no-brewery-issue-and-the-engine-closes-it.md) (a sibling with no pull request yet is named by its Brewery issue), [0432](0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md) (a reply in a review thread sends nothing back) and [1402](1402-a-conflict-goes-to-the-blender-a-step-that-runs-only-when-a-route-sends-the-batch-to-it.md) (a blend that finds its merge concluded succeeds)

## Context
Four ways a batch's pull request rounds ended wrong or said too little on 10 and 11 December.
- A batch Stuck on a review, whose pull request was merged by hand, stayed Stuck "look at a failure" until `foedrum skip` put it on tap.
- In a findings round the Gauger often concludes the merge of main itself, so the Blender found no merge in progress and a clean tree, ended `unchanged`, and the batch went Stuck "blend: nothing to change" (#259, #293, #289).
- A reply in a review thread is a submitted review of its own on GitHub (state `COMMENTED`, empty body, one comment with `in_reply_to_id`), so ADR 0432 sent a batch back for it with no remark to act on (#277).
- A merge-order line that named a sub-order with no pull request yet used its repository, so several lines read "EdwinBekaert/foedrum waits for its merge".

## Decision
- A Stuck batch whose every pull request it was sent back from merged goes on tap through the supervisor's `end_merged` command, which records `batch.on_tap` with those pull requests: it reads done as a merged on-tap batch does, its Stuck label goes and its Brewery issue closes. It is no skip, and a person's pause does not hold it. A pull request closed without merging, or one still open, leaves the batch Stuck.
- A step that runs only when sent (the Blender's) that ends `unchanged` succeeds when its start merge kept no conflict (the base is in HEAD, concluded by the Gauger or by a clean merge commit of the start) and its worktree holds no merge in progress and no change (`WorktreeMerge.pending` and `WorktreeMerge.dirty`, `git status --porcelain`) but the step's own untracked out doc, which the engine counts as clean as it does when it removes a worktree (ADR 0081). Any other `unchanged`, and an `unchanged` whose worktree git cannot read, stops the batch as before.
- A review with no body whose comments all reply in existing threads (`in_reply_to_id` set) is not recorded and sends nothing back, the Brewery's own login's included; a review with a body, or with one new line comment, still does. A reply beside a new comment is left out of the record's comments.
- A sub-order with no pull request yet is named in the sibling section by its Brewery issue `owner/brewery#<n>` and the title of its plan entry, read for secrets as every plan text is; one with no plan entry by its issue alone. A sibling in a repository not everyone who reads the pull request can read stays named by its place.

## Consequences
- A target repository's pull request now names a Brewery issue and a plan title of a sibling that waits: a Brewery that keeps its issues private shows those two to everyone who reads the pull request.
- A Stuck batch that was never sent back from its pull request has none recorded as ended, so it still waits for `foedrum skip`.
- A reply-only review's comments are read again on each pass while the review is listed, since nothing is recorded for it.
- No event or schema change; a Brewery has nothing to change by hand.
