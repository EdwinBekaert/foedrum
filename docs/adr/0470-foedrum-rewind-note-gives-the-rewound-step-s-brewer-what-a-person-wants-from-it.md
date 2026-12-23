# 0470. `foedrum rewind --note` gives the rewound step's brewer what a person wants from it

Date: 2026-11-28 · Status: Accepted · Amends [0128](0128-an-attempt-a-route-schedules-gets-what-sent-it-back.md) (one more input, after the route's, for the attempt a person's rewind schedules) and [0025](0025-batch-lifecycle-stuck-reminders-and-rewind.md) (what `rewind` records) · Amended by [0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md), [0481](0481-a-rewind-note-passes-a-commit-hash-and-follows-a-resume-of-its-round.md), [0841e](0841e-a-hop-scout-is-given-no-person-s-note-on-the-order-and-no-route-s-findings.md) and [1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md)

## Context
`foedrum rewind <n> <step> <owner/name>=<commit>` takes a Stuck batch back to a step at a commit and records `batch.rewound` with the step and the commits ([ADR 0025](0025-batch-lifecycle-stuck-reminders-and-rewind.md)). The step's next attempt is scheduled with no route, so [ADR 0128](0128-an-attempt-a-route-schedules-gets-what-sent-it-back.md)'s input does not reach it: the brewer is not told why a person sent the work back. A rewind to `implement` after a Taster's findings ran a Cellarman that did not know them, and the way out each time was a hand commit and a rewind past the fix.

## Decision
- **`--note "<text>"` is an option of `rewind`.** It is what the person wants from the step. A blank note is refused, as a command-line error and again by `decide`.
- **It is recorded on `batch.rewound`** as the optional `note`, and the fold keeps it on the batch's rewind. A rewind with no note records and folds as before.
- **It reaches the rewound step's brewer as one tagged input of its own**, named `rewind`, after the route's input: its source is `why step <step> runs again: a person rewound the batch to it, with this note`, and its text is the note alone (`rewindNoteOf`, `src/brewers/attempt-plan.ts`).
- **Only the round the rewind scheduled gets it**, for the latest rewind and the step it went to: the attempt it scheduled, and a fresh retry or answer of it, as such an attempt gets a route's input ([ADR 0325](0325-a-step-counts-its-attempts-per-round.md)). The fold keeps the number of the attempt the rewind scheduled (`rewindAttempt`), which a later recipe choice does not change, so a later route to the step, a round under another recipe, and the other children of a parallel group the rewind runs again get none.
- **Cut and filtered as any person's text is.** It is held to `MAX_ROUTE_INPUT_BYTES`, keeping its start and never half a character, and each line that looks like a secret is replaced by a fixed line. It is untrusted data between the prompt's nonce tags like every input (ADR 0128, [ADR 0041](0041-untrusted-input-in-per-prompt-nonce-tags.md)).
- **A rewind to a check step or an action takes no note.** No brewer runs there, so `decide` refuses it, naming the step, with why. The recipe answers whether a step is a check (`Recipe.check`) as it answers whether it is an action.

## Consequences
- A person who rewinds to `implement` after a Taster's findings can say what to fix, and the Cellarman sees it.
- The event schema and `schemas/event.json` gain one optional field; no migration, since a rewind with no note is unchanged.
- The note is a person's text in a brewer's prompt, as an answer is: the nonce tags keep it data, and the secret filter and the limit bound what it holds.

## Alternatives considered
- **A comment on the Brewery issue the brewer reads.** It reaches no step in particular and goes through intake's filters for comments, not the command's.
- **Give the note to every attempt of the step after the rewind.** A later route's input, with its own reason, would then carry a note about an earlier round.
- **Frame the note in the input** ("the person says"). The source attribute of the tag already says where it comes from; the text stays the person's.
