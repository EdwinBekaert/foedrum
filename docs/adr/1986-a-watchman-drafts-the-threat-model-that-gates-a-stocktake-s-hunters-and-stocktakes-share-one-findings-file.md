# 1986. A Watchman drafts the threat model that gates a stocktake's hunters, and stocktakes share one findings file

Date: 2026-12-19 · Status: Accepted · Amends [1927](1927-a-brewer-declares-the-fields-of-its-out-doc-and-the-engine-checks-them.md) (a built-in schema whose fields the recipe gives), [0168](0168-a-parallel-group-runs-its-lens-steps-side-by-side.md) (a `when` on a group's child), [1888](1888-a-stocktake-reads-one-repository-at-one-commit-and-reports-what-a-sceptic-leaves-standing.md) and [1881a](1881a-a-stocktake-rechecks-the-last-stocktake-of-its-repository.md) (the findings file is kept per recipe and read again at the report) · Amended by [1987](1987-a-security-stocktake-s-hunters-name-their-attack-classes-and-a-stocktake-keeps-findings-by-step.md)

## Context
A security stocktake runs hunters, Stocktakers that each look for some attack classes. Not every repository lets untrusted input reach all of them, and a hunter with nothing to reach costs a long run. It is also a second stocktake recipe over repositories the general one already reads, with findings of its own.

## Decision
- **The Watchman** is a default read-only brewer that drafts the repository's threat model in its out doc's body: where input from users, the network, files, CI or other agents enters, and where each hunter's attack classes could cross one.
- **Its out doc schema `threat-model` is built in, and the recipe gives its fields:** one required yes/no for each name a Stocktaker step's `when` reads from the Watchman's step. They are checked as declared fields are (ADR 1927); a brewer file that declares `output.fields` under this schema is refused. The engine gives the Watchman each field and the lens it gates as the input `hunters`.
- **A Stocktaker step in a parallel group may have `"when": "<watchman step>.<field>"`.** The loader refuses a `when` on any other child of a group, a step that is no earlier Watchman step, and a comparison. When the field is no, the driver skips the step as `recipe.skip` does elsewhere (`step.skipped`, ended with no finding and no run).
- **A stocktake recipe is one whose `stocktaking` group is of Stocktakers and that has a `writeReport` step,** whatever its name. A `lenses:` line of the order chooses among its own lenses.
- **One findings file per repository, shared by every stocktake recipe.** Each finding names its `recipe`, and the file keeps `recipes: { "<name>": { commit, lenses } }`. The report reads the file as the branch holds it then, keeps every header and finding of another recipe, replaces its own recipe's, and pushes, never by force. A recipe rechecks, shows its brewers and walks through only its own findings. A file without `recipe` on its findings is no earlier stocktake and is replaced.

## Consequences
- The report, and the recipe's header in the file, name the lenses that ran, so a skipped hunter is claimed by neither.
- A skipped hunter's earlier findings stay open, as those of a lens the order leaves out do.
- A findings file written before this decision is not read and not migrated.
- Two drivers that report at once can still race: the second push is refused and its batch is blocked, as before.
- A hunter's step id is still its lens's name and the sceptic's is `refute`, since the report reads their out docs by those ids: the loader refuses a stocktake recipe that names them otherwise. Which step found a finding, and several hunters of one lens, are future work of #1987.

## Alternatives considered
- **Run every hunter.** A repository with no web input pays for the web hunter at each stocktake.
- **Fields declared in the Watchman's brewer file.** The file would have to be rewritten for each recipe's hunters, and could name fields no step reads.
- **A findings file per recipe.** One repository's open findings would be spread over files that a reader has to know of.
