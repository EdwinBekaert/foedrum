# 2028. The repositories input names each repository's sensitive paths

Date: 2026-12-19 · Status: Accepted · Amends [0201](0201-a-repository-names-its-sensitive-paths-and-a-batch-that-touches-one-says-so.md) (the sensitive paths also reach the brewers that read the repositories, still never an approval or a block)

## Context
A repository's `sensitivePaths` were used once, after the change exists: the status comment names those its change touches ([ADR 0201](0201-a-repository-names-its-sensitive-paths-and-a-batch-that-touches-one-says-so.md)).
The Innkeeper chooses a recipe by what a change can reach, from the order, the `repositories` input and the recipes, and the `repositories` input did not carry them.
So the one place where a repository's owner says "these files matter" never reached the choice of recipe: an order that changes `.github/workflows/` in a few lines read as small.

## Decision
- **The `repositories` input names each repository's sensitive paths** on one line under the repository's own line: `Sensitive paths: <glob>, <glob>`, as `sensitivePathsOf` gives them, the repository's globs first and then the test map's path where the repository keeps it. A repository with none gets no such line.
- **The line is kept whole**: the cap on a repository's map lines does not cut it, and each glob goes through the one-line escape the map's names go through, so a glob's line break or backtick cannot forge a line of the input.
- **The Innkeeper's text (version 14) says that a change that would touch a sensitive path can reach a lot, however small.** It is a fact to judge with, not a rule that names a recipe: the recipes' guidance still chooses.
- **Every brewer that reads the `repositories` input sees the line** (the Brewmaster, the Cropper, the stocktake walk-through), which is wanted.
- **Still never an approval or a block** ([ADR 0201](0201-a-repository-names-its-sensitive-paths-and-a-batch-that-touches-one-says-so.md)): no lane, route, label or tasting reads the line.

## Consequences
- A one-line change to a workflow file of a repository that names `.github/workflows/**` is judged by what it reaches, not by its size.
- Every repository that keeps its test map has the line, since the test map is a sensitive path there.
- The status comment's line is unchanged.

## Alternatives considered
- **A rule in the engine that routes a change to a sensitive path to `deep-brew`.** The paths are known only after the change exists, and a recipe's name is the Brewery's to choose; the line gives the Innkeeper the fact and its guidance chooses.
- **The line among the map's lines.** It would count against the 1,500 characters and vanish for a repository without a map entry.
