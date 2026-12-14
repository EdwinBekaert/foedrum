# 1755. Five caps and escapes where a text or a count leaves the engine or enters a prompt

Date: 2026-12-11 · Status: Accepted · Amends [0103](0103-out-docs-reach-the-state-branch-through-the-store.md) (a placeholder is never read back as an input), [0435](0435-a-driver-moves-an-unstarted-attempt-s-deadline-on-a-round-that-dismisses-every-finding-needs-no-commit-and-a-brewer-may-git-rm.md) (a round answers the first 100 findings of its route), [0432](0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md) (the reply's size), [1434](1434-a-taster-s-approval-with-a-finding-from-before-the-change-sends-no-round-and-its-mark-opens-the-brewery-issue.md) (how many marked findings open an issue) · Amended by [1757](1757-an-approving-round-s-mark-files-its-finding-a-cancel-asks-to-unassign-and-a-claim-holds-back-only-an-issue-it-can-have-made.md) and [1784](1784-a-rebuilt-out-doc-input-refuses-the-state-branch-s-left-out-line.md)

## Context
A re-review of five merged pull requests found five places where a size or a text nothing bounded reached a limit (#1755, order #309 of the Brewery):

1. A no-commit round succeeds only with one disposition for every finding of its route, but an out doc holds at most `MOST_DISPOSITIONS` (100) and a route can hold more, so a round that dismissed every finding it could ended as a divergence.
2. The reply to a review had no length cap, and GitHub refuses a comment body over 65,536 characters, which held back every effect after it.
3. Nothing capped how many findings an approving Taster marked as there before the change became Brewery issues, while the merge brief lists ten per step.
4. The state branch keeps an out doc only up to 256 KiB and a fixed line takes its place, which a fix round's input read as the out doc.
5. Two recipe labels went verbatim into a Brewery issue's body, where a mention notifies someone and markdown renders.

## Decision
- **A route is answered by its first 100 findings.** `dismissesEvery` asks one disposition for each of the first `MOST_DISPOSITIONS` findings of the route, in the order its prompt names them. The out doc's cap does not change.
- **The reply is cut below GitHub's limit.** `replyText` keeps the remarks that fit in 64,536 characters, the rest being room for the marker, and ends with `- and N more remarks` when it left some out.
- **A step files at most as many marked findings as the brief lists.** `MOST_FINDINGS_LISTED` (10) is both the brief's findings per step and the most findings of a step, by place among its findings, that an approval's mark files. The brief's `and N more` line adds that those marked among them are not filed.
- **A placeholder is no input.** When an input's worktree is gone and the state branch's copy begins with the fixed line (`LEFT_OUT`), the read fails: `the input "<name>" was not read: its worktree is gone and the state branch kept only a placeholder`. The branch's limit stays 256 KiB.
- **Label names are code spans.** The names the clash text copies are put in code spans, a backtick in a name turned to an apostrophe so it cannot end the span.

## Consequences
- A route with more than 100 findings is judged on its first 100: a brewer cannot answer more, so the others never stop a round.
- Findings of a step past the tenth that an approval marked open no issue, and the brief says so.
- A Gauger's or other out doc over 256 KiB, read by a later step after its worktree is gone, stops that step's plan with a named reason, not a prompt that holds a placeholder. The rebuild of a past attempt's inputs reads the branch's copy directly and is not covered.

## Alternatives considered
- **Raise `MOST_DISPOSITIONS`:** every route, prompt and test of the cap moves, and a route can still hold more.
- **Raise the branch's limit to 1 MiB:** the branch is cloned with all its history ([ADR 0103](0103-out-docs-reach-the-state-branch-through-the-store.md)).
