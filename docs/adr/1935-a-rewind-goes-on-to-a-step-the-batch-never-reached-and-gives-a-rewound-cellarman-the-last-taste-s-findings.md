# 1935. A rewind goes on to a step the batch never reached and gives a rewound Cellarman the last taste's findings

Date: 2026-12-19 · Status: Accepted · Amends [0025](0025-batch-lifecycle-stuck-reminders-and-rewind.md) (the step a rewind may go to) · Amends [0349](0349-a-group-s-round-back-carries-every-finding-of-the-round.md) (only a findings route brings a Taster's findings to a Cellarman) · Amended by [2214](2214-a-merged-batch-s-leftovers-go-into-one-issue-per-target-repository.md)

## Context
A rewind went only to a step the batch had scheduled before: the fold refused any other.
On batch #349 (#1873) implement's round ended with no commit while the code on the branch was finished, and `rewind 349 green` was refused because green was never scheduled, so only `skip`, the maintainer's command, got the batch on.
A Taster's findings reach a Cellarman only through a findings route, and a rewind schedules its step with no route.
On batch #352 (#1876) a rewind to implement after a taste round with findings gave the Cellarman none of them, and it stopped to ask which to answer.

## Decision
- A rewind to a step the batch never scheduled is accepted when every step before it on the recipe's line is finished: skipped or passed over by the recipe for this batch (its `when` is false, or it runs only when a route sends the batch to it), or an attempt of it succeeded, though a later one failed. A human gate counts only once a person approved its latest attempt, since a gate's attempt succeeds before anyone looks at the plan. A parallel group counts once each child does. The rewind schedules the step's first attempt, or the whole group's when it goes to a child.
- A step off the recipe's line, or one, or whose group, the batch skipped or the recipe passes over for it, is refused as before. A step past an unfinished one is refused with one line that names the first unfinished step.
- A Cellarman a rewind schedules gets the findings of the latest round before the rewind, of a Taster that reviews the change, that ended with findings, with the rounds of the steps next to it in a parallel group that did too, as its `route` input, held to the route input's limit. A Taster of a plan is none of them.
- Each finding carries what the batch did with it since: a disposition a findings route's brewer gave, or one a brewer with no route wrote after the round, such as a Cellarman an earlier rewind scheduled, and open when none did.
- No such round before the rewind: the attempt gets no findings input. A Cellarman round that no rewind scheduled gets none either.

## Consequences
- The rewind's input list changes with the batch's log, not with an event: no event field is added, and every old log replays as it did, since a fold that refused a step never scheduled had no such rewind in its log.
- The rewound Cellarman has no findings route, so none of its dispositions is a route's answer, and the next Taster of the run a rewind starts reads only that run's rounds.
- A rewind to the Gauger after a taste round with findings gives the Gauger none; only a Cellarman is given them.
- Code: `rewind` in `src/engine/decide.ts`, the fold of `batch.rewound` in `src/engine/fold.ts`, `roundsBeforeRewind` in `src/brewers/attempt-rounds.ts`, and the input list in `src/brewers/attempt-input-list.ts`.
