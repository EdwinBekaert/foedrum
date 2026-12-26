# Unit tests

**Unit tests** (`node:test`) for the fold, state machine, recipe parsing, GitHub client (an injected process runner standing in for `gh`).
They start no processes: git, npm and other tools are reached through an injected process runner ([ADR 0021](../../adr/0021-unit-tests-spawn-no-processes.md)).
Every tool boundary but the Flight's fairness proof, which a person runs by hand, is tested here, on the commands its shell builds and the tool's answers recorded once as fixtures; [integration tests](integration.md) lists where each one is.
`npm run check` is meant to stay under 20 s, a goal no check measures.

The check fails when:
- a file under `test/unit/`, `test/property/`, `test/chaos/` or `test/helpers/` imports `node:child_process` or the process runner and is not on the exception list of `scripts/check-test-layers.ts`, which gives each entry's reason;
- a property or chaos test file, whose run count sets its time, uses more than 15 s of CPU time;
- in CI's nightly run or `npm test` in CI, one unit test file uses more than 5 s of CPU time.

## The CPU-time budget

The budget is CPU time, which each test process reports itself, so queueing behind a parallel check or other sessions does not count ([ADR 0036](../../adr/0036-test-budget-in-cpu-time.md)).
A shard of `npm run check` is one process for many files, so no reading belongs to a unit file there: CI's nightly run gives each unit file a process of its own, which also catches a file that only passes beside others ([ADR 1715](../../adr/1715-the-check-runs-the-unit-tests-in-shards-and-the-nightly-run-holds-the-per-file-budget.md)).
The same work still takes more CPU time on a loaded machine, so a file over it in the run is run again alone, up to three times, and the lowest reading counts ([ADR 0089](../../adr/0089-a-file-over-the-test-budget-is-measured-again-alone.md)).
No run alone starts with less than 60 s left of the 600 s that a step of CI's full run has, counted from the reporter's start, and the file then fails with the run's reading ([ADR 1713](../../adr/1713-ci-s-full-run-gives-its-steps-600-s-and-a-run-alone-starts-only-with-60-s-left.md)).
That fails only in CI ([ADR 0136](../../adr/0136-the-test-budget-fails-only-in-ci.md)).
Outside it, a file over its limit is listed in the report and fails nothing, since other sessions' load can outlast every run alone.

```mermaid
flowchart LR
  F["A file over its limit in the run"] --> Q{"In CI?"}
  Q -->|"no"| L["Listed in the report, fails nothing"]
  Q -->|"yes"| A["Run again alone, up to three times"]
  A --> M{"Lowest reading over the limit?"}
  M -->|"yes"| X["The check fails"]
  M -->|"no"| P["The check passes"]
```

A unit test drives the serve or brew loop (`serveFixture`, `brewFixture`) only when the loop is its subject; a test of one rendering or one decision calls that function (the house-yeast rule `loop-drives-only-tests-of-the-loop`).
Both fixtures parse the test Brewery once per test file and give each test its own work root (`workRootSetup`, `test/helpers/serve-brewery.ts`, [ADR 0522](../../adr/0522-a-driver-reuses-what-it-worked-out-from-a-state-it-reads-again.md)).

The budget catches costly files, not a file that only waits.
That is left to the 20 s goal, the wall time the check lists beside the CPU time, and review.

A process started through an imported module fails the test instead ([ADR 0038](../../adr/0038-npm-test-processes-refuse-process-starts.md)): `npm test`'s preload makes `node:child_process`'s process starts throw in the test processes and fails the file that made one.
In a shard it does the same and fails the shard's run.

## Shards

`npm run check` runs the unit files in shards side by side, 4 by default (`--shards <n>`), each one node process with `--experimental-test-isolation=none`, and the property and chaos files beside them, one process per file ([ADR 1715](../../adr/1715-the-check-runs-the-unit-tests-in-shards-and-the-nightly-run-holds-the-per-file-budget.md)).
The files are split over the shards the same way on every run.
A shard that exits while its tests, or code one of them left running, are still to run writes its exit code and the file and name of the test that started last, and fails the run whatever the code was ([ADR 2270](../../adr/2270-a-shard-that-ends-early-names-the-test-that-started-last.md)).
That test is the one running, or one that ended and left code running.
A test run that collects coverage writes it as LCOV in `.foedrum/tmp/` and checks no threshold, since one shard alone cannot meet them.
Once every test run has ended, one step merges the reports: with `--all` it holds the merged report to `npm test`'s thresholds, and with `--base` it writes it to `lcov.info`.
node's LCOV gives a branch no column and leaves out one that ran as often as the code around it.
So the merge matches the branches of one line by their order, and counts a branch a report does not list as taken when that run ran the line and called every function declared on it.

