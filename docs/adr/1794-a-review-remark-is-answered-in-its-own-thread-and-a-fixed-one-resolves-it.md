# 1794. A review remark is answered in its own thread, and a fixed one resolves it

Date: 2026-12-11 · Status: Accepted · Amends [0432](0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md) (where a remark's answer is shown) and [0508](0508-a-failing-check-no-rerun-reaches-needs-a-fix-and-a-reply-gives-each-remark-its-last-disposition.md) (the last disposition is shown in the thread too)

## Context
Foedrum answered a review round with one summary comment on the pull request and never touched the review threads. A repository that requires conversations to be resolved before merging (Foedrum's own does) stayed blocked until a person resolved each thread by hand, though every remark was fixed (#1792), and a person reading a thread did not see why a remark was not fixed: that was only in the summary further down. A recorded remark kept no GitHub comment id, so nothing could find its thread.

## Decision
- A recorded line comment keeps its GitHub review comment id (`ReviewComment.id`, a required field), and so does its remark (`Remark.commentId`). A remark from a review's body has none and no thread.
- Once a review round is done (its push recorded, the pull request open), each line remark a brewer answered gets an effect of its own through the ledger, `[batch, step, attempt, "thread.<comment id>"]`, beside the summary's `reply`. A remark no one answered gets none.
- A remark answered `fixed` gets a reply in its thread with its disposition, its why and the first seven characters of the commit the round pushed, and then the thread is resolved. A remark answered `dismissed` or `pre-existing` gets its disposition and why as one inert line (`told`, as the summary words it) and its thread stays unresolved, so the person reads the reason where the remark is and resolves it or reviews again. A reply in a thread is no review (ADR 1785), so it sends nothing back. The disposition is the remark's last of the run (ADR 0508).
- The effect finds its thread through GraphQL by the id of the thread's first comment, and a reply of its own by the Brewery's login and the marker at the end of its body. A thread a person resolved gets nothing. A reply already posted is never posted again; a thread whose reply landed but is not yet resolved is only resolved. A comment or thread that was deleted ends the effect, and the summary and the other threads still go out.
- The summary comment stays and still carries every remark, the review body's remarks too.

## Consequences
- A reviewed pull request no longer waits for a person to resolve threads that were fixed.
- A round with many answered remarks makes one thread lookup per remark, twice (the effect's find and its apply), each reading the pull request's threads page by page; GitHub's rate limit holds it back as it does any read.
- A thread with more than 100 comments hides the Brewery's reply past them, so a retry after a kill could reply a second time there.
- A review recorded before this change cannot be read: `ReviewComment.id` is required, and nothing is kept for data written before it (before the first publish). The stored `pull_request.reviews_read` events are migrated once by hand before a Brewery runs this code, in its store and its state branch.
- A round whose remarks carry ids after that migration owes its thread replies on the next pass while its pull request is open; a thread a person already resolved gets nothing.
