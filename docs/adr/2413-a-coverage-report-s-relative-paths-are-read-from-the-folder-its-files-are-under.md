# 2413. A coverage report's relative paths are read from the folder its files are under

Date: 2026-12-31 · Status: Accepted · Amends [0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md) (a report's relative path is no longer always read from the worktree's root)

## Context

A coverage report's relative path was read from the worktree's root.
A tool writes it from the folder it ran in, so tests run in a package of a monorepo (`npm test --workspaces`, `cd packages/web && …`) name `src/add.js` where git names `packages/web/src/add.js`.
No changed file of the package was then found in the report.
A file no LCOV report lists passes, since node leaves out what no test loaded, so an untested line passed the uncovered-line check, and the status comment said no test loaded the file.
Test reports are already read from the folders of their module's globs.

## Decision

- All the relative paths of one report are read from one folder, since a tool writes them all from the folder it ran in.
- It is the folder under which most of the files they name are in the worktree, of: the report's own folder, the folders the globs of its module start with (of a kind's report, of the modules that list the kind), and the root.
  Of equals the first in that order wins; when none holds a file, it is the root.
- A path that leads out of that folder with `..` and stays in the worktree is read.
- It holds for LCOV and for Cobertura, whose relative `<source>` is under that folder too. An absolute path is read as before.

## Consequences

- A step that added an untested line to a workspace package now fails, where it passed.
- A report that joins the relative paths of several packages is read from one of them, so a changed file of the others is still listed as not loaded.
- **Migration:** none. An existing Brewery changes nothing.

## Alternatives considered

- **The first folder where a file is, path by path:** a package and the root often both have a `src/index.js`, so one report would be read from two folders.
- **Fail a file no report lists:** ADR 0274 lets it pass on purpose, for a types-only file no test can load.
