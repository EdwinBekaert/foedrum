# 2202a. Doctor names the invalid house-yeast rule files

Date: 2026-12-23 · Status: Accepted · Amends [2194f](2194f-why-a-rule-exists-is-one-line-of-at-most-300-characters.md) (`foedrum doctor` names a rule file whose `because` is invalid) and [0169](0169-house-yeast-rules-reach-a-batch-s-brewers-by-scope-and-lens.md) (`foedrum doctor` lists an invalid rule file) · Amended by [2211](2211-an-owner-folder-of-house-yeast-that-cannot-be-listed-is-named-in-the-repository-layer.md)

## Context

An invalid rule file reaches no brewer, and only an attempt's `step.finished` recorded its path.
After 2194f narrowed what a `because` may be, a Brewery had to search its rule files itself.

## Decision

- `foedrum doctor` names each invalid house-yeast rule file, with the reason an attempt would leave it out: those directly in the Brewery's `house-yeast/` and in each of its `<owner>/<name>/` folders, and those of `.foedrum/house-yeast/` of each repository that keeps its own rules, read with git in its clone at `origin/<base>`.
- Each is an optional problem, so the exit code does not change.
- A repository whose rules are not read (no clone yet, a git call that fails, or rules larger than one input) is said to be unread, with why, under the notices.
- A path, a reason and git's answer are printed with their control characters and line breaks escaped.

## Consequences

- **By hand in an existing Brewery:** run `foedrum doctor`, then fix or remove each rule file it names; it changes none itself.
- Doctor reads each clone as it is and fetches no branch, so it can name a file the next fetch shows as fixed.
- Candidate lines are not rule files: doctor does not name an invalid one.

## Alternatives considered

- **Required problems:** an invalid rule file stops no brewer, so it must not stop `foedrum serve`.
