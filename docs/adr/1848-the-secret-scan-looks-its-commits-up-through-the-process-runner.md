# 1848. The secret scan looks its commits up through the process runner

Date: 2026-12-14 · Status: Accepted · Amends [1530](1530-the-guard-scripts-integration-tests-go-and-their-commands-and-git-reads-are-unit-tests.md) (`isCommitThrough` as the secret scan's git read)

## Context
`scripts/secret-scan.ts` asked git whether each 40-character hexadecimal string of a review summary is a commit of the checkout, through `isCommitThrough` over `execFileSync`.
That call had no deadline, no tree kill and no output limit ([ADR 0035](0035-the-process-runner-kills-at-an-output-limit.md)), and was the script's one import of `node:child_process`.
The M4 last call's code audit found it (#1848).

## Decision
- **`commitsThrough(runProcess, cwd)` is the secret scan's git read**: it runs `git cat-file -e <sha>^{commit}` for each hash through the injected `RunProcess`, one at a time, since the text decides how many hashes there are, each with a deadline of 10 s (`COMMIT_LOOKUP_MS`), and answers the set of hashes whose lookup exited 0.
- **`run` gathers the hashes first**: `findSecrets` takes a synchronous `IsCommit`, so `run` asks `findSecrets` which hashes it would look up, awaits their commits, then scans with the answer; `run` is async.
- **A hash git could not answer for is reported**: a lookup that fails, cannot start or is killed at its deadline is not a commit, so the scan still fails closed, as the throw of `execFileSync` did.
- `isCommitThrough` and its tests go; `test/unit/secret-scan-commit.test.ts` tests `commitsThrough` and `run` on a fake runner.

## Consequences
- `scripts/secret-scan.ts` imports `scripts/process-runner.ts`, and so `src/platform/processes.ts`: the review skill copies the script into its criteria with its import closure, as it does for the other commands.
- `scripts/secret-scan.ts` no longer imports `node:child_process`.

## Alternatives considered
- **One `git cat-file --batch-check` for every hash**: one process instead of one per hash, but `RunProcess` gives a program no stdin; a summary holds a few hashes, so one lookup each stays.

## Existing Brewery
Nothing by hand: the secret scan runs only in Foedrum's own review skill.
