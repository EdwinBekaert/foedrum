# 2211. An owner folder of house-yeast/ that cannot be listed is named in the repository layer

Date: 2026-12-23 · Status: Accepted · Amends [0169](0169-house-yeast-rules-reach-a-batch-s-brewers-by-scope-and-lens.md) (an owner folder that cannot be listed is left out as invalid, with its own path) and [2202a](2202a-doctor-names-the-invalid-house-yeast-rule-files.md) (`foedrum doctor` names that folder too)

## Context

The Brewery keeps a repository's rules in `house-yeast/<owner>/<name>/`.
A `house-yeast/` or a `<name>/` folder that could not be listed was named, but an `<owner>/` folder that could not be listed was skipped without a word.
Its rules reached no brewer, no attempt recorded it and `foedrum doctor` reported nothing.

## Decision

- An owner folder that cannot be listed is named by its own path, `house-yeast/<owner>`, with why. The other owners are still read. Only a missing folder is skipped.
- It belongs to the repository layer of each of that owner's repositories whose rules the Brewery keeps, whatever the case of its name, and never to the Brewery layer. An attempt in one of them records it among the invalid.
- The Brewery layer takes from `house-yeast/` only its `.md` files, and `house-yeast/` itself when it cannot be listed.
- `foedrum doctor` names the folder with its reason.

## Consequences

- **By hand in an existing Brewery:** nothing, unless `foedrum doctor` names a folder; then make it listable.
- An attempt in a repository that keeps its own rules does not record the folder; only `foedrum doctor` names it.

## Alternatives considered

- **The Brewery layer:** the folder holds no rule of that layer, and every repository's attempts would record a folder only one owner's repositories read.
- **Refuse the plan:** an invalid rule file refuses none.
