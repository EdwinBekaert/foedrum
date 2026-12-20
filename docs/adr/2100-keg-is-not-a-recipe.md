# 2100. Keg is not a recipe

Date: 2026-12-20 · Status: Accepted · Amends [0013](0013-single-repo-sub-orders-bottles-and-releases.md) (no package registry is read for a release signal) and [0223](0223-the-intake-records-a-release-that-holds-a-waiting-release-blocker-s-merge.md) (package registries do not come later)

## Context

The design pages listed **Keg** among the default recipes, as a multi-repository change with release dependencies between repositories, and the glossary gave it a row.
No recipe file ever shipped it, and no decision record defined its steps.
The work-breakdown page also ended its release-signal bullet with two lines of later work: package registries (NuGet, npm, Maven, …) as release signals, and developing against a pre-release build.
`ROADMAP.md` and `docs/milestones/README.md` listed both in M5.
The maintainer decided on 18 December that Keg is not a recipe and will not be built.

## Decision

Keg is not a recipe, and no default recipe takes its place.
A change across several repositories, where one waits on a release of another, is what Mash's breakdown already does ([work breakdown](../design/intake/work-breakdown.md)): it cuts the order into sub-orders of one repository each, each sub-order gets its own batch and recipe, and a `release` dependency holds a sub-order until a release of its blocker's repository is recorded after the blocker's pull request merged ([ADR 0216](0216-a-release-blocker-is-done-once-its-repository-is-released-after-its-merge.md)).
A recipe of its own for that change would repeat the breakdown.

Release signals stay what [ADR 0223](0223-the-intake-records-a-release-that-holds-a-waiting-release-blocker-s-merge.md) built: a repository's latest GitHub release, else its newest tag.
Reading a package registry is not planned: a release that shows only on a registry is for the person who looks after the Brewery to watch for.
Developing against a pre-release build is not planned either: how a project uses an unreleased version of another depends on its stack (a .NET project reference instead of the package, for one), so it belongs in a team's own skill or brewer, built when someone needs it.

## Consequences

- The Keg rows leave `docs/design/recipes/defaults.md` and `docs/glossary.md`.
- `docs/design/intake/work-breakdown.md` says no package registry is read, and drops the pre-release line.
- The M5 rows of `ROADMAP.md` and `docs/milestones/README.md` drop package-registry release signals and pre-release development.
- The recipe fixture `test/fixtures/recipes/keg.jsonc` is renamed `release-chain.jsonc`, with the same steps: the test that parses every fixture keeps the one file that holds an interactive step, a human gate and a fan-out without approval together.
- `docs/milestones/m2.md`, which records what M2 moved to M5 when it closed, is history and stays as it is.
- Nothing in a Brewery changes: no recipe file, configuration or label named Keg ever shipped.

## Alternatives considered

- **Ship Keg as a recipe of its own.** It would repeat Mash's breakdown and the `release` dependency under another name.
- **Keep registry signals and pre-release development as later work.** Nobody needs either today, and the second depends on each stack; a plan nobody builds misleads a reader of the roadmap.
