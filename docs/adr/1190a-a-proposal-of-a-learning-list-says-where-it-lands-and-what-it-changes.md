# 1190a. A proposal of a learning list says where it lands and what it changes

Date: 2026-12-10 · Status: Accepted · Amends [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) (a proposal is `id`, `kind`, `text`, `scope`, `recipe` and `sources`: it now names its target, its change and what it replaces), [0908e](0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md) (a left-out proposal is matched by its id or a source: it is matched by a replaced rule's id too) and [0908f](0908f-an-option-of-a-learning-list-quotes-the-evidence-of-its-sources.md) (an option is `<n>. <kind>: <text> (<scope>)` and its evidence: its change and target come between)

## Context
A proposal said what a rule or a guidance change was, never where it lands or what it does to a rule that exists, so a person accepting one by its number could not tell a new rule from a merge of two.
The cropper's out doc is a model's text, and a later step writes files from its target, its replaced ids, its lens and its language.

## Decision
- A proposal has a `target`: `brewery`, or the `owner/name` of a repository the Brewery lists, exactly as listed. `learningListOutDocOf` takes the Brewery's repositories and refuses any other target at its `target`, so a path or an unlisted repository never reaches a writer.
- It has a `change` of `new`, `merge`, `combine` or `retire`, and `replaces`, a list of the ids of the rules it replaces, each one path segment: none for `new`, one for `merge` or `retire`, two or more for `combine`. A list of another length is refused at `replaces`, and an id that is not one path segment at its place in it.
- A rule has a `ruleKind` of `structural` or `semantic`, the kind its file holds, and may have a `lens` and a `language` as a rule file's scope has them. A guidance change has none of the three: each is refused at its own field.
- An option says its change and target after its scope, `[<change> on <target>]`, before its evidence.
- The check counts a proposal that replaces a rule against that rule's left-out record too, so a merge does not bring back what a person left out until later batches cite it.
- The cropper reads the Brewery's repositories as an input to know the targets it may name.

## Existing Brewery
A Brewery that keeps its own `cropper.md` must add the `repositories` input and the fields `target`, `change`, `replaces` and, on a rule, `ruleKind` to its prompt and its example. Until it does, each out doc of its cropper fails retryably, naming the missing field, until its attempts run out. A Brewery that uses the default cropper need do nothing.

## Consequences
- An out doc of a cropper written before this has none of the fields and fails retryably, as the ADRs before the first publish allow.
- The proposals a later step writes as files take their folder from a target the load already holds to the Brewery's list.

## Alternatives considered
- **A target that names any `owner/name`:** a later step would then write into a repository the Brewery does not hold.
- **A `ruleKind` kept optional, `semantic` when left out:** a rule's kind decides how it is checked, so a model that forgot it would choose silently.
- **A field naming which of a recipe's three guidance lines a guidance change replaces:** the order names none, so a writer that needs it adds it with its own order.
