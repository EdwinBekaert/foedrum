# 1638. A rewind note reaches every later round of its step until a later rewind

Date: 2026-12-07 · Status: Accepted · Amends [0470](0470-foedrum-rewind-note-gives-the-rewound-step-s-brewer-what-a-person-wants-from-it.md) (the note reaches the rewound step's later rounds, not only the round the rewind scheduled) and [0481](0481-a-rewind-note-passes-a-commit-hash-and-follows-a-resume-of-its-round.md) (its consequence that a later round gets no note) · Amended by [0841e](0841e-a-hop-scout-is-given-no-person-s-note-on-the-order-and-no-route-s-findings.md) and [1832](1832-a-person-s-answer-and-rewind-notes-travel-with-the-batch-as-decisions.md)

## Context
[ADR 0470](0470-foedrum-rewind-note-gives-the-rewound-step-s-brewer-what-a-person-wants-from-it.md) gives a rewind's note to the round the rewind scheduled and to no later round of the step. On Brewery #187 a rewind to polish carried the note "put every test/integration/ file back as on main". Two rounds later a polish round cut the ADR chains from test/integration's comments, which an earlier round had put back as on main. Green ran the slow integration suite under load again, two greens timed out, and the batch went Stuck after about 18 hours. A second rewind with the same note was needed.

A note says what a person wants from a step. A later route to that step sends the step back for another reason, but the person's wish still holds.

## Decision
- **The note reaches every attempt of the rewound step from the one the rewind scheduled on:** a route's round, a fresh retry or answer, the attempt a continue schedules, a round after a recipe choice, and the round a person's fix answer schedules. The fold's `rewindAttempt` is the first such attempt, and `sinceRewind` tests an attempt against it.
- **It ends at the next rewind.** The latest rewind is the one whose note counts: a later rewind to the step with another note replaces it, one with no note ends it, and one to another step ends it for this step. Nothing else ends it, and the run's end is the batch's.
- **A later round's input says where the note comes from.** Its source reads `why step <step> runs again: a person rewound the batch to it in an earlier round, with this note`, so a route's input and the note beside it are not taken for one reason. The first round's source is as [ADR 0470](0470-foedrum-rewind-note-gives-the-rewound-step-s-brewer-what-a-person-wants-from-it.md) wrote it. The input sits after the route's, tagged as data, filtered and cut as before.
- **Its cap is its own.** Each input is cut to `MAX_ROUTE_INPUT_BYTES` on its own, so a later round holds up to that for the note beside the route's.
- **A resumed session is not told again.** A resumed attempt reads no input but why it runs again; its session holds the note it read.
- **A fix answer's own note takes the place of the rewind's in the round the answer schedules** ([ADR 0491](0491-a-findings-answer-is-kept-past-a-recipe-choice-and-a-resume-and-a-stop-that-offers-none-says-why.md)); a fix answer with no note leaves the rewind's note in that round, and the round after reads the rewind's note again. `step.scheduled`'s `rewound` mark still follows the rewind's round alone.

## Consequences
- A person's rewind note survives the routes that follow it, so a later round of the step does not undo what the note asked for.
- A step rewound once with a note carries it through every later round until a person rewinds again; a person who no longer wants it rewinds with another note or none.
- No event or schema changes: the note is already on `batch.rewound`, and `rewindAttempt` already names the first attempt.

## Existing Brewery
Nothing by hand. The brewers' prompts of a rewound step carry the note in later rounds; no configuration, recipe or file of a Brewery changes.

## Alternatives considered
- **Give the note to the rewind's round alone, as before.** The brewer of a later round does not know what the person asked for, as on Brewery #187.
- **End the note at the first later route.** The same loss, one round later.
- **Record the note on each later `step.scheduled`.** It would repeat a person's text in every event for what the fold already knows.
- **Give a fix answer's note beside the rewind's.** Two notes in one round would need a second input and a cap for the pair; the answer's note is for that round only and the rewind's returns after it.
