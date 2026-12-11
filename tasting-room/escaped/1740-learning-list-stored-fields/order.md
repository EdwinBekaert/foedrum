A learning-list proposal names the repository, scope and field it is written to

## Today

A proposal of the learning list has one free-text `scope` and no repository, and the store keeps only its id and sources. A person accepts a rule by its number, but nothing then says where the rule is written, which files it holds for, or how it is checked, and a guidance change does not say which of the three lines of a recipe's guidance it changes. What a person accepts has to be what is written, so the answer needs the fields in the store.

## What to build

- A rule has, beside its `id`, `text`, `recipe` and `sources`: `repo` (`brewery`, or the `owner/name` of one of the Brewery's repositories), `scope` (an object with `globs`, `language` and `lens`, each optional, as a house-yeast rule's scope is) and `ruleKind` (`structural` or `semantic`).
- A guidance change keeps its `scope` as one line of text, and has a `field`: `chooseWhen`, `notWhen` or `bestUsed`.
- `learningListOutDocOf` takes the names of the Brewery's repositories beside its recipes and refuses a rule whose `repo` is neither `brewery` nor one of them: a model's text never picks where a rule is written.
- The option of a rule shows its repository and the parts of its scope.
- The question's stored `lessons` keep every field of each proposal, so the writer of the next sub-order needs nothing from the option's line of text.

Done when: the stored question keeps every field of every proposal. Migration: none until the first publish.
