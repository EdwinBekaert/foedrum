# 2269d. A recipe's choice records the base, and a repository's own file holds its batch

Date: 2026-12-27 · Status: Accepted · Amends [0066](0066-the-task-tree-continues-from-the-latest-succeeded-attempt.md) (before any step committed, a batch's attempt starts at the base commit its recipe's choice recorded, not at the base as it is then), [0160](0160-sandboxed-commands-read-only-inside-the-working-directories.md) (a held attempt's settings hold the read block also with no sandbox), [0290](0290-a-sub-order-s-brewers-read-its-plan-entry-from-the-parent-s-recorded-plan.md) and [1958](1958-a-sub-order-s-brewers-read-every-line-of-its-plan-entry-whole.md) (a held step's plan entry leaves out the plan's alternatives), [0291](0291-a-release-blocked-sub-order-s-brewers-read-the-release-it-waited-for-as-written.md) (a held step reads of a release only its repository and tag), [0317](0317-the-planners-read-a-system-map-computed-from-each-repository-s-manifests-with-no-model.md) (a held step's repositories input lists its own repository alone), [0908d](0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md) and [2060](2060-a-curation-names-the-layer-of-its-rules-and-the-cropper-reads-every-layer.md) (a held step's learnings input holds its own repository's batches and rules alone), [2269b](2269b-one-object-answers-for-recipes-brewers-and-lenses.md) (a batch asks with the commit its recipe's choice recorded too), [2269c](2269c-a-repository-s-own-folder-is-a-third-place-for-recipes-brewers-and-lenses.md) (the load does bound a project's brewer: it refuses a rule that names a path outside the worktree, or is longer than 500 characters) and [2329](2329-a-plan-review-asks-five-questions-and-sends-back-once-only-what-must-change-the-plan.md) (a held step gets no rest of the plan and no plan notes)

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
  So does one with an `allow` rule longer than 500 characters, which is not read for a path: reading a rule takes time that grows with the square of its length, and whoever merges into that repository writes it.
- **A batch is held in every step** when its recipe is the repository's own, or a brewer or a lens its recipe names is.
  A held step's inputs and plans are cut to its own repository, and its settings keep the file tools from reading outside the worktree, with or without a sandbox ([held batches](../design/recipes/brewers.md#held-batches)).
- **What the batch wrote with no limit is not given.** A held step reads nothing of an attempt of its own batch whose brewer no limit held.
  Whether a limit held an earlier attempt is asked with the base its batch had recorded when it scheduled that attempt, which the fold keeps on the attempt: a later choice may record another base, whose files differ.
  An attempt scheduled with no base recorded is judged with the batch's latest.

## Consequences

- With no OS sandbox, a held brewer's shell has the engineer's rights, as any brewer's.
- ADR 0160 left the read block off where no sandbox runs, as adding nothing to file rules already scoped to the worktree. A held attempt sets it there for the rules that are not: only a bare file tool is scoped, and the load checks only the project's brewer files. A rule of the repository's `tools` in `foedrum.jsonc`, or of a Brewery or default brewer in the same batch, may allow a read outside the worktree, which the block refuses.
- The cost there is the one ADR 0160 names: a shell command Claude Code's parser cannot trace, such as one that changes directory more than once or runs a subshell, prompts, so under `dontAsk` an allowed command of a held brewer may be denied.
- A rule is read as it is written: a path a command builds, or a program reaches by itself, is not found.
- The other batches of a held step's repository are read as they were written, so what an attempt no limit held wrote there can still reach it.
- The proposal a held prove attempt adds is not cut, though the brewer that proposed it may have read other repositories' batches.
- An existing Brewery changes nothing by hand. No batch asks for a repository's files yet.
  A batch whose recipe was chosen before records no base and starts as before.
- A choice whose base cannot be read records nothing: a command is refused, and the intake routes the order on a later pass.
  With no clone of the repository there yet, as before `serve` made a managed one, a command chooses the recipe and records no base.
- A choice now reads the remote, so where a clone is there `foedrum recipe` no longer works offline.

## Alternatives considered

- **Holding only the steps whose own brewer or lens is the repository's.** Another step's out doc would carry the other repositories' text to them, and theirs would steer what that step publishes.
- **Recording the base at the first attempt.** The recipe would already be chosen by files of an earlier commit.
- **Comparing a project's brewer with the one it replaces.** A new name replaces none, and a narrower list can still name a path outside.
