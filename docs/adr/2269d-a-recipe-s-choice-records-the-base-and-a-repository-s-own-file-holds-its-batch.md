# 2269d. A recipe's choice records the base, and a repository's own file holds its batch

Date: 2026-12-27 · Status: Accepted · Amends [0066](0066-the-task-tree-continues-from-the-latest-succeeded-attempt.md) (before any step committed, a batch's attempt starts at the base commit its recipe's choice recorded, not at the base as it is then) and [2269c](2269c-a-repository-s-own-folder-is-a-third-place-for-recipes-brewers-and-lenses.md) (the load does bound a project's brewer: it refuses a rule that names a path outside the worktree)

## Context

A repository's own files are written by whoever merges into it (ADR 2269c).
A brewer file names tool rules, inputs and a prompt, and its lens reads earlier steps' plans and out docs.
With no limit they reach paths, shell commands and the text of other repositories, which the pull request can then publish.
The files are read at one commit, and the batch has to build on that same commit, or it is brewed by files its code does not have.

## Decision

- **The choice of a recipe records the base.** For an order of one repository, `batch.recipe_chosen` holds the base commit as it is then, and the batch's first attempt starts there.
  A later choice records the base again, unless an attempt of the batch already committed.
  A stocktake and a claimed pull request keep the commit they record themselves.
- **The load refuses a path outside.** A project's brewer with an `allow` rule that names a path outside the worktree breaks that repository's load.
- **A batch is held in every step** when its recipe is the repository's own, or a brewer or a lens its recipe names is.
  A held step is given nothing of another repository, and its settings block reads outside the worktree ([held batches](../design/recipes/brewers.md#held-batches)).
- **What was written with no limit is not given.** A held step reads nothing of an attempt whose brewer no limit held.

## Consequences

- With no OS sandbox, a held brewer's shell has the engineer's rights, as any brewer's.
- A rule is read as it is written: a path a command builds, or a program reaches by itself, is not found.
- An existing Brewery changes nothing by hand. No batch asks for a repository's files yet.
  A batch whose recipe was chosen before records no base and starts as before.
- A choice whose base cannot be read records nothing: a command is refused, and the intake routes the order on a later pass.
  With no clone of the repository there yet, as before `serve` made a managed one, a command chooses the recipe and records no base.

## Alternatives considered

- **Holding only the steps whose own brewer or lens is the repository's.** Another step's out doc would carry the other repositories' text to them, and theirs would steer what that step publishes.
- **Recording the base at the first attempt.** The recipe would already be chosen by files of an earlier commit.
- **Comparing a project's brewer with the one it replaces.** A new name replaces none, and a narrower list can still name a path outside.
