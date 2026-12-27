# 2269c. A repository's own folder is a third place for recipes, brewers and lenses

Date: 2026-12-27 · Status: Accepted · Amends [0098](0098-foedrum-s-defaults-load-under-the-brewery-s-files-and-a-brewer-input-can-name-a-lens.md) (where the files are: a repository's own folder is a third place for them, over the Brewery's and the defaults)

## Context

Recipes, brewers and lenses come from two places, the Brewery and Foedrum's defaults, so every repository of a Brewery is brewed and reviewed the same way.
A repository may need a step, a brewer or a lens of its own, kept with the code it is about.
Such a file is written by whoever merges into that repository, who need not be whoever runs the Brewery, and it decides which steps, checks and actions run.

## Decision

- **A third place.** A repository keeps its files in `.foedrum/recipes/`, `.foedrum/brewers/` and `.foedrum/lenses/diff/` and `plan/`.
  The closest file of a name wins, whole: the repository's, then the Brewery's, then the default. A new name adds one.
  A turned-off name stays off, whoever has a file of it.
- **For that repository only.** An order of another repository, or with no single one, never gets them.
- **From git's objects at one commit**, in the clone, never from a worktree, which a brewer can write (`projectFilesReader`).
  A commit is read once, since its files never change.
- **No link, no submodule, no file over an input's limit** (`MAX_INPUT_BYTES`, by the size git lists): each is refused by name and never read.
- **A broken file breaks only its project.** The repository's load is invalid and names each problem with its file (a need of a name turned off once the files load), and its files never fall back to the Brewery's of the same name.
  The Brewery's load and every other repository's stay as they are.
- **A project's recipe reaches no further than a pull request for its own order.** What it may not use is listed with each reason in [recipes](../design/recipes/recipes.md).
- **A project's brewer loads as it is**, also with tools outside `permissionCeiling` or without a rule of the brewer it replaces: what such a brewer may reach is to be bounded where its attempt runs, not by comparing files, and this load sets no bound of its own.

## Consequences

- Nothing asks for a repository's files yet, so no batch behaves differently.
- Before a repository's files count, the attempts of its brewers must be held inside their repository: a brewer file names tool rules and inputs, and this load does not limit them.
- A `.foedrum` folder, or one of the three in it, that is itself a link or a submodule lists nothing: the repository then has no files of that kind.
- The files of each commit read stay in memory while the process runs.

## Alternatives considered

- **Reading the files from the attempt's worktree.** The brewer that works there could change the recipe or the lens it is reviewed through.
- **Leaving out a broken file and using the Brewery's.** The repository would be reviewed by something other than it asked for, with nothing said.
- **One load for the whole Brewery, the repositories' files in it.** One repository's broken file would stop every other.
