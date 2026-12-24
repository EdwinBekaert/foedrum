# 1190a. A learning-list proposal names the repository, scope and field it is written to

Date: 2026-12-10 · Status: Accepted · Amends [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) (a rule's `scope` is an object, and a rule and a guidance change each have fields of their own) and [0908e](0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md) (the question's `lessons` keep those fields beside the id and sources) · Amended by [1725](1725-a-house-yeast-rule-says-why-it-exists-and-when-it-does-not-apply.md) and [2060](2060-a-curation-names-the-layer-of-its-rules-and-the-cropper-reads-every-layer.md)

## Context
A proposal of the learning list has one free-text `scope` and no repository, and the store keeps only its id and sources.
A person accepts a rule by its number, but nothing then says where the rule is written, which files it holds for, or how it is checked, and a guidance change does not say which of the three lines of a recipe's guidance it changes.
What a person accepts has to be what is written, so the answer needs the fields in the store.

## Decision
- A rule has, beside its `id`, `text`, `recipe` and `sources`:
  - `repo`: `brewery`, or the `owner/name` of one of the Brewery's repositories;
  - `scope`: an object with `globs` (at least one, each one line of at most 300 characters), `language` (a lower-case name) and `lens` (a lens by its name or by its folder and name), each optional, as a house-yeast rule's scope is ([house yeast](../design/house-yeast.md));
  - `ruleKind`: `structural` or `semantic`.
- A guidance change keeps its `scope` as one line of text, and has a `field`: `chooseWhen`, `notWhen` or `bestUsed`, the line of the recipe's guidance it changes. A merge and a retire are as they were.
- A combine writes a new rule to the Brewery, so it has a `scope` object and a `ruleKind` as a rule has, and no `repo`; the option of a combine shows the parts of its scope.
- `learningListOutDocOf` takes the names of the Brewery's repositories beside its recipes, and refuses a rule whose `repo` is neither `brewery` nor one of them, at its `repo`: the repository a rule names decides where it is written, so a model's text never picks it.
  The cropper has the `repositories` input to choose from.
- The option of a rule shows its repository and the parts of its scope: `<n>. rule: <text> (<repo>: globs <a>, <b>; language <l>; lens <n>)`, or `(<repo>: everywhere)` for a scope of none. The option of a guidance change and of a curation shows its line of text as before.
- The question's `lessons` keep each proposal whole, by its `kind`: a rule its `text`, `sources`, `repo`, `scope`, `ruleKind` and `recipe`; a guidance change its `text`, `sources`, `recipe` and `field`; a merge and a retire their `text` and `rules`; a combine also its `scope` and `ruleKind`. A key a kind does not have is refused. `Lesson` is read through the same schemas, so a stored `repo`, `lens` or `field` is as checked as the out doc's.

## Consequences
- The stored event and `schemas/event.json`, `schemas/step-outcome.json` change, and the cropper's out doc no longer reads a rule with a text `scope`.
- `Repo` moves from `events.ts` to `ids.ts` (still exported from `events.ts`), since `lesson.ts` reads it and `events.ts` reads the lesson.
- A rule's `globs` have no cap on their count, since the default prompts' limits are those the schema sets, and a limit is added with the prompt that states it.
- No field is optional for data written before this change: nothing is published yet. A `Lesson` is a union on its `kind`, so each kind holds exactly its own fields, all required.
- Existing Brewery: a Brewery whose store holds a learning-list question, which `serve` opens every 4 weeks ([1191](1191-serve-opens-a-learning-issue-every-4-weeks-and-the-rack-issue-once-its-list-is-asked.md)), holds `lessons` of the old shape: the store and the state branch refuse that event as invalid and stop. Nothing reads it again, since no migration is written before the first publish, so such a Brewery starts with a new store and a new state branch. A Brewery without a learning-list question in its store needs nothing by hand.

## Alternatives considered
- **One free-text scope with the repository in it:** the engine would parse a model's text to pick a repository to write to.
- **A brewer step after the answer that turns the accepted lines into files:** a second copy of what the person accepted could drift from it.
