# 1192e. A prove step proves each kept rule before the list is asked

Date: 2026-12-10 · Status: Accepted · Amends [0908e](0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md) (a source counts when the store records that attempt; a prove attempt is no source) and Amends [0908d](0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md) (the learnings input leaves a prove attempt out) · Amended by [1192f](1192f-a-proof-whose-source-issue-changed-asks-the-engineer-to-continue-or-skip.md), [1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md), [1192h](1192h-the-learning-list-marks-each-rule-by-its-proof-run.md) and [1193](1193-the-learning-list-asks-the-innkeeper-again-for-each-guidance-change.md)

## Context
A learning list offers a rule on the batches that cite it, which a cropper's model wrote. Nothing runs the rule against an attempt that already happened before a person is asked to accept it. The attempt that runs a rule again is a later change; the step that schedules it, and the event that says which attempt it runs, come first.

A rule's sources are a model's text. A source that names an attempt of another recipe, one that never finished, one that has no commit or recorded no `attempt.read`, or one that is itself a prove attempt is not an attempt a prove attempt can run again.

## Decision
- **A step kind `prove`** (`{ "id": …, "prove": "<step>" }`, with an optional `when`) names an earlier step. The loader refuses a `prove` that names a step without `"chooses": "proposals"`, and one that does not come right after it, since the answer goes on after the prove step. The step after a step passes over a prove step, as it does over a step a person's choice schedules, and a route may not go to one, so only the end of a list schedules a prove attempt. The recipe answers `proveStep(<step>)` with the prove step's id.
- **A required event `proof.chosen { batchId, stepId, attempt, proposal, source }`** names, for a scheduled attempt of the prove step, the proposal it proves and the `{ batch, step, attempt }` it runs again. decide records it right after the `step.scheduled` it names, and the fold refuses it for an attempt that is not scheduled. The folded attempt keeps it as `proof`: an attempt with a `proof` is a prove attempt.
- **When the step that asks a list ends asking it, decide schedules one prove attempt for each rule** of its list, never for a guidance change or a curation, with the first source the rule cites that is provable: a finished attempt of the recipe the rule names, with a commit, that recorded an `attempt.read`, and is no prove attempt. A rule with no provable source gets none. With no prove attempt scheduled, the list is asked at once, as before.
- **The list's question holds its rules**: `rules`, the id and the recipe of each rule, beside `lessons`, so decide reads them from the question the step ended with and needs no out doc.
- **The list is asked once no prove attempt is left to end**, with the question the list's step ended with, and its answer goes on to the step after the prove step.
- **The prove attempts of one step run side by side**: the admission lets an attempt with a `proof` start or finish whatever the step's latest attempt is, and the supervisor, `expire`, `lose` and the new deadline a continue or a driver's first take gives a waiting attempt reach each unfinished one, so each has its deadline. The event store keeps each deadline by step and attempt, and a later attempt of a step leaves the deadline of a prove attempt in place, which `proof.chosen` marks; it replaces that of any other.
- **Each rule has retries of its own, in each round of its list**: a retry counts only the attempts that prove the same proposal since the latest attempt of the list's step started, so the attempts of the other rules and of an earlier round never use up a rule's retries. The folded attempt keeps how many attempts of the batch had started when its proof was chosen, which dates it against the list's.
- **A person's retry, answer or continue of a prove step schedules again each rule of the round whose latest attempt did not succeed**, as a Stuck names a step and not the attempt that stopped it, and abandons the others still running. The attempt that ended keeps its mark (a retry, an answer), and the fold refuses a second `proof.chosen` for one attempt.
- **A skip of a stuck prove attempt asks the list**, with its remaining rules unproved, as the end of the last prove attempt does.
- **A prove attempt stays out of the learnings**: `learningsInput` writes no handover, receipt or house-yeast line of one, and `recordedSources` drops a source that names one, so what a proof hands over never reaches a cropper. Every later attempt of a prove step (a retry, an answer, a continue) records the `proof.chosen` of the attempt it follows, and no rewind or route goes to the prove step, so no attempt of it lacks one.
- **The prove step's `when` holds**: when it is false, decide records `step.skipped` for it, schedules no prove attempt and asks the list at once.

## Consequences
- No shipped recipe has a `prove` step yet, and nothing starts a prove attempt: the attempt that runs a rule again, and a hold for a changed order, are later changes. Until then a recipe that names the step would wait on attempts nothing runs.
- A person's stop of a step with several attempts at once is read by the later change that runs them; a retry of a prove attempt proves what the attempt it retries proved.
- The fold and the admission read no recipe, so they cannot refuse a `proof.chosen` on a step that is no prove step: decide records one only for the attempts of a prove step it schedules.
- The source a prove attempt runs is chosen from the store, never from the model's text alone.

## Alternatives considered
- **Read each rule's kind and recipe from the option text.** The option line holds the kind and not the recipe, and it is text a model wrote; a field the engine builds is the one source.
- **Put `kind` and `recipe` into `lessons`.** A lesson is what the store keeps to tell a left-out proposal by id and source; adding fields there changes every stored list.
- **Ask the list first and prove the accepted rules.** The proof is for the person's decision, so it runs before the question.