**Code:** `checkSteps` in `scripts/check.ts`; `scripts/merge-coverage.ts` and `scripts/merge-coverage/core.ts`; `scripts/refuse-process-starts.ts`; `scripts/shard-end.ts`.

## Which files the check runs

`npm run check` runs only the test files the change reaches, without coverage ([ADR 0241](../../adr/0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md)).
Those are the files whose relative imports lead to a file changed since the merge base with `origin/main`, untracked files included, except an untracked character device, which is the sandbox's placeholder for a protected name the checkout lacks, never a change ([ADR 1957](../../adr/1957-a-brewer-that-takes-the-testchanged-input-has-its-shell-allowed-exactly-that-line.md)).
- A change to the package files, `tsconfig.json` or `scripts/` runs every test file.
- A change to a file under `test/fixtures/` or to any other file that is not TypeScript outside `schemas/` runs the test files whose text names its path or its folder, and those that import such a file ([ADR 1819](../../adr/1819-a-changed-file-that-tests-read-by-path-reaches-only-the-test-files-that-name-it.md)).
- A file that no test names runs none, and a path call that builds the path under a folder above the changed file at run time makes the change run every test file, saying why.
- A change to a generated JSON schema under `schemas/` runs the test files whose text names that folder, and those that import such a file ([ADR 0525](../../adr/0525-a-changed-generated-schema-reaches-only-the-test-files-that-read-the-schemas.md)).
- A change to a schema source under `src/schemas/` runs those test files too, besides the ones that import it, so a forgotten `npm run schemas` fails green ([ADR 1833](../../adr/1833-a-change-to-a-schema-source-reaches-the-tests-that-read-the-generated-schemas.md)).
- A change to a file under `test/helpers/` runs the test files that import it, directly or through other files ([ADR 0515](../../adr/0515-a-changed-test-helper-reaches-only-the-test-files-that-import-it.md)).
- A change to the docs (`docs/`, a top-level `*.md`) is such a file, and a `src/` file that names a page is no reader of it, since the package ships no docs ([ADR 1828](../../adr/1828-a-change-to-docs-reaches-the-tests-that-read-it-a-folder-named-by-join-parts-included.md)).
- A path call whose last quoted parts spell a folder above the changed file (`join(root, 'docs', 'design')`) names that folder whole, and a path that goes on from the file's folder into another file (`docs/design/engine/git.md`) names none.
- Files whose names would make node's arguments longer than 30,000 characters joined (about 900 of the suite's files) run as every test file instead, with a line that says why, on every platform alike, and `node scripts/test-changed.ts` does the same ([ADR 1856](../../adr/1856-a-test-run-past-the-command-line-limit-runs-every-test-file.md)).

The push gate runs `npm run check -- --no-tests`: typecheck, lint and the guards (the dependency guard, the test layers, the ADR numbers, the session rule files, the sentence lines of `docs/design/`, [ADR 1403](../../adr/1403-npm-run-check-refuses-a-line-in-docs-design-with-more-than-one-sentence.md), the ADR names in code comments and in the text of `src/` and `defaults/`, [ADR 1947](../../adr/1947-command-replies-and-status-name-only-the-agent-and-the-text-foedrum-outputs-names-no-adr.md), and the import rings of `src/`, [ADR 1861](../../adr/1861-npm-run-check-refuses-a-ring-of-imports-that-load-code-in-src.md)), no tests, and CI runs every test ([ADR 0249](../../adr/0249-the-push-gate-runs-no-tests.md)).
CI runs `npm run check -- --all` on every leg: every test file with coverage and its thresholds, the full gate a merge waits for.
CI reports how long the check took.

