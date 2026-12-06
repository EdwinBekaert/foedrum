# 1498. `foedrum status` reads kept branches through the exec it is given, and its real-git test goes

Date: 2026-12-06 · Status: Accepted · Amends [0092](0092-foedrum-status-lists-the-task-tree-branches-the-cleanup-keeps.md) (`readKeptBranches` runs git through `runGit`), [0362](0362-the-canned-gh-answers-take-their-runner-and-the-cli-tests-that-start-nothing-are-unit-tests.md) (the kept-branch test stays in `test/integration/cli.test.ts`) and [0086](0086-the-test-layer-guard-refuses-integration-tests-that-can-start-the-real-gh.md) (`test/integration/cli.test.ts` as the test of `cliFromCheckout`'s exec wiring)

## Context
`foedrum status` lists the task-tree branches the cleanup kept ([ADR 0092](0092-foedrum-status-lists-the-task-tree-branches-the-cleanup-keeps.md)) through `readKeptBranches`, which `cliFromCheckout` (`src/cli/cli-main.ts`) wired with `runGit`: the real git, with no seam.
Every other git use in that wiring goes through `runGitWith(options?.exec)`, so a test can answer it.
Because of that one call, `test/integration/cli.test.ts` built a real clone with `git init`, two commits and a branch, and ran `foedrum status` against it, the one test of `status` that started git.
#1419 aims at no test starting an external tool.

## Decision
- **`readKeptBranches` gets its git through `runGitWith(options?.exec)`**, as `resolveRewindCommits` and the other wirings do. The default exec is the real runner, so `foedrum status` runs the same git commands in the same clones as before.
- **The test is a unit test.** `test/unit/cli-main-wiring.test.ts` runs `foedrum status` through `cliFromCheckout` with a fake `exec` that answers `git rev-parse` and `git rev-list`, and asserts the kept branch's line and the two command lines asked, in the clone `local.jsonc` names: the assertions of the deleted test, with no git started.
- `test/integration/cli.test.ts` is deleted. `scripts/check-test-layers.ts` does not name it.

## Consequences
- No test of `status` starts a process. The reading of a real git's output by `readKeptBranches` is held by the recorded answers of `test/unit/kept-branches.test.ts`; when git changes its output, a recording again by hand shows it, as for the other recorded git output.
- ADR 0362 and ADR 0086 are not edited; where they name `test/integration/cli.test.ts`, the test now lives in `test/unit/cli-main-wiring.test.ts`.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the integration test and add the unit test:** the real git would stay for one line of wiring that the unit test holds.
