# 2387a. A learning batch proves only the sources of its own repository

Date: 2026-12-27 · Status: Accepted · Amends [1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md) (which source of a rule a prove attempt runs: only one of the learning batch's repository), [1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md) (the next source after an unrun proof is one of that repository too), [1192h](1192h-the-learning-list-marks-each-rule-by-its-proof-run.md) (a list with no proof only because of this check is marked, and a list with no prove attempt says nothing of luck) and [1193](1193-the-learning-list-asks-the-innkeeper-again-for-each-guidance-change.md) (which Innkeeper attempt of a guidance change counts: only one of that repository)

## Context

A prove attempt runs a source again, in the repository and under the brewer of the batch the source belongs to, with that batch's limits.
The sources of a proposal are cited by a cropper's model, so they may name a batch of any repository the store holds.
A learning batch of one repository that proves a source of another would run another repository's brewer, and break the hold that keeps a held batch's attempts inside its own repository.

## Decision

- **Its own repository only.** A learning batch with a repository of its own (a claimed issue's, a sub-order's, the one its stocktake recorded, or that of the batch whose handover opened its evaluation issue) proves only a source that ran in that repository.
  The source's repository is that of the worktree it ran in, the one it resumed included, and the two are compared without regard to letter case.
- **The same check everywhere a source is chosen.** The first source a rule cites, the Innkeeper's attempt of a guidance change, the next source after an attempt ended unrun and the proof marks of the list all read a source through it.
- **Nothing left is still asked.** Where a list is proved, a proposal whose sources all ran in another repository schedules no proof and its option says `proof: no provable source`, or, for a guidance change, `proof: no Innkeeper attempt to compare`.
  A list with no proof to run only because of this check is asked at once, with those marks where the command log has a `lessonRepeats`.
  A list asked with no prove attempt never says that a proof of a single run may be luck.
  A list of which no source is provable in any repository is asked as the crop wrote it, as before.
- **A Brewery order with no repository of its own** has none to keep to and proves sources of any repository.

## Consequences

- A learning batch of one repository never learns from a proof of another repository's batch; its list says so on the option.
- Where the learning batch has a repository of its own, a prove attempt's brewer and hold are that repository's.
- An existing Brewery needs to change nothing by hand: no configuration, recipe or stored event changes its form, and a prove attempt already scheduled keeps the source it was given.

## Alternatives considered

- **Keep proving a source of any repository**: the cropper's model would go on choosing which repository's brewer a prove attempt runs.
- **Wait until a batch loads a repository's own recipes and brewers**: the check is cheaper to have in place before those files count than to add once they run.
