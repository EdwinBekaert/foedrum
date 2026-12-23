# 2127. A batch gets one mutants send-back, and nothing in its round sends it back again

Date: 2026-12-22 · Status: Accepted · Amends [2068](2068-a-blocking-brett-step-whose-send-backs-ran-out-files-a-follow-up-issue-and-the-batch-goes-on.md) (the cap holds for the batch's life, and a follow-up lists only new survivors), [0461](0461-an-on-fail-route-counts-its-rounds-per-pass-and-a-conflict-at-a-check-step-s-base-merge-goes-back-along-it.md) (a blocking Brett step's findings route no longer counts per pass), [0441](0441-after-a-taster-s-round-the-mutant-step-tests-only-the-lines-the-round-changed.md) (a run after a capped run tests only the round's lines), [1897](1897-a-gauger-round-a-mutant-step-sent-back-that-adds-a-test-is-proven-by-a-test-killing-a-survivor.md) (a survivor round that kills nothing goes on), [0191](0191-the-step-a-findings-route-goes-back-to-records-a-disposition-for-each-finding.md) (a Taster also reads another Taster's held round, in its first round too), [0192](0192-a-findings-route-that-runs-out-of-rounds-goes-stuck-with-the-open-findings.md) (held findings leave no batch Stuck when their route has no round left), [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) (held findings go back along no route), [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (Deep-brew sends the survivors back once in the batch's life, not in each run), [0369](0369-a-recipe-s-routes-count-their-rounds-per-run-an-open-pull-request-s-over-the-batch-s-life.md) (a blocking Brett step's `onBlocked` route counts over the batch's life, not per run) and [0463](0463-a-taster-reads-the-gauger-s-tests-before-the-code-is-written.md) (the Taster of the Gauger's tests sends nothing back in a survivor round) · Amended by [2132](2132-mutant-survivors-are-filed-at-the-merge-into-one-open-mutants-issue.md) and [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md)

## Context

The maintainer decided that the mutants step may cost a batch at most one loop back, whatever later review rounds do.
Anything found afterwards goes to a follow-up, never into another loop.
The route counted its rounds per pass, so a Taster's round or a pull request's round gave the step a new send-back.
Inside the one round, the Taster of the tests and the red proof could each send the batch back again.

## Decision

A blocking Brett step's findings route counts its rounds over the batch's life, as `onPullRequestFail` does.
A Taster's round, a pull request's round, a rewind or a new recipe choice does not start the count again.
The number stays `maxRounds` on the step, one when it is left out.
A round abandoned before it started still does not count.
Other routes count as they did.

After a Taster's round the step tests only the round's lines also when the run before ended blocked by survivors, as long as no round the step itself sent lies between the two.

A follow-up lists only survivors that no earlier follow-up of the batch lists, and a run that leaves none new files no issue.
Two survivors are one mutant when their file and edit match.

In the round the step sent to the Gauger, nothing sends it back again.
The findings of the Taster on its own right after the red proof send nothing back: the attempt's event marks them `held`, the batch goes on whatever rounds that route has left, and each later Taster reads them as open findings, in its first round too, until a later round answers a finding at their place.
When every one of them is under `.claude/`, the batch is Stuck as in any other round.
When the red proof refuses the round only because no new test kills a survivor, the batch goes on, neither back to the Gauger nor Stuck, and the attempt's event says so (`wentOn`).
The follow-up and the merge brief read that mark, so a refusal recorded before it, which was sent back or Stuck, files nothing.
The survivors of the run that sent that round go to the follow-up, except those a later run killed or timed out on, and those a round dismissed as equivalent or answered with a test file the engine saw kill them, which stay settled.
A new test that fails on the round's own code still goes back along the red step's route.

## Consequences

A Brewery changes nothing: the number on the step keeps its meaning, now for the batch's life.
A batch under way counts the send-backs it already had, so one that spent its send-back before this change gets no other.
A round that adds no new test is never refused for killing nothing, so it is proven or refused as it was before.
A grouped Taster, and one that does not follow the red proof, sends its findings back as before.
The follow-up for a refused round's survivors is filed once a later run of the step succeeded, or ended blocked by survivors with its send-backs used up, so a run that failed files none, nor does a step that never runs again.
A test that the Taster of the tests would have rejected can reach the code, and the final Taster judges it.
