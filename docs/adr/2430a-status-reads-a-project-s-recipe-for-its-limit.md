# 2430a. Status reads a project's recipe for its limit

Date: 2027-01-01 · Status: Accepted · Amends [2269f](2269f-each-repository-has-its-own-recipe-list-and-a-label-can-name-a-version.md) (`foedrum status` judges a project's limit line by the project's own file)

## Context
`foedrum status` read no repository's files, so the limit line of a project's recipe was judged by another file of that name, or left out.

## Decision
`foedrum status` reads the own files of the first Brewing batch of each recipe version, from the clone and fetching nothing, before it prints the limit lines. Files that cannot be read get one line for each repository and commit, saying why, above the board.

## Consequences
- **Migration:** none. An existing Brewery need do nothing: `status` reads the clones it already has, and only what it prints changes.

## Alternatives considered
- **Have `status` read every Brewing batch's files**: the limit line is asked as the first batch of a version asks, so the others' files say nothing more.
