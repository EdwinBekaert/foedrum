# 2269b. One object answers for recipes, brewers and lenses

Date: 2026-12-26 · Status: Accepted

## Context

The engine and the commands find a recipe, a brewer or a lens by its name, in many places.
Each asked by the name alone, so none said which repository, at which commit, the batch it asked for works in.
Which file answers to a name could not come to depend on either without changing every place again, one kind at a time.

## Decision

- **One object gives all three** (`shelfOf`, `src/engine/shelf.ts`), over the files the Brewery loads: its own file before the default of its name.
  A recipe names brewers and a brewer reads lenses, so the three are found by one rule: a batch never gets a recipe asked one way and its lens another.
- **Each is asked with a repository and a commit, or with neither.**
  A batch asks with its own repository, or the Brewery's only one, and with a commit only where one is recorded already: a claimed pull request's head and a stocktake's commit (`askedOf`).
  Nothing new is recorded in an event.
- **Every lookup for a batch goes through it**, a step's lens text and a brewer's lens input among them.
  The checks of a recipe's steps are asked with the same, since they are the recipe's.
  What runs outside every batch asks with the Brewery's only repository.
- **It answers from what is loaded**, so `decide` asks it without waiting and reads no file.
- **What a new choice may take** (`offers`) holds no name the Brewery turned off, of any kind; a batch already on one still gets it ([2269a](2269a-a-brewery-can-turn-off-a-recipe-brewer-or-lens-in-foedrum-jsonc.md)).

## Consequences

- Nothing behaves differently: today the answer is the same whatever it is asked with.
- A new lookup of one of the three by name says what it asks with.
- The reports over the whole Brewery, of brewers and of lenses, and `foedrum doctor` are about no one batch, and ask with neither.

## Alternatives considered

- **One lookup for each kind, each with its own rule:** three places would say which repository and commit count and what is turned off, and they could disagree.
- **Recording a commit for every batch to ask with:** a new event field and a read of git, for an answer that does not depend on it.
