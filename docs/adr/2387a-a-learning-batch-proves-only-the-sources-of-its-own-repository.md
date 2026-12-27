# 2387a. A learning batch proves only the sources of its own repository

Date: 2026-12-27 · Status: Accepted · Amends [1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md) (which source of a proposal a prove attempt runs: only one of the learning batch's repository)

## Context

A prove attempt runs a source again, in the repository and under the brewer of the batch the source belongs to, with that batch's limits.
The sources of a proposal are cited by a cropper's model, so they may name a batch of any repository the store holds.
A learning batch of one repository that proves a source of another would run another repository's brewer, and break the hold that keeps a held batch's attempts inside its own repository.

## Decision

- **Its own repository only.** A learning batch whose repository is its own (a claimed issue's, a sub-order's, the one its stocktake recorded) proves only a source that ran in that repository.
  The source's repository is that of the worktree it ran in, the one it resumed included, and the two are compared without regard to letter case.
- **The same check everywhere a source is chosen.** The first source a rule cites, the Innkeeper's attempt of a guidance change, the next source after an attempt ended unrun and the proof marks of the list all read a source through it.
- **Nothing left is still asked.** A proposal whose sources all ran in another repository schedules no proof and its option says `proof: no provable source`, or, for a guidance change, `proof: no Innkeeper attempt to compare`.
  A list of which no source is provable in any repository is asked as the crop wrote it, as before.
- **A Brewery order with no repository of its own** has none to keep to and proves sources of any repository.

## Consequences

- A learning batch of one repository never learns from a proof of another repository's batch; its list says so on the option.
- A prove attempt's brewer and hold are always the learning batch's repository's.
