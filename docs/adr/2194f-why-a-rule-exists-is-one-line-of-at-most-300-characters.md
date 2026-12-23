# 2194f. Why a rule exists is one line of at most 300 characters

Date: 2026-12-22 · Status: Accepted · Amends [1725](1725-a-house-yeast-rule-says-why-it-exists-and-when-it-does-not-apply.md) (a rule's `because` has one limit wherever it is kept: one line of at most 300 characters, not blank) · Amended by [2202a](2202a-doctor-names-the-invalid-house-yeast-rule-files.md)

## Context

`because` had more than one rule: a rule file and a candidate took any text that was not blank, the learning list one line of at most 300 characters, and a stored lesson up to 300 characters with line breaks.
Every rule file of Foedrum's `.foedrum/house-yeast/` and every candidate recorded for it already fitted the learning list's rule.

## Decision

- One schema, `Because` in `src/schemas/lesson.ts`, says what a `because` is: one line, not blank, of at most 300 characters.
- A rule file, a candidate, a proposal of a learning list and a stored lesson all take it.

## Consequences

- A rule file whose `because` has a line break or is longer than 300 characters is listed as invalid and reaches no brewer, and the attempt's `step.finished` records its path.
- A candidate line with such a `because` is read as invalid.
- **By hand in an existing Brewery:** shorten such a `because` to one line of at most 300 characters, in each rule file under `house-yeast/` and `.foedrum/house-yeast/` and in each line of a candidates file.
  `foedrum doctor` names no such file.
- A stored lesson needs nothing: the learning list, which wrote it, already held it to this rule.

## Alternatives considered

- **Keep a looser rule for rule files:** a rule written by hand could then not be proposed again, as a `combine` or a lesson, with the same text.
