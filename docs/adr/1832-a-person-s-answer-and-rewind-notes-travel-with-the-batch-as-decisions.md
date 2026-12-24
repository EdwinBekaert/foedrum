# 1832. A person's answer and rewind notes travel with the batch as decisions

Date: 2026-12-13 · Status: Accepted · Amends [1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md) (a note also reaches every later attempt of the batch, of any step, as a decision) and [1679](1679-foedrum-answer-takes-a-note-on-every-answer-and-each-stop-names-its-exact-line.md) (a choice of proposals' note, which reached no later round or step, now reaches them among the decisions) · Amended by [0841b](0841b-only-the-hop-scout-reaches-the-web-and-it-is-given-the-outside-questions-alone.md) and [2107b](2107b-the-decisions-section-names-who-typed-each-entry-as-the-event-recorded-it.md)

## Context
An answer's `--note` reaches only the round it schedules ([ADR 1679](1679-foedrum-answer-takes-a-note-on-every-answer-and-each-stop-names-its-exact-line.md), [ADR 0491](0491-a-findings-answer-is-kept-past-a-recipe-choice-and-a-resume-and-a-stop-that-offers-none-says-why.md)), and a rewind's note only the rounds of the rewound step ([ADR 1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md)).
On Brewery #322 a fix answer's note named the rule to build: cut the rewind at the git ancestry of the base.
The fix round built it.
The next implement round rebuilt the change without it, two taste rounds judged the change by the old rule, and the pull request opened without the decided rule.
Review rounds and a person's catch put it back.

A note says what a person decided.
That decision holds for the whole batch, not only for the round that read it first.
[ADR 1679](1679-foedrum-answer-takes-a-note-on-every-answer-and-each-stop-names-its-exact-line.md) kept a choice of proposals' note from later rounds, since a later round is sent back for another reason; #322 shows that a later round which does not know a decision undoes it, whatever sent it back.

## Decision
- **The fold keeps every note as a decision.** `batch.decisions` holds the note of each answer (`batch.resumed` with `action: "answer"`) and of each rewind (`batch.rewound`) in the order they came, with which of the two gave it. No event or schema changes: both events already carry the note.
- **Every later attempt of the batch reads them all.** The engine gives every brewer attempt of the batch, of any step and of every brewer, the `decisions` input: each decision as `Decision <n>, given with an answer` or `with a rewind`, the newest marked `the newest`, then the note, filtered for secret-looking lines as any person's note is. It sits after the `rewind` and `answer-note` inputs, tagged as data. An attempt planned before a decision does not read it: the plan is built when the attempt starts.
- **A note read elsewhere stays among them.** The round a fix answer, a rewind or a choice of proposals schedules reads its note in its own input too. The decisions keep it in its place, so a newer note never sits in one input while the older one it replaces sits in another, and an earlier note with the same text keeps its place.
- **Newest last, and a later one replaces an earlier one it contradicts.** The input's source says so, and that each brewer applies a decision where it concerns its step's work: a note may be meant for one step or one round, such as which tests to rewrite or an answer about the environment, and binds no other brewer to it.
- **The brewers keep them where they apply.** The Gauger and the Cellarman do not undo a decision that concerns their work, the Cellarman's own rules still holding, such as keeping the Gauger's tests; the Finers change nothing that would undo one; a Taster raises no finding that only asks to undo a decision, while a change that does not do what a decision about it says is a finding.
- **The newest stay past the limit.** The input holds up to `MAX_ROUTE_INPUT_BYTES`: past it the oldest whole decisions are left out first, and its first line says how many; the newest always stays, cut when it alone is past the limit.
- **They last until the batch ends.** A later rewind or recipe choice ends none; a person who changes their mind gives a new note, which comes later and replaces what it contradicts.
- **A rebuilt attempt does not read them.** A proof's rebuild makes none of the engine's own inputs after the brewer's, so `decisions` joins the inputs a proof never reads.
- **A resumed session is not told again.** A resumed attempt reads no input but why it runs again; its session holds what it read.

## Consequences
- A note given once reaches every later round, step and Taster of its batch, so a later round no longer rebuilds what a person decided against, and a Taster no longer holds a change to a rule a person replaced.
- The round a note schedules reads it twice: in its own input and among the decisions.
- Every later prompt of a batch with notes holds them, up to `MAX_ROUTE_INPUT_BYTES` more.
- The `rewind` input of [ADR 1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md) and the `answer-note` input of [ADR 1679](1679-foedrum-answer-takes-a-note-on-every-answer-and-each-stop-names-its-exact-line.md) stay as they are: each still says why its round runs.

## Existing Brewery
Nothing by hand. A Brewery that keeps its own copy of a default brewer file (`brewers/gauger.md`, `cellarman.md`, `taster.md`, `finer-fine.md`, `finer-polish.md`) gets the `decisions` input in every prompt but no line that names it; copy the new line from Foedrum's default to use it by name.

## Alternatives considered
- **A new event for a decision.** It would repeat the note `batch.resumed` and `batch.rewound` already record.
- **Give the note to every later round of the answered step alone, as a rewind's is.** On #322 the Tasters, another step, judged the change by the old rule.
- **Leave out of the decisions a note the attempt reads in another input.** A rewind's newer note then sat in the `rewind` input while the decisions held only the older note it replaced; and matching by text dropped an earlier note with the same words.
- **Take the note out of its own input instead.** The `rewind` and `answer-note` inputs say why their round runs, which the decisions do not.
- **Cut the joined text at the limit.** The cut falls on the newest decisions, the ones that count most.
- **Call every decision settled for every brewer.** A note meant for one step, such as a rewind to the Gauger's step that rewrites tests, would bind the Cellarman against its own rule to keep them.