**Code, test fakes:** `eventBuilders` and `recipeChosenBy` in `test/helpers/events.ts`, one typed builder per `Event` type with defaults the schema accepts ([ADR 1249a](../../adr/1249a-a-test-builds-an-event-with-the-builder-of-its-type.md)), and a test writes no event as an object literal (`biome-plugins/event-literal-in-test.grit`, whose copy of the event types `test/unit/event-builders.test.ts` checks against the union, [ADR 1624](../../adr/1624-lint-fails-a-test-that-writes-an-event-as-a-literal.md)) and keeps no function that returns one event, only scenarios built with the builders and functions that return an event's fields, builds a label's or the router's choice with `recipeChosenBy.label` or `.router`, and casts only the one field the schema refuses ([ADR 1249e](../../adr/1249e-a-test-file-keeps-no-builder-of-one-event.md), [ADR 1249m](../../adr/1249m-a-test-file-may-share-the-fields-of-an-event.md), [ADR 1249p](../../adr/1249p-a-label-or-router-choice-in-a-test-names-no-person.md)); `fakeBranchPush` in `test/helpers/fake-branch-push.ts`; `fakeSettings` in `test/helpers/fake-settings.ts`, the Brewery's files as serve's shell reads and watches them, held in memory; `snapshotGit` in `test/helpers/snapshot-git.ts`, a git over commits held as whole files for a run through `openDriver` or `runServe` ([ADR 0550](../../adr/0550-the-test-first-run-through-opendriver-is-a-unit-test-on-the-fakes.md), [ADR 0551](../../adr/0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md)); `cappedGit` in `test/helpers/capped-git.ts`, a fake git behind the engine's own runner, which kills a call that prints past its output limit, with `narrowedDiff`, a diff narrowed to the files a call's pathspecs name, and `largeBinaries`, the diff of two new binary files that together pass the 16 MiB of a diff read; `recordedTap` and `tapRanIn` in `test/helpers/node-test-tap.ts`, the `node --test` TAP recorded once in `test/fixtures/node-test-tap/`; git's output to the base merge recorded once in `test/fixtures/git/base-merge/` ([ADR 0554](../../adr/0554-base-merge-test-ts-goes-and-the-merge-is-tested-on-the-fakes-and-recorded-git-output.md)); `guardOnRecording` in `test/helpers/recorded-guard-git.ts`, the testsUnchanged guard on git's answers recorded once in `test/fixtures/git/tests-guard/` ([ADR 0556](../../adr/0556-the-tests-guard-s-real-git-tests-go-and-it-is-tested-on-recorded-git-output.md)); `pushOnRecording` in `test/helpers/recorded-push-git.ts`, the openPullRequest push on git's answers recorded once in `test/fixtures/git/push/` ([ADR 0557](../../adr/0557-the-openpullrequest-push-s-real-git-tests-go-but-the-planted-clone-ones.md)); `gitOnRecording` in `test/helpers/recorded-worktree-git.ts`, the attempt worktree manager and `changedPaths` on git's answers recorded once in `test/fixtures/git/attempt-worktrees/` ([ADR 1456](../../adr/1456-the-attempt-worktree-clone-and-changed-path-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md)), the cleanup scripts' shells on git's answers recorded once in `test/fixtures/git/cleanup/` ([ADR 1460](../../adr/1460-the-cleanup-scripts-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md)), the state branch's shell on two machines' answers recorded once in `test/fixtures/git/state-branch/`, one replay per machine ([ADR 1470](../../adr/1470-the-state-branch-real-git-tests-go-and-two-machines-are-two-replays-of-recorded-git-output.md)), the shells that read a commit in the clone on git's answers recorded once in `test/fixtures/git/commit-reads/` ([ADR 1472](../../adr/1472-the-commit-reading-shells-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md)), and the claude runner's lockfile refresh through its own git dependencies on git's answers recorded once in `test/fixtures/git/lockfile-refresh/` ([ADR 1614](../../adr/1614-the-lockfile-refresh-runs-on-the-fakes-and-git-s-recorded-answers.md)); `recordedDiff` in `test/helpers/adr-list.ts`, the coloured `git diff` that `scripts/adr-list.ts` reads, under the fixed colours of a written and a moved line, recorded once in `test/fixtures/git/adr-list/` (whose README says how) so the core is tested on git's own escapes ([ADR 0844b](../../adr/0844b-the-adr-list-command-names-the-decision-records-a-change-asks-its-reader-for.md)); `plainMoveDiff` and `colouredMoveDiff` in `test/helpers/moved-diff.ts`, a change that moves a block as the plain diff the engine parses and as the coloured diff git prints for it, built with the colour helpers of `test/helpers/adr-list.ts`, so the mutants step and the ADR list are tested on one moved block ([ADR 2062b](../../adr/2062b-a-line-the-change-only-moved-is-no-mutant-candidate-and-the-adr-list-reads-moved-lines-as-the-mutants-step-does.md)); `fakeGitHub`'s `target` runs `claimEffectTarget`, `behave.exceedBudget` takes its error from `test/fixtures/claude-stream/max-turns.jsonl`, and `fakeRecipe` counts with `deliveryRound`, `readingRound` and `routeRounds` and retries actions and its `checks` with `actionMayRetry` and `checkMayRetry`, so the fakes reuse the real code (#1108, #1121, #1276); `runnerOf` in `test/helpers/played-runner.ts`, the real brewer runner over fakes for any agent, where each start of the program plays the lines and result the test gives; `finishedBatch` in `test/helpers/finished-batch.ts`, a batch whose plan step ended as the test says, through the command layer and a store in memory
