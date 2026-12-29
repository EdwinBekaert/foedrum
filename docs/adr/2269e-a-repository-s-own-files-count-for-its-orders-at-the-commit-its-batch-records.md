# 2269e. A repository's own files count for its orders at the commit its batch records

Date: 2026-12-27 · Status: Accepted · Amends [0044](0044-batch-leases-held-by-the-driver-and-one-command-log.md) (a driver's supervisor does not act on a batch the driver lets be), [0265](0265-foedrum-resume-finds-a-finished-attempt-s-brewer-in-the-recipe-it-was-scheduled-under.md) (that recipe and its brewer are also read from the repository's files the attempt was scheduled under), [1729](1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md) (a repository's own file of the sanitizer's name cleans its claimed issues), [2269b](2269b-one-object-answers-for-recipes-brewers-and-lenses.md) (the answer now depends on what it is asked with, and the sanitizer is asked with its claimed issue's batch), [2269c](2269c-a-repository-s-own-folder-is-a-third-place-for-recipes-brewers-and-lenses.md) (the files of a repository's `.foedrum/` folder are now read, and count for its new orders unless the repository turns them off) and [2269d](2269d-a-recipe-s-choice-records-the-base-and-a-repository-s-own-file-holds-its-batch.md) (`batch.recipe_chosen` also records `projectFiles` and `origin`; a batch now asks for its repository's files)

## Context

ADR 2269c made a repository's own recipes, brewers and lenses a place the shelf can answer from, and ADR 2269d made the batch's base commit part of its recipe's choice, so the files and the code agree.
Nothing read them yet.
The engine decides over folded state and reads no file, so what a repository holds at a commit has to be read before a decision, and the batch has to keep asking for that same commit for as long as it runs.
A repository's files are written by whoever merges into it, so the same switch has to be able to turn them off.

## Decision

- **A repository's files count by themselves.** An order in a repository runs the recipe, brewers and lenses its base commit holds, over the Brewery's and Foedrum's.
  One setting of the repository's entry in `foedrum.jsonc`, `projectFiles`, turns them off when it is `false`; left out it is true.
- **The choice records it.** `batch.recipe_chosen` holds `projectFiles`, whether the files counted, and `origin`, whose file the recipe is (`project`, `brewery` or `default`).
  The batch asks for its repository's files at its recorded base when `projectFiles` is true, and for none when it is false, whatever the switch says later.
  Once an attempt of the batch committed, a recipe chosen again repeats both, as it repeats the base.
  A stocktake of a Brewery with several repositories records no `projectFiles`, since no repository is known at its choice: it follows the switch as it is when its files are read.
- **Files are read before the engine decides.** Serve reads the files of each batch at its recorded commit, and those of a stocktake at the commit it recorded, when it opens its driver and before each tick; `foedrum brew` and `foedrum resume` read them when they open theirs, and those of their own batch again before each tick.
  A driver also reads before it starts an attempt, since a stocktake records its commit only then.
  The files at the base a choice will record are read before the choice.
  `foedrum retry`, `skip`, `answer`, `approve`, `rewind`, `cancel` and `send-back`, and `recipe` for a batch that committed and goes on, read the files their batch recorded before they decide.
  `foedrum resume` of a finished attempt reads the files that attempt was scheduled under, its base and `projectFiles`, whatever the batch chose since, and opens nothing when they cannot be read.
  A held step asks the same way whether a limit held an earlier attempt: one that recorded no `projectFiles` is asked with no file of the repository, a stocktake's apart, which follows the switch.
  All of these files come from git objects in the repository's clone, never from its worktree.
  The shelf answers from what was read.
  A restart reads them again, so a fold of the recorded events reads no git.
- **A batch whose files cannot be read waits.** Its driver lets it be: nothing starts, expires or is lost for it, serve says why in one line and reads again at its next tick.
  No other version of the files stands in for them.
  Another repository's batches go on.
  The wait has no deadline, so [the invariants](../design/engine/invariants.md) list it among their written exceptions.
- **A repository whose files are broken holds its new orders.** The order is not routed, with one line that names the file and its problem.
  A batch already on its recipe goes on, also when the Brewery turned off a brewer or lens that recipe needs afterwards.
- **A claimed pull request's guest tasting reads none of the repository's files**, and records `projectFiles` false: whoever opened the pull request wrote them.
- **A project's sanitizer is held** to the path rules and settings of any project brewer, since it reads the text of a stranger's issue.
  A repository's file of the name `sanitizerBrewer` names whose `output.schema` is not `sanitized` counts as broken for new orders only, since the engine reads a cleaned text.
- **`foedrum recipe`, an answer at the recipe question, the Barkeeper's `nip` and `foedrum brew` find a project's recipe** as routing does: they read the base first, and ask the recipes at it.

## Consequences

- An existing Brewery whose repositories have a `.foedrum/` folder finds those files counting at its next serve; one that does not want that sets `projectFiles` to `false` on each repository's entry.
- A repository with no `.foedrum/` folder changes nothing, except that a read of its folder at each base is made.
- A change of the switch, or of the files at the base, reaches the next order of the repository and no batch under way, but for the stocktake above; a restart keeps both.
- A command typed at the terminal that the reading above does not name decides about a batch under way with the Brewery's and Foedrum's files.
- A choice whose files cannot be read leaves the order unrouted for that pass, as one whose base cannot be read.
- The files of the repositories read are kept in memory for the life of one serve or command, a small state outside the event store.

## Alternatives considered

- **Reading the files while deciding.** `decide` is pure and the shelf's questions are asked in many places; a read there would make a fold depend on git.
- **Falling back to the Brewery's files when a read fails.** The batch would be brewed by files other than those its code was written against, silently.
- **A switch for the whole Brewery.** One repository's files being untrusted says nothing of another's.
