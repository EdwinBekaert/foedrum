# 1192h. The learning list marks each rule by its proof run

Date: 2026-12-12 · Status: Accepted · Amends [0908f](0908f-an-option-of-a-learning-list-quotes-the-evidence-of-its-sources.md) (an option of a rule also ends with the mark of its proof) and [1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md) (the list is asked with the crop's question plus these marks) · Amended by [1193](1193-the-learning-list-asks-the-innkeeper-again-for-each-guidance-change.md) and [1797c](1797c-a-proof-runs-with-the-inputs-it-can-make-and-the-list-names-those-that-changed.md)

## Context
A prove attempt ([1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md)) runs the source of a rule again with the rule added. The person who accepts the rule reads only the evidence of its sources, never whether the rule changed what the source did, nor what else differed between the two runs.

## Decision
- **The list is marked when it is asked.** Once every prove attempt of a list ended, decide asks the list with `withProofMarks`, a pure comparison of the folded store: the mark follows the evidence on the option of each rule. The question the crop's out doc gives has no mark, as no proof of its list has run; a batch that schedules no proof, and a command log given no `lessonRepeats`, ask the list as the crop made it.
- **The proof read is the one of the rule's id that ended last** among the prove attempts of this round of its list, that no stop cancelled; its source is the attempt it ran again, which the store must hold. Rule ids are the cropper's words, so another list's proof of the same id tested another text against another source and lends nothing.
- **`proof: mistake again`** when the proof handed over a handover line its source did (by its text), had a tool error of a tool family and prefix its source had, or was denied a call of a tool and prefix its source was denied; else **`proof: mistake gone`**. Then the proof's turns, and each input that differs from the source's, named: `brewer prompt changed since`, `issue text edited since` (the input `order`), `<input> changed since`, `comment <id> of <repo>#<issue> edited since`, `rule <id> changed since` (not the rule the proof added) and `model was <source's>, now <proof's>`. The inputs of one attempt alone (`retry`, `route`, `answers`, `rewind`, `answer-note`) are no change. The first eight are named and the rest counted.
- **`proof: no provable source`** for a rule none of whose sources a prove attempt can run, and `proof: "<reason>"` for a proof that ran nothing, a blocked one included, and `proof: stopped to ask a question` for one that asked: neither says again or gone. The reason is read for a secret, cut at 160 characters and JSON-quoted as handover evidence is, since a brewer's or git's text reaches the option, the status comment and later croppers' learnings. A guidance change or a curation has no mark.
- **At a `lessonRepeats` of 1** the question says a proof of a single run may be luck. The writers whose commands end or skip a proof give the command log the setting: the driver, which ends a proof, and `foedrum skip`, which leaves one out. The supervisor, serve's own log, `brew` and `resume` issue no such command, so they give none.

## Consequences
- The options are stored with the question and read back by later lists' learnings input ([0908f](0908f-an-option-of-a-learning-list-quotes-the-evidence-of-its-sources.md)): a mark lasts into them.
- A comparison of a proof with an unread source or with attempts that recorded no digests names no input.
- An existing Brewery need change nothing: foedrum.jsonc gains no key, and every writer of a store reads its `lessonRepeats` as before. Its lists show the marks once a recipe with a prove step ran; a list of a recipe with none is asked as the crop made it.

## Alternatives considered
- **Mark the question the crop's out doc gives.** No proof of that list has run then.
- **Add the tool errors to the receipt's counts.** Every reader of the counts would change; the comparison keeps them in the list.
