# 2412. A check reads the user's clone a managed clone borrows from

Date: 2026-12-31 · Status: Accepted · Amends [0203](0203-an-open-pull-request-s-checks-run-on-its-merged-tree-when-its-base-moves.md) (the check sandbox binds one more object store, which the configuration names)

## Context

A `managed` repository whose clone `.foedrum/local.jsonc` also names is cloned with `--reference`, so part of its history is only in the user's clone ([ADR 0063](0063-foedrum-serve-its-configuration-and-wiring.md)).
The check sandbox hides the home folder and binds the managed clone, but not the store it borrows.
So `git status`, `git log` and every tool that asks git, such as `go build`, failed in each check step and on each merged tree, on correct code.
ADR 0203 binds what a repository's alternates name only for Foedrum's own git directories, since elsewhere a brewer or a check could plant the file.

## Decision

- For a managed clone, the sandbox also binds the object store of the user's clone, read-only (`lentTo`, given by `foedrum serve`; `lentStores`, `src/platform/check-sandbox.ts`). The path comes from the configuration, never from the alternates.
- It is bound only when the managed clone's alternates name that same store, compared as real paths. A managed clone made before `clones` named the user's borrows nothing, and gets nothing more to read.
- The same store is bound for a worktree of Foedrum's own git directory whose store is the managed clone's: the merged tree and Brett's scratch trees.
- It holds for a check, a setup and an afterRules, on Linux, WSL2 and macOS. A `local` repository is lent nothing.

## Consequences

- A check and a setup of such a repository can read every object of the user's clone, unpushed commits included, as they already can for a `local` one.
- A user's clone that itself borrows from another is not followed: its checks still fail on the history it lacks.
- When `clones` names another clone than the one the managed clone was made with, git in a check fails as before. Once no batch of that repository is open, remove its `clone.git` in the work root to have it made again.
- **Migration:** none. An existing managed clone works at the next start of serve.

## Alternatives considered

- **`--dissociate`**: a managed clone that borrows nothing gives up the disk space `--reference` saves, and every existing one would have to be made again.
- **Bind what the managed clone's alternates name**: a planted file could then name the home folder.
