# 1682. A skip of a round a findings route sent goes on after the step that sent it

Date: 2026-12-09 · Status: Accepted · Amends [0064](0064-test-first-recipes-when-onblocked-and-a-red-proof-required.md) (the step a skip goes on to) and [0345](0345-a-pull-request-past-a-skip-says-so-and-an-ended-batch-s-status-comment-is-left-alone.md) (what a skip went past)

## Context
`foedrum skip` resumed a Stuck batch at the step after the Stuck step in recipe order, whichever route had brought the batch to that step. On Brewery batch #239, Brett's one surviving mutant was equivalent, so no test could catch it: his findings sent the batch to the Gauger, whose round blocked by findings and made the batch Stuck. The person skipped, meaning Brett's finding. Recipe order after the Gauger is the red proof, which ran on a tree no step had changed, found no failing test, sent the batch back to the Gauger, and the Gauger stopped again. The person had to rewind.

A round with no commit that a findings route brought back already goes back to the step that sent it ([ADR 0514](0514-a-round-that-commits-nothing-skips-the-steps-that-already-checked-its-tree.md)); a skip had no such rule.

## Decision
- **A skip of a `blocked` Stuck step, in a round a findings route sent, goes on after the step that sent the round** (`route.from`, or its parallel group when that step is a child), when no attempt has committed since that step's latest attempt. In the deep-brew recipe a skip at the Gauger after Brett's findings goes to the Tasters, and after the Cellarman's findings to the Finer.
- **The tree is the sender's when no attempt after the sender's latest has committed.** Only a success moves the batch's task tree, and a blocked attempt never succeeds, so the Stuck round itself changed nothing. The driver records no tip for a blocked attempt and starts a Gauger round at the Gauger's own latest success, so neither the Stuck attempt's tip nor its start commit says whether the tree moved; the order of the batch's attempts does: an attempt after the sender's latest that succeeded with a tip other than the commit it started at moved it, and a success with no commit (a sibling Taster's approval) did not. When such an attempt came after the sender, the tree is new and the skip goes on in recipe order, so the red proof runs on it.
- **What the skip went past is what [ADR 0345](0345-a-pull-request-past-a-skip-says-so-and-an-ended-batch-s-status-comment-is-left-alone.md) already records**: the sender's latest attempt did not pass, so the pull request, the merge brief and the status comment list its findings as left open. Nothing in that record changes.
- **A skip of a round no route sent, of one a failed route sent, and of a stop that is not `blocked` (attempts used up, a deadline passed) goes on in recipe order, as before.** A failed route (red's or green's) sends the batch back because a check did not pass; going on after the check would pass a check that failed, where recipe order runs the step that decides it. The red proof after a Gauger round that committed is never passed over.
- **The stop says where a skip goes.** A `blocked` Stuck reason records `skipsTo`, the step the skip goes on to, when the rule applies and a step follows; the status comment's skip option and its `Next:` line then read "go on to <step>, after the step that sent this round". Any other stop keeps "go on after the step".
- **`foedrum answer … ignore` is unchanged**: it goes on in recipe order, as it did. A findings stop offers `answer` only when `roundsOut` lists every open finding, and the Gauger's stop of #239 had none, so it was not offered there.

## Consequences
- Skipping an equivalent-mutant stop at the Gauger goes straight to the step after Brett, with the mutant listed as left open, and no red proof runs on the unchanged tree.
- A skip of a first round, of a round after a commit since the sender, and of a round a failing check sent behaves as before.
- `foedrum stuck` writes its option lines through the same words, so it names the step too.
- An existing Brewery has nothing to change by hand: the rule is the engine's, read from the batch's events and the recipe's step order. A Stuck reason recorded before this has no `skipsTo` and reads as it did; its skip applies the rule all the same.

## Alternatives considered
- **Skip back to the sender itself.** That runs the step whose findings a person meant to skip over; the person asked to go on, not to run it again.
- **Let the status comment read the recipe for the next step.** The comment's text is a function of the batch, and the batch holds no recipe steps; the Stuck reason is recorded by `decide`, which has the recipe.
