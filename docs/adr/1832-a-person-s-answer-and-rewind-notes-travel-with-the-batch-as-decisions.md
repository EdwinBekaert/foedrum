# 1832. A person's answer and rewind notes travel with the batch as decisions

Date: 2026-12-13 · Status: Accepted · Amends [1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md) (a note also reaches every later attempt of the batch, of any step, as a decision)

## Context
An answer's `--note` reaches only the round it schedules ([ADR 1679](1679-foedrum-answer-takes-a-note-on-every-answer-and-each-stop-names-its-exact-line.md), [ADR 0491](0491-a-findings-answer-is-kept-past-a-recipe-choice-and-a-resume-and-a-stop-that-offers-none-says-why.md)), and a rewind's note only the rounds of the rewound step ([ADR 1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md)).
On Brewery #322 a fix answer's note named the rule to build: cut the rewind at the git ancestry of the base.
The fix round built it.
The next implement round rebuilt the change without it, two taste rounds judged the change by the old rule, and the pull request opened without the decided rule.
Review rounds and a person's catch put it back.

A note says what a person decided.
That decision holds for the whole batch, not only for the round that read it first.

## Decision
- **The fold keeps every note as a decision.** `batch.decisions` holds the note of each answer (`batch.resumed` with `action: "answer"`) and of each rewind (`batch.rewound`) in the order they came, with which of the two gave it. No event or schema changes: both events already carry the note.
- **Every later attempt of the batch reads them.** The engine gives every brewer attempt of the batch, of any step and of every brewer, the `decisions` input: each decision as `Decision <n>, given with an answer` or `with a rewind`, then the note, filtered for secret-looking lines as any person's note is, the whole cut to `MAX_ROUTE_INPUT_BYTES`. It sits after the `rewind` and `answer-note` inputs, tagged as data, and its source says each decision is settled and not to be undone. An attempt planned before a decision does not read it: the plan is built when the attempt starts.
- **No note twice.** A note the attempt already reads in another input (its step's answers, its `rewind` input, or its choice of proposals) is left out of `decisions`; no input is given when none is left.
- **The brewers keep them.** The Gauger and the Cellarman build what each decision says and never undo it, the Finers change nothing a decision settles, and a Taster raises no finding that only asks to undo a decision, while a change that does not do what a decision says is a finding. A later decision wins over an earlier one it contradicts.
- **They last until the batch ends.** A later rewind or recipe choice ends none; a person who changes their mind gives a new note, which comes later and wins.
- **A rebuilt attempt does not read them.** A proof's rebuild makes none of the engine's own inputs after the brewer's, so `decisions` joins the inputs a proof never reads.
- **A resumed session is not told again.** A resumed attempt reads no input but why it runs again; its session holds what it read.

## Consequences
- A note given once reaches every later round, step and Taster of its batch, so a later round no longer rebuilds what a person decided against, and a Taster no longer holds a change to a rule a person replaced.
- Every later prompt of a batch with notes holds them, up to `MAX_ROUTE_INPUT_BYTES` more.
- The `rewind` input of [ADR 1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md) stays as it is: it still says why its step runs again.

## Existing Brewery
Nothing by hand. A Brewery that keeps its own copy of a default brewer file (`brewers/gauger.md`, `cellarman.md`, `taster.md`, `finer-fine.md`, `finer-polish.md`) gets the `decisions` input in every prompt but no line that names it; copy the new line from Foedrum's default to use it by name.

## Alternatives considered
- **A new event for a decision.** It would repeat the note `batch.resumed` and `batch.rewound` already record.
- **Give the note to every later round of the answered step alone, as a rewind's is.** On #322 the Tasters, another step, judged the change by the old rule.
- **Give every decision, a note the attempt reads elsewhere too.** The same text twice in one prompt costs tokens and tells the brewer nothing more.
