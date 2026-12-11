A brewer attempt records digests of the brewer file, inputs and rules it read

## Today

A later reader cannot tell whether two brewer attempts read the same: the same brewer file, the same order, the same comments, the same lens and the same rules (#278). An attempt's events name the rules it was given by id and the highest comment id its prompt held, never what they said, and an issue's body, a comment or a rule file can be edited after an attempt read it.

## What to build

- A new event, `attempt.read`, recorded right before the `step.finished` of an attempt that has digests. It holds the attempt's key and four required fields: `brewer`, `inputs`, `comments` and `rules`, each list empty when it has nothing.
- A digest is the SHA-256 of a text's UTF-8 bytes, 64 lowercase hex characters. The event holds no text.
- `brewer` digests the brewer file as the engine loaded it; `inputs` each input the brewer names, by its name, in prompt order; `comments` each comment of the order by its repository, issue and id; `rules` each house-yeast rule the plan gave the brewer, by its id.
- The plan makes them, the runner puts them on the attempt's end, `decide` records them with the `step.finished`, and the fold keeps them on the attempt as `read`.
- A decision record (ADR 1192a) says what each digest is of. A log written before the event has no `attempt.read`, and no migration is written.

A later sub-order, proof-marks, names the inputs that changed between a source attempt and its proof, from these digests.
