# 1192h. The learning list marks each rule by its proof run

Date: 2026-12-12 · Status: Accepted · Amends [0908f](0908f-an-option-of-a-learning-list-quotes-the-evidence-of-its-sources.md) (an option also carries the mark of its rule's proof) and Amends [1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md) (the list asked once its proofs ended is marked by them)

## Context
A prove attempt runs a rule's source again with the rule added ([1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md), [1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md)), and records what it read ([1192a](1192a-a-brewer-attempt-records-digests-of-the-brewer-file-inputs-and-rules-it-read.md)) and the errors by tool ([1192b](1192b-a-receipt-records-tool-errors-by-tool-family.md)). The person who accepts a rule by number sees none of it.

## Decision
- **An option of a rule ends with the mark of its latest proof that ran.** `proof: mistake again` when what its source left came back in the proof: a handover line, by its text; a tool error or a denied call, by its tool family and prefix, so a Bash `git` error does not answer a Bash `npm` error and another family answers none. Else `proof: mistake gone`. The turns of the proof follow, then each change since the source: `brewer prompt changed since`, `issue text edited since` (the input `order`), `<input> changed since`, `comment <id> of <repo>#<issue> edited since`, `rule <id> changed since` (never the rule the proof was given) and `model was <source's>, now <proof's>`, compared by the `attempt.read` digests and the receipt's model. The inputs of one attempt (`retry`, `route`, `answers`, `rewind`, `answer-note`) are no change. The first eight changes are named and the rest counted, `and N more changed`, and the proof's handover never shows.
- **A proof that ended with no result shows no mark of its own.** A proof a stop cancelled, or that ended asking a question, is skipped, so an earlier proof that ran shows. A proof that failed shows its reason, read for a secret, cut at 160 characters and JSON-quoted as a handover line is, since it is the brewer's or git's text and the option reaches a terminal, a comment and later croppers' prompts.
- **A rule none of whose sources a prove attempt can run says `proof: no provable source`**, once, after its evidence. A rule whose sources one can run but whose proof has not ended shows no mark. A guidance change and a curation run no proof and show none.
- **The latest proof is the one that ended last, of any list**: a rule is its id, so when this list's proof ran nothing the proof of an earlier list of the same id shows.
- **At a `lessonRepeats` of 1 the question says a proof of a single run may be luck.**
- **The marks are made when the list is asked, never when the crop's out doc is read.** The proofs are scheduled from the question that doc gave and end after it, so `decide` marks the stored question in `askProved` with `withProofMarks`, from the store as it is then. It does so when its context holds `lessonRepeats`, and the command log of every writer of the store gives it: the driver, the supervisor, `serve`, `brew`, the resume of a running step and the commands that change state, which read it from foedrum.jsonc (the default when it has none, none while it cannot be read). `learningQuestion` writes the same marks when it is given the store and the setting; the cropper's out doc passes neither, since no proof of its list has run.
- **`provableAttempt` and `ranIn`** moved: the first from decide to the list, which reads it for the marks, the second to its own module so the list reads it without a cycle; `session-resume` still exports it.

## Consequences
- The options a list stores are the crop's, unmarked, and the marks are in the question the batch sticks on, which every later list's `learnings` input reads back ([0908f](0908f-an-option-of-a-learning-list-quotes-the-evidence-of-its-sources.md)) and `foedrum stuck` and the status comment show.
- A list whose rules have no provable source at all is asked straight from the crop, with no mark.
- A rule's proof is found by its id in every batch of the store, so the scan grows with the store; it runs once when a list is asked.
- A comment added since the source is shown as edited, as an input or a rule one side lacks is shown as changed.
- Where foedrum.jsonc cannot be read a command that changes state asks a list unmarked; the other commands of the same file name the problem.

## Alternatives considered
- **Mark the question when the crop's out doc is read.** No proof of that list has ended then, so no mark could show.
- **Make the setting required in every command log.** Older tests build logs without it, and a Brewery without foedrum.jsonc has no setting to give.
- **Show the proof's handover.** It is a model's text that reaches no later prompt ([0340](0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md)); the marks are made of the engine's own words and the digests.
