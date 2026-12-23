# 0461. An `onFail` route counts its rounds per pass, and a conflict at a check step's base merge goes back along it

Date: 2026-11-28 · Status: Accepted · Amends [0369](0369-a-recipe-s-routes-count-their-rounds-per-run-an-open-pull-request-s-over-the-batch-s-life.md) (an `onFail` or `onBlocked` route counts its rounds per pass through its step, not per run), [0164](0164-a-batch-merges-its-base-before-its-last-check.md) (a conflict at the base merge of a check step with an `onFail` route goes along it, and is Stuck on a divergence only when the route has no round left) and [0244](0244-a-conflict-with-the-moved-base-sends-its-batch-back-to-the-fix-step.md) (its routed start merge, which keeps a conflict, also follows that route) · Amended by [0480](0480-a-person-s-retry-or-answer-of-a-routed-attempt-carries-its-route-in-a-pass-s-rounds.md), [0502](0502-the-round-a-failed-check-of-green-sends-back-starts-with-a-base-merge.md), [1402](1402-a-conflict-goes-to-the-blender-a-step-that-runs-only-when-a-route-sends-the-batch-to-it.md), [1982](1982-a-pilot-s-panel-decides-with-a-person-what-follows-each-finding.md) and [2127](2127-a-batch-gets-one-mutants-send-back-and-nothing-in-its-round-sends-it-back-again.md)

## Context
[ADR 0369](0369-a-recipe-s-routes-count-their-rounds-per-run-an-open-pull-request-s-over-the-batch-s-life.md) counts an `onFail` route's rounds over the batch's latest run, since its latest recipe choice or rewind.
A later step's route can bring the batch back through a check step in the same run: a Taster's `onFindings`, Brett's `onBlocked` to the Gauger, or the pull request's `onPullRequestFail`. The work it brings is new, but the check step's round was spent on a different failure earlier in the run.
Seen on foedrum#1181 (2026-11-27): green failed on an uncovered line and went back to implement once; after the Taster's findings, green failed on a new uncovered line the new commit added, and the batch was Stuck with `attempts exhausted at green after 1`, though the Cellarman could fix it.

[ADR 0164](0164-a-batch-merges-its-base-before-its-last-check.md) merges the base before the last check, and a conflict there is aborted and ends the attempt blocked on a divergence, since "no brewer runs at that step to resolve it".
An open pull request's conflict with its base goes back to the fix step: the routed start merge keeps the conflict in the fixer's worktree and the route input names the files ([ADR 0244](0244-a-conflict-with-the-moved-base-sends-its-batch-back-to-the-fix-step.md)).
#34 (foedrum#1175) was Stuck twice at green on `conflicts with main in …`, and the way out was a skip of green, so that the pull request opened and its conflict went back.

## Decision
Decided on #1223 with the maintainer (2026-11-28).

- **A pass through a step.** A pass through step S begins at the latest attempt, of S or of a step before it, that the route of a step after S scheduled and that started: a Taster's `onFindings`, Brett's `onBlocked` or the pull request's `onPullRequestFail`. It is told by where the attempts started on the batch's path, since attempt numbers count per step. An attempt that never started, one a Stuck abandoned, is not on the path and begins no pass, so a person's answer that schedules it again does not leave the pass without an end.
- **`onFail` and `onBlocked` count per pass.** Their rounds are the attempts of the route's `goto` step that the route scheduled since the latest pass began (and in the latest run, as ADR 0369 says), so every pass through green has its own `maxRounds`. A route that keeps failing in one pass is Stuck after `maxRounds`, as before. An attempt of the `goto` step that a Stuck abandoned before it started counts as no round of such a route, since it is on no pass; one that started and was then abandoned counts.
- **`onFindings` and `onPullRequestFail` keep their counts.** A Taster's `onFindings` counts per run (ADR 0369), and `onPullRequestFail` over the batch's life, an attempt a Stuck abandoned before it started included, as ADR 0369 counts it.
- **A conflict at a check step's base merge takes the step's `onFail` route.** The attempt ends blocked on a divergence, naming the files and the tip it merged; when the step has an `onFail` route with a round left in the pass, the batch goes back to its `goto` step instead of Stuck, with the route `{ from, why: 'failed', cause: { kind: 'conflict', tip } }`. It counts as one of the pass's rounds. A step with no `onFail` route, or none left in the pass, is Stuck on the divergence as before, naming the files.
- **The routed attempt resolves it.** Its start merge keeps the conflict in progress, as a pull request's conflict round does (`routedMerge`, ADR 0244). Its route input names the files with their status and says to resolve each, `git add` it and `git commit` the merge, never to abort it. Green then runs again on the merged tree.
- **No event changes shape for older logs.** The route's `cause` is optional on `failed` only because a failed check has none; the counting reads events already recorded.

## Consequences
- A batch Stuck today because a second pass through green had no round left gets one once this ships.
- Nip's and deep-brew's green `maxRounds: 1` now allows one round for a failed check or a conflict in each pass, and a conflict and a failed check in the same pass share it.
- A batch whose recipe has no `onFail` route on its last check behaves as before.
- The Stuck reason's `roundsOut.rounds` counts the current pass's rounds for an `onFail` or `onBlocked` route.
- **Migration: none in a Brewery's files.** `maxRounds` keeps its meaning for a run with one pass.

## Alternatives considered
- **A marker on each scheduled attempt:** a field on `step.scheduled` that an older log lacks, where the path tells the pass.
- **Every route per pass:** a Taster's rounds would then restart at each pass through its group, so a batch could be sent back by findings without end; rejected.
- **A conflict as a Stuck of its own that a person resolves:** what happens today; the Cellarman has the code and the conflict, and a skip of green only moves the conflict to the pull request.
