# 2060. A curation names the layer of its rules, and the cropper reads every layer

Date: 2026-12-20 · Status: Accepted · Amends [1189](1189-the-learning-list-proposes-curating-the-house-yeast-merging-combining-and-retiring-rules.md) (the `learnings` input lists the rules of every layer, not of the Brewery layer alone, and a curation names its layer and is checked against it), [1190a](1190a-a-learning-list-proposal-names-the-repository-scope-and-field-it-is-written-to.md) (a curation has a `repo`, a combine too, and its option shows it) and [1190d](1190d-the-accepted-proposals-become-one-change-per-repository-and-one-in-the-brewery.md) (a curation goes to the layer it names, not to the Brewery's own) · Amended by [2090b](2090b-a-resumed-cropper-reads-the-rules-at-the-commit-its-session-recorded.md)

## Context
The cropper's `learnings` input listed the rules of the Brewery layer only ([ADR 1189](1189-the-learning-list-proposes-curating-the-house-yeast-merging-combining-and-retiring-rules.md)).
A repository keeps its rules in its own `.foedrum/house-yeast/` by default, so a Brewery without a `house-yeast/` folder gave its cropper no rule, and no curation was proposed.
An accepted curation could change only the Brewery's `house-yeast/<id>.md`.

## Decision
- The `learnings` input lists the active rules of every layer under a line that names the layer: `brewery`, or a repository by the `owner/name` the Brewery lists.
- A repository's rules are read with git in its clone at its base, as an attempt reads them: the commit of the cropper's checkout, so a rebuilt attempt reads what its original did; without a checkout, its base, or for a rebuild the commit its original's system map recorded.
  With `houseYeast: "brewery"` they are the Brewery's `house-yeast/<owner>/<name>/`.
- A repository whose rules cannot be read, or pass the size of one input, is left out with a line that says why.
- A `merge`, a `combine` and a `retire` name a layer in `repo`, `brewery` or one of the Brewery's repositories, and the store keeps it.
- A curation that names a rule its layer does not list is left out of the question and named, so one curation never mixes layers.
  A resumed attempt, which reads no inputs again, is held to the same rules, read again for the check.
- `planLearningChanges` writes a curation to the folder a new rule of its layer goes to, in the same change.

## Consequences
- The rules of each repository that keeps its own add to the part of the input the budget never cuts, so they leave less room for the older lines.
- `serve` reads no file at a learning clone's base yet, so an accepted curation of a repository's `.foedrum/house-yeast/` is left out with the reason that the base was not read, as any curation of a base `serve` does not read is.
- A curation that names a rule an earlier proposal of the same list would make is left out, since no layer lists it yet.
- No field is optional for data written before this change: nothing is published yet.
- Existing Brewery: a Brewery whose store holds a learning-list question with a curation holds a `lesson` without a `repo`, which the store and the state branch refuse: it starts with a new store and a new state branch. Any other Brewery needs nothing by hand.

## Alternatives considered
- **The id of a rule names its layer:** two layers may hold one id.
- **A curation that mixes layers fails the attempt:** one wrong proposal would cost the whole list a run.
