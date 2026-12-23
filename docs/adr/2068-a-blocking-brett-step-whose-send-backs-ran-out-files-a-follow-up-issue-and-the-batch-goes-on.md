# 2068. A blocking Brett step whose send-backs ran out files a follow-up issue and the batch goes on

Date: 2026-12-20 · Status: Accepted · Amends [0192](0192-a-findings-route-that-runs-out-of-rounds-goes-stuck-with-the-open-findings.md) (a blocking Brett step's findings route that runs out of rounds no longer leaves the batch Stuck), [0319](0319-brett-s-survivors-are-listed-where-findings-are-and-a-blocking-brett-step-sends-them-back.md) (a blocking Brett step whose rounds are used up no longer leaves the batch Stuck) and [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (Deep-brew sends the survivors back once) · Amended by [2127](2127-a-batch-gets-one-mutants-send-back-and-nothing-in-its-round-sends-it-back-again.md), [2129](2129-the-search-for-an-issue-foedrum-opened-starts-an-hour-before-its-batch-was-ordered.md), [2132](2132-mutant-survivors-are-filed-at-the-merge-into-one-open-mutants-issue.md) and [2194](2194-a-skip-or-an-answer-counts-for-a-step-s-survivors-only-at-its-own-stop.md)

## Context

The maintainer decided on 20 December that a batch gets one mutants send-back: after it the step is skipped and the remaining survivors go into a follow-up issue.
The recipe said two rounds, and the third run of the step left the batch Stuck.
Every further round came from a person answering `fix` on that stop, one more mutants run each time.
In the token report of 17 to 20 December 18.9% of the Brewery's weekly tokens followed a mutants send-back, the biggest single cause of a re-run.

## Decision

The number of send-backs stays recipe config on the step: `onBlocked.findings.maxRounds`, one when it is left out, and one in Deep-brew's `mutants` step.
Only a blocking step's `onBlocked` route may leave it out, other routes need their number.

When a blocking Brett step ends blocked by its survivors and the route's rounds are used up, the batch goes on to the step after it instead of becoming Stuck.
A step whose every finding is under `.claude/` stays Stuck, as before: no brewer may change those files.
A blocked step that left no survivor, and one with no route, stay Stuck as they did.

The survivors of the attempt that ended the step at the cap go into one follow-up issue on the repository the step tested, labelled `enhancement` and `foedrum:brew`, with a line for each survivor, fifty at most and a count of the rest: its file and line, the mutant as a one-line diff, and the bug it plants, which a test must show.
Once the batch's pull request is open, a comment on it names the issue; a later round (a Taster's findings sending the batch back through the step) may file another issue, and every issue filed gets its comment.
Each is an effect through the idempotency ledger, found by its key before it is applied. The issue is due from the batch's state alone: the step's latest attempt is blocked by survivors, its route is out of rounds, no send-back of the step is still to be judged (the route counts a round as soon as it is scheduled, so the rounds look used up while the round runs), and the batch is neither Stuck at the step, nor cancelled, nor moved past the step by a person's skip or an answer to its findings.
A batch a person skipped past or answered a capped step before this change files nothing, and a skip or an ignore answer past one Stuck on `.claude/` findings files nothing either.
Text a model wrote goes into a fence after the filter for secrets, as the pull request's body does.

The follow-up carries the intake label as asked.
Whether the intake orders it depends on the Brewery's intake settings, which this record does not change.
The follow-ons of [the follow-on page](../design/recipes/follow-on-issues.md) still open only once every pull request merged and carry no recipe label.

## Consequences

A Brewery with its own copy of `recipes/deep-brew.jsonc` (or of any recipe with a blocking Brett step) must change nothing to keep working: a copy that says `"maxRounds": 2` still sends the survivors back twice and then files and goes on, where it stopped before.
To get the new default it sets `"maxRounds": 1` in its `mutants` step's `onBlocked.findings`, or leaves the number out.
A batch that was Stuck at the cap before this change stays Stuck until a person answers it, and one a person skipped past, answered or cancelled there gets no follow-up from this change.
The recipe schema file `schemas/recipe.json` marks the number as optional with the default 1 for `onBlocked.findings`.
