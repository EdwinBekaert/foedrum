# 0551. `nip.test.ts` goes, and the demo is the end-to-end proof

Date: 2026-12-04 · Status: Accepted · Amends [0121](0121-the-m1-end-to-end-test-runs-nip-through-serve-with-real-git-and-checks-and-faked-github-and-brewers.md) (the end-to-end test it decides, and its run with the real `claude`), [0139](0139-npm-run-demo-brews-with-nip-and-shows-foedrum-brew-and-foedrum-resume.md) (the E2E test the demo runs the same order as), [0185](0185-npm-run-demo-tastes-through-a-parallel-group-of-three-lenses.md) (the E2E test it says still brews Nip from `defaults/`) and [0399](0399-ci-runs-the-tests-against-the-installed-claude-with-a-claude-pinned-in-a-lockfile-of-its-own.md) (`nip.test.ts` among the files its `real-claude` job runs) · Amended by [0554](0554-base-merge-test-ts-goes-and-the-merge-is-tested-on-the-fakes-and-recorded-git-output.md), [1618](1618-the-claude-runner-s-real-claude-tests-run-on-the-fakes.md) and [1644](1644-the-serve-end-to-end-test-runs-on-the-fakes-and-no-test-starts-the-real-gh.md)

## Context
ADR 0121 made `test/integration/nip.test.ts` M1's end-to-end test: Nip from `defaults/` through serve's own `runServe`, with real git, the attempt worktrees, the target's own `node --test` in the check steps and the push, and GitHub and the brewers faked.
When it was decided, Nip was the only recipe and the demo ran a one-brewer recipe with no red proof, guard or check step in its path.
That has changed: `npm run demo` brews with Nip's steps from `defaults/` through serve's Cellar, killed and started again, with the red proof, a failed check and its route input, a tasting loop and the push, and `test/integration/demo.test.ts` asserts it ([ADR 0139](0139-npm-run-demo-brews-with-nip-and-shows-foedrum-brew-and-foedrum-resume.md), [ADR 0193](0193-npm-run-demo-shows-a-tasting-loop.md)).
`nip.test.ts` took 37 to 45 s alone and 111 s under load, and started 494 git processes (#1390); on a laptop running a Brewery it did not finish within 3 minutes.
No test is to start an external tool only as a stage for the engine; the engine's tests run on the fakes, and the demo is the one end-to-end proof (#1419, [ADR 0550](0550-the-test-first-run-through-opendriver-is-a-unit-test-on-the-fakes.md)).

## Decision
- **The demo is the end-to-end proof.** `test/integration/demo.test.ts` is the one test that runs a labelled issue through serve to a pushed bottle branch and a pull request with real git and real check runs. No recipe gets an end-to-end test of its own.
- **`test/integration/nip.test.ts` is deleted,** its run with the real `claude` with it.
- **What only it held moves to `test/unit/nip-serve-run.test.ts`:** Nip from `defaults/` through `runServe`, on the fake code host behind the fake gh, `fakeWorktrees` over `snapshotGit`, the Nip fixture's scripted brewers, whose `git add` and `git commit` become commits of the in-memory git, and the target's test runs as `node --test` TAP recorded once (`test/fixtures/node-test-tap/greet-*.tap`). It checks Nip's own steps in order with the one route from `green` to `implement`, the Cellarman's second prompt holding the route input with the failed check's TAP line and its first not, the acceptance Taster's prompt holding the order's checklist and its lens, the bottle branch's four commits and the commits a Taster's change input lists, and the pull request's base, title and one-line body.
- What the deleted file held that the demo's test, the unit tests or the opt-in tests against the real `claude` hold already is not repeated; the pull request that makes this change lists each check with where it is held.
- `snapshotGit` learns `git log --format=%h %s A..B`, which a change input reads.

## Consequences
- The integration suite loses its slowest test but the demo, and the unit suite gains a run of a few seconds of CPU time that no load can push past a deadline.
- What a real git does with Nip's commits, worktrees and push, and what a real `node --test` reports, is seen only through the demo: a change that breaks Nip's own path but not the demo's recipe is caught by the unit test as far as the fakes reach, and no further.
- The recorded TAP is redone by hand when node's format changes, as ADR 0550 says of its own recordings.
- The opt-in tests against the real `claude` lose one file: serve's own claude runner is still run by the real-claude case of `test/integration/serve.test.ts`, and an assembled brewer prompt run by the real `claude` by `test/integration/claude-runner.test.ts`.
  A push denied by the real `claude` is still observed by `test/integration/claude-runner-settings.test.ts`, on the attempt settings the runner writes, but without a sandbox only; `test/unit/attempt-settings.test.ts` pins that those settings deny `git push` in each shell, and that with a sandbox they turn off `autoAllowBashIfSandboxed`, so a sandboxed command still goes through the allow rules, which allow no push ([ADR 0087](0087-sandboxed-commands-go-through-the-allow-rules-and-never-see-credentials.md)).
  What the deleted case also observed, the real `claude` honouring those rules inside its sandbox, is a question of whether a `claude` version works, which no test asks (CLAUDE.md, Tests) and #1419 leaves to a later validation of a new Claude Code version.
  CI's `real-claude` job needs no change ([ADR 0399](0399-ci-runs-the-tests-against-the-installed-claude-with-a-claude-pinned-in-a-lockfile-of-its-own.md)), since `scripts/affected-tests.ts --real-claude` finds its files by their import of `test/helpers/real-claude.ts`.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep `nip.test.ts` beside the demo:** two end-to-end runs of nearly one path, the slower one testing the tools as much as Foedrum.
- **Move the three checks into the demo:** the demo's recipe is its own (`nip-parallel`), with no acceptance lens, and its walkthrough is for a person; a check of Nip's own prompts belongs beside Nip's other tests.
