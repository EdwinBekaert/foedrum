# 2252. Doctor names the missing system run of a repository with nothing to start

Date: 2026-12-24 · Status: Accepted · Amends [2008](2008-a-proven-dependabot-bump-runs-the-system-once-before-its-brief-says-ready.md) (the default system run does not fit every npm repository, and `foedrum doctor` names one it cannot fit)

## Context

A proven Dependabot bump runs the system once before its brief, and a repository that names no `systemRun` runs `npm start`.
2008 says that default fits every npm repository.
It does not fit one with nothing to start, such as a library: with no `start` script and no `server.js`, `npm start` fails, and every bump reads Not ready although its checks passed.
2008 says such a repository needs a `start` script or a `systemRun`, but nothing told the person who runs the Brewery which repository that is.

## Decision

- `foedrum doctor` names each repository of `foedrum.jsonc` that has a `package.json`, names no `systemRun`, and has nothing for `npm start` to start at its root: no `package.json` there, or one with no `start` script and no `server.js` beside it.
- It reads the repository as the system map does, with git in its clone at `origin/<base>`, and runs nothing.
- It is an optional problem, so the exit code does not change.
- The system run is unchanged: it still fails such a repository, and its bumps read Not ready until the setting is there.

## Consequences

- **By hand in an existing Brewery:** run `foedrum doctor`, then give each repository it names a `systemRun` in `foedrum.jsonc`, or a `start` script that starts its app.
- A repository that was not read is not named: the system map says why it was not (no clone yet, no such base).
  One whose root `package.json` does not parse, is too large or is past the manifests the map reads is not named either.
- Doctor does not say whether a `start` script that is there works; the first bump's system run does.

## Alternatives considered

- **Pass or skip the run when there is nothing to start:** the brief would say ready for a system nobody started, and a `start` script removed by mistake would go unseen.
- **A required problem:** it would stop `foedrum serve` for a setting only Dependabot bumps need.
