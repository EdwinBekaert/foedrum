# 2124. A fix round holds the blocked round's commits, and may ask for the base

Date: 2026-12-22 · Status: Accepted · Amends [1798d](1798d-a-gauger-round-starts-at-the-latest-code-a-blocked-cellarman-s-tip-included.md) (an open pull request no longer makes the Gauger start without a blocked round's commits), [1798b](1798b-a-gauger-round-that-starts-on-code-and-changes-only-tests-or-nothing-is-proven-by-passing.md) (which rounds start on code) and [1798g](1798g-a-gauger-or-cellarman-round-that-commits-nothing-ends-done.md) (a round that asked for the base may commit nothing) · Amended by [2124c](2124c-only-the-step-the-red-proof-proves-starts-at-a-blocked-round-s-commits.md), [2148b](2148b-an-audit-blocked-on-findings-that-lists-none-is-an-invalid-out-doc.md) and [2157](2157-an-audit-s-later-round-reads-its-earlier-rounds-findings-as-a-taster-s-does.md)

## Context
In a batch an open pull request had sent back, the Gauger started before the commits of the Cellarman round that found a test wrong, so it judged code the order's fix no longer had.
A fix that needs what the base gained since the batch started (a helper another change added) had no way to get it: only a failed check, a conflict and the pull request's own rounds merge the base.
A second Gauger round in a row started where the first ended, so it read as not on code and was asked for a failing test the code already passes.
The audit of `split-batch` blocked with findings nothing recorded, so a round that rightly dismissed them all still had to commit.

## Decision
- A blocked round's commits are the start of the step its findings go to in every fix round, a batch an open pull request sent back included. A rewind starts at the task tree as before.
- A `blocked` out doc on `findings` may set `"needsBase": true`. The findings route it schedules carries it, and the attempt of that route, with its retries, merges the base at its start on top of the commits it holds, keeping a conflict in progress for the brewer.
- Such a round may end `done` with no commit, since the merge, which is not counted as its commit (ADR 1798h), may be all it needed. The red proof or the check after it judges the tree.
- The red proof reads a Gauger round's own commits, not what a merge of the base at its start brought in.
- A Gauger round that follows a round that started on code started on code too. A round that follows a first round with no code before it did not.
- The `audit` out doc lists its findings (`file`, `line`, `severity`, `why`, `introduced`), and `step.finished` keeps them, so a round that dismisses every one, each with a reason, ends `done` with no commit and the batch goes on. The dismissed ones stay listed for the pull request.

## Consequences
- `needsBase` goes only with the route the blocked end itself schedules. A round a person's answer schedules after the route's rounds ran out merges nothing, and neither does a parallel group's route.
- An audit finding on a file under `.claude/` waits for a person, as a Taster's does.
- A stop with the audit's rounds used up lists its findings, to answer with `fix` or `ignore`.
- By hand in an existing Brewery: nothing. A Brewery that keeps its own copy of the Cellarman's or the Tallyman's prompt has no `needsBase` asked for, and no audit findings recorded, until it takes the new lines from `defaults/brewers/`.
- Code: `attemptStart` in `src/engine/task-tree.ts`, `mergeRouteOf` in `src/engine/base-merge.ts`, `startedOnCode` in `src/checks/step-commits.ts`, the red proof's reads in `src/checks/mapped-proof.ts`, the limits in `src/brewers/attempt-plans.ts`, and `AuditOutDoc` in `src/schemas/out-doc.ts`.
- Design: [the red proof](../design/checks/red-proof.md), [an open pull request](../design/recipes/open-pull-request.md), [how a brewer runs](../design/recipes/how-a-brewer-runs.md), [the out doc](../design/recipes/out-doc.md), [the default recipes](../design/recipes/defaults.md) and [worktrees](../design/engine/worktrees.md).
