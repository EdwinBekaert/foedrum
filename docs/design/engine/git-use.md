# Git use

Serve answers most of its questions about a repository by starting a git process: what a branch points at, which worktrees exist, what a commit's test map says, what changed in a range.
This page counts those processes on one real run and lists the questions serve asks git more than once, for [#1390](https://github.com/EdwinBekaert/foedrum/issues/1390).
Each fix that makes serve ask a question once adds its line here: what it remembers, for how long, and why nothing in that time can change the answer.

## What was measured

The measure is one run of `npm run demo -- --no-pause` at commit `677a19b69` of main, on Windows 11 with git 2.56.0.windows.2 and node 24.20.0.
The test `test/integration/nip.test.ts` that #1390 names was deleted by [ADR 0551](../../adr/0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md); the demo's first order goes through the same serve path, so its batch stands in for it.
`GIT_TRACE2_EVENT` was set to an absolute file path, and every git the demo, the Cellar and the scripted brewers started inherited it.
Git writes a `start` event with its argv for every process, and a `cmd_ancestry` event that names the processes above it.
A git whose parent is the demo's own node process is the demo's setup; one whose parent is a node process started by the demo is the Cellar's (`scripts/demo/cellar.ts`).
Each life of the Cellar starts the state branch with `git ls-remote --exit-code origin refs/heads/foedrum/state`, which splits the Cellar's processes into its lives.
The first batch, `1-1`, is the first two lives: the one killed mid-attempt and the restart that takes it to on tap.
A git process belongs to a step when its argv or its repository folder names the attempt: `…/attempts/1-1/<step>/<n>`, or the branch `foedrum/1-1/<step>/<n>`.
Every other process is the driver's: the state branch, an attempt's start and end, a brewer's prompt inputs, the checks, the base merge, the push and the cleanup.
The trace does not mark a driver's pass; where this page says one pass, the attempts started one after another in one `driveBatch` in `src/engine/driver.ts`, which loops over every due step, or the calls of one effect.
The counts are of git processes Foedrum and the demo started; the 768 processes git started itself (`receive-pack`, `pack-objects`, `maintenance` and the like) are left out.

Each call site was found by its argv's shape in `src/`.
To check those, the demo ran a second time from the same commit with a local change, never committed, in `runGitWith` (`src/workspace/git.ts`) that wrote each call's stack to a file.
That run started 764 git processes for the first batch against the trace's 765, and its k-th call of each argv shape in a life names the caller of the trace's k-th; 2 of the 765 had no match, both on the state branch.
A line such as `state-branch-git.ts:264` below is where the git argv is written.

The demo took 13 min 58 s with the trace on and about 7 min without it, so the trace itself about doubles the run; the counts do not depend on it.

### To run it again

```sh
GIT_TRACE2_EVENT="$PWD/.foedrum/tmp/git-trace2.jsonl" npm run demo -- --no-pause
```

Then keep the lines whose `event` is `start`, take each one's `argv` and its `sid`'s `cmd_ancestry` and `def_repo`, and leave out the ones whose `sid` holds a `/`: those git started itself.

## The whole demo

| Part of the demo | Git processes |
|---|---|
| The demo's setup (two repositories and their remotes) and its last `git log` | 11 |
| First batch, the Cellar's first life (killed in the Gauger's attempt) | 83 |
| First batch, the Cellar's restart, to on tap | 682 |
| The second order, `foedrum brew` | 715 |
| The third order, `foedrum mash` to the Innkeeper's question | 39 |
| The third order, `foedrum brew` to the plan | 93 |
| **All** | **1,623** |

## The first batch

The first batch started 765 git processes in 5 min 38 s, and git ran for 164.7 s of that, summed over the processes.
Of the 765, 12 are the scripted brewers' own `git add` and `git commit` (`test/helpers/nip-fixture.ts:311`), so serve started 753.
213 ran in the Brewery's clone and its state worktree, and 552 in the target's clone, its attempt worktrees and serve's own git directories.
250 name an attempt and 515 name none.

By command: `rev-parse` 184, `diff` 88, `ls-tree` 66, `add` 38, `commit` 38, `config` 35, `cat-file` 34, `update-ref` 33, `push` 32, `fetch` 31, `worktree add` 29, `status` 29, `worktree list` 28, `worktree remove` 24, `log` 20, `rev-list` 13, `merge-base` 12, `init` 10, `for-each-ref` 7, `ls-files` 5, `ls-remote` 4, `write-tree` 2, `commit-tree` 2, `symbolic-ref` 1.

### Per step

The calls that name the step's attempt.
Most steps share the same calls: `attach` (`attempt-worktrees-git.ts:315` and `:338`) gives the attempt its worktree, `commitOf` (`:306`) reads its branch at the end and again as the next attempt's base, and the cleanup's `statusOf` (`worktree-removal-git.ts:50`), `removeWorktree` (`:99`) and `carryOut` (`attempt-worktrees-git.ts:369`, `:370`) remove it.

| Step | Attempts | Git processes | By command and caller |
|---|---|---|---|
| survey | 1 | 12 | `rev-parse` 3 (`commitOf` 2, `attach` 1), `status` 2 (`statusOf`), `worktree add` 1, `diff` 1 (`after`, `src/checks/survey.ts:143`), `worktree remove` 1, `update-ref` 1, `config` 1, the brewer's `add` 1 and `commit` 1 |
| survey-check | 1 | 11 | `rev-parse` 2 (`attach`, `commitOf`), `status` 2, `worktree add` 1, `ls-tree` 1 (`at`, `src/checks/test-map.ts:107`), `ls-files` 1 (`manifests`, `src/checks/map-agreement.ts:159`), `diff` 1 (`readDiff`, `src/checks/step-commits.ts:159`), `worktree remove` 1, `update-ref` 1, `config` 1 |
| map | 1 | 9 | `rev-parse` 3 (`commitOf` 2, `attach` 1), `status` 2, `worktree add` 1, `worktree remove` 1, `update-ref` 1, `config` 1 |
| gauge | 1, killed and resumed | 15 | `rev-parse` 4 (`attach` 2, `commitOf` 2), `status` 3, the brewer's `add` 2 and `commit` 2, `worktree add` 1, `worktree remove` 1, `update-ref` 1, `config` 1 |
| red | 1 | 9 | `rev-parse` 2 (`attach`, `commitOf`), `ls-tree` 1 (`at`), `ls-files` 1 (`manifests`), `status` 1, `worktree add` 1, `worktree remove` 1, `update-ref` 1, `config` 1 |
| taste-tests | 1 | 8 | `rev-parse` 3 (`commitOf` 2, `attach` 1), `status` 1, `worktree add` 1, `worktree remove` 1, `update-ref` 1, `config` 1 |
| implement | 3 | 45 | `rev-parse` 11 (`commitOf` 6, `attach` 3, `head` and `mergeHead` of the base merge 3, `src/workspace/base-merge-git.ts:51`, `:60`), `rev-list` 6 (`firstParentLine`, `src/checks/tests-guard.ts:106`), `ls-tree` 3 (`listTree`, `tests-guard.ts:58`), `diff` 3 (`readDiff`), `status` 3, `worktree add` 3, `worktree remove` 3, `update-ref` 3, `config` 3, the brewer's `add` 3 and `commit` 3 |
| fine | 3 | 37 | `rev-parse` 10 (`commitOf` 7, `attach` 3), `rev-list` 6 (`firstParentLine`), `ls-tree` 3 (`listTree`), `diff` 3 (`readDiff`), `status` 3, `worktree add` 3, `worktree remove` 3, `update-ref` 3, `config` 3 |
| green | 3 | 40 | `rev-parse` 17 (`commitOf` 8, `attach` 3, `head` 3, `mergeHead` 3), `ls-tree` 3 (`at`), `ls-files` 3 (`manifests`), `diff` 2 (`readDiff`), `status` 3, `worktree add` 3, `worktree remove` 3, `update-ref` 3, `config` 3 |
| correctness | 2 | 13 | `rev-parse` 3 (`attach` 2, `commitOf` 1), `status` 2, `worktree add` 2, `worktree remove` 2, `update-ref` 2, `config` 2 |
| security | 2 | 14 | `rev-parse` 4 (`attach` 2, `commitOf` 2), `status` 2, `worktree add` 2, `worktree remove` 2, `update-ref` 2, `config` 2 |
| test-design | 2 | 14 | `rev-parse` 4 (`attach` 2, `commitOf` 2), `status` 2, `worktree add` 2, `worktree remove` 2, `update-ref` 2, `config` 2 |
| design-conformance | 2 | 16 | `rev-parse` 6 (`commitOf` 4, `attach` 2), `status` 2, `worktree add` 2, `worktree remove` 2, `update-ref` 2, `config` 2 |
| mutants | 1 | 7 | `rev-parse` 4 (`commit`, `src/workspace/branch-push-git.ts:236`, 2; `attach` 1; `commitOf` 1), `status` 1, `worktree add` 1, `worktree remove` 1 |
| **All steps** | 24 | **250** | |

### The driver's calls

The 515 calls that name no attempt.
They are serve's work around the steps, so a step's real cost is its row above and its share of these.

| What | Git processes | Callers |
|---|---|---|
| The state branch's flushes, 32 of them | 190 | `flushNow`: `add -A` 32 (`state-branch-git.ts:397`), `diff --cached --quiet` 32 (`:398`), `rev-parse HEAD` 63 before and after each commit (`head`, `:264`), `commit` 32 (`:405`), `push` 31 (`:423`); a `commit` and a `rev-parse HEAD` of the killed life are among them, without a matched caller |
| The state branch's start, once per life | 23 | `startNow`, `openWorktree`, `checkSigning`, `removeCloneLocks`, `removeWorktreeLocks`, `remoteHead`, `refuseLinks` and `head` in `src/engine/state-branch-git.ts` |
| An attempt's start | 52 | `worktree list` 25 (`listWorktrees`, `attempt-worktrees-git.ts:257`, through `attach`, `:314`), `fetch` 24 (`fetchOnce`, `:297`, through `create`, `:452`), `rev-parse` of a base 2 (`commitOf`, `:306`), `rev-parse --git-common-dir` 1 for the resumed Gauger (`readRecordsOfClone`, `:259`) |
| A brewer's prompt inputs | 90 | `log` 17 and `diff` 17 of the change (`changeFor`, `src/brewers/attempt-changes.ts:53`, `:57`), the house-yeast `diff --name-status` 13 (`houseYeastFor`, `src/brewers/attempt-house-yeast.ts:64`) and `ls-tree` 13 (`rulesAt`, `:81`), `merge-base --is-ancestor` 6 (`offLine`, `src/brewers/clone-reads.ts:93`; `leftOutFor`, `src/brewers/attempt-changes.ts:170`), and the red step's test files for a code-writing brewer: `ls-tree` 12 and `cat-file` 6 of the test map (`testMap`, `src/checks/test-map.ts:107`, `:115`) and `diff` 6 (`readDiff`, `src/checks/step-commits.ts:159`), through `redTestFiles` (`src/checks/red-tests.ts:36`, `:47`) |
| The tests guard, after each implement and fine attempt | 42 | the test maps 18 (`keeping`, `src/checks/tests-guard.ts:294`), the test files at the tip and the start 18 (`readTip`, `:85`; `listTree`, `:58`), `diff` 6 (`readDiff`, from `guard`, `:325`); its `rev-list` calls name the attempt and are in the step rows |
| The checks | 14 | the test map 12 (`at`, `src/checks/test-map.ts:107`, `:115`, from the check runner, `manifests` and `proveRed`), the survey's `before` 1 (`src/checks/survey.ts:98`), `readDiff` 1 |
| The mutants step's runs | 26 | serve's own git directories and merge trees, four runs (`withOwnGitDir` and `partialClone` in `src/workspace/clone-git.ts`, `checkedOut` in `src/workspace/merge-tree-git.ts:157`, `:171`), and `changeOf`, `blobAt`, `usableTest` in `src/checks/mutant-run.ts` |
| The base merges and the push | 69 | serve's own git directories 42 (`withOwnGitDir`, `partialClone` and `fetch` in `src/workspace/clone-git.ts`), `rev-parse --git-common-dir` 9 (`recordOf`, `src/workspace/base-merge-git.ts:38`), `merge-base --is-ancestor` 6 (`isAncestor`, `src/workspace/branch-push-git.ts:247`), the push's secret scan and diffs 6, `ls-remote` 2 (`remoteTip`, `:291`), the test map at the head 3 (`unmeasured`, `src/cli/driver-wiring.ts:225`) and the `push` 1 (`send`, `:221`) |
| The cleanups | 9 | `rev-parse --git-common-dir` 3 (`readRecordsOfClone`), `worktree list` 3 and `for-each-ref` of `refs/heads/foedrum/` 3 (`clean`, `attempt-worktrees-git.ts:532`); their `status` and removals name the attempt and are in the step rows |

The rows are grouped by the caller each stack named, and add up to the 515.

## Questions asked more than once

A question is one argv in one repository.
"Asks" counts the processes, "questions" the different argvs among them.
A question that names only full shas (a `cat-file` of a blob, an `ls-tree` or `diff` of commits) has an answer that can never change.
The clone's common git directory names no sha, so it has no such answer: it is kept for the life of one opened worktree manager, worktree merge, merge tree or branch push, never longer, because it is where git keeps the clone: a clone made again at the same path keeps its git directory in the same place, and a clone moved to another path is not the clone the opener was opened for.
Only the directory is kept: the worktree records under it change with every `worktree add` or removal, so each call reads them again.
The one other kept answer is that `serveShell` made a repository's managed clone, which its learning worktrees wait for; a branch's worktree is never kept, since every open builds it again from the remote's tip.
A failed ask, or an answer that names no directory, is not kept ([ADR 1390b](../../adr/1390b-a-clone-s-common-git-directory-is-asked-once-per-opened-worktree-manager-merge-tree-and-branch-push.md)).
The change's `log` and `diff`, the house-yeast `diff --name-status`, the `ls-tree` and `cat-file` of `.foedrum/house-yeast/` and the `diff --name-only -z` of the files a stocktake's recheck lists as changed name only the full shas a Taster's range starts and ends at: a sha names one commit and its tree for ever, so `createAttemptPlans` keeps their output for the last 8 ranges it planned, shared by the Tasters of a group at one tip ([ADR 1390d](../../adr/1390d-a-range-s-change-and-rule-reads-are-kept-for-the-last-8-ranges-planned.md)).

| Question | Asks | Questions | Callers | Where the repeats fall | Removed by |
|---|---|---|---|---|---|
| The test map at a commit: `ls-tree -z <sha> -- .foedrum/test-map.jsonc` and `cat-file blob` of the map | 55 | 4 | `testMap` and `at` (`src/checks/test-map.ts:107`, `:115`) through `redTestFiles`, `keeping` in the tests guard, the check runner and `manifests`, `before` in the survey, `changeOf` in the mutant run, `unmeasured` (`src/cli/driver-wiring.ts:225`) | Twice in each implement and fine attempt, in its plan and again in its guard, and again in the checks: 20 `ls-tree` at the batch's start `5cbdc7d`, 13 at the Gauger's commit `ff60d95`, 2 at `bb85536`, and 20 `cat-file` of the one map blob they all name | `test-map-memo` |
| The change a Taster or Cellarman reads: `log` and `diff` of a range, the house-yeast `diff --name-status`, and `ls-tree` of `.foedrum/house-yeast/` at its start; the counts leave out the `diff --name-only -z` of a stocktake's recheck (`changedFilesFor`), which the trace did not hold | 60 | 16 | `changeFor` (`src/brewers/attempt-changes.ts:53`, `:57`) and `houseYeastFor` and `rulesAt` (`src/brewers/attempt-house-yeast.ts:64`, `:81`) | Four times in one pass for each round of the taste group, once per Taster; the same ranges again in later steps; `rulesAt` 13 times, always at `5cbdc7d` | `change-reads` |
| The clone's common git directory: `rev-parse --path-format=absolute --git-common-dir`, with or without `--show-object-format` | 23 | 2 | `recordOf` (`src/workspace/base-merge-git.ts:38`) 9, `withOwnGitDir` (`src/workspace/clone-git.ts:140`) 10, `readRecordsOfClone` (`src/workspace/attempt-worktrees-git.ts:259`) 4 | `recordOf` asks it two or three times in each of the four base merges, once for each of `head`, `mergeHead` and `pending`, then `withOwnGitDir` asks it again for the merge's own git directory; `withOwnGitDir` asks it once for each of its 10 directories | `common-dir` |
| An attempt branch's commit: `rev-parse --verify --quiet --end-of-options refs/heads/foedrum/<attempt>^{commit}` | 41 | 22 | `commitOf` (`src/workspace/attempt-worktrees-git.ts:306`) through `tip` (`:466`, from the driver's `tipOf`, `src/engine/driver-starts.ts`) and `create` (`:453`) | Once when the attempt ends and again when the next attempt starts on it; four times in one pass when the taste group's four Tasters start on the same branch (`green/2`, `green/3`) | `more-repeats` |
| The state worktree's head: `rev-parse --verify -q HEAD` | 65 | 1 | `head` (`src/engine/state-branch-git.ts:264`) through `flushNow` (`:402`, `:415`) and `startNow` | Twice in each flush, before and after its commit, so the answer moves between them; between two flushes only the engine's own commit moves the branch, so each flush's first read is expected to give the last flush's second, which the code says and the trace cannot show, since it records no answers; a user's pack-refs can set the branch back ([ADR 0115](../../adr/0115-no-git-of-the-state-branch-outlives-the-writer-lock-and-its-ref-locks-go-before-the-worktree.md), as `flushNow` cites it) | `more-repeats` |
| The fetch before an attempt starts: `fetch --quiet --prune … origin` | 24 | 1 | `fetchOnce` (`src/workspace/attempt-worktrees-git.ts:297`) through `create` (`:452`) | Once per attempt; four in one pass when the taste group starts, seconds apart | `more-repeats` |
| The red step's diff: `diff --unified=0 … b9e81e4 ff60d95 --` | 13 | 1 | `readDiff` (`src/checks/step-commits.ts:159`) through `redTestFiles` (`src/checks/red-tests.ts:36`) 6, the tests guard (`tests-guard.ts:325`) 6, and `proveRed` 1 | Twice in each of the six implement and fine attempts: in its plan and in its guard, seconds apart | `more-repeats` |
| The test files at a commit: `cat-file blob` and `ls-tree --full-tree <sha> -- greet.test.mjs` | 18 | 3 | `readTip` and `listTree` (`src/checks/tests-guard.ts:85`, `:58`) | Once per guard run, the same blobs each time | `more-repeats` |
| Whether the clone is partial: `config --get-regexp ^(extensions\.partialclone\|remote\..*\.promisor)$` | 10 | 1 | `partialClone` (`src/workspace/clone-git.ts:168`) | Once per own git directory: four base merges, four mutant runs and two pushes | `more-repeats`, or `common-dir` if it takes the clone's configuration along |
| Whether one commit is an ancestor of another: `merge-base --is-ancestor <sha> <sha>` | 12 | 7 | `offLine` (`src/brewers/clone-reads.ts:93`) 4 of one question, `isAncestor` (`src/workspace/branch-push-git.ts:247`) 6, `leftOutFor` 2 | `offLine` once per Taster of the second taste round, four in one pass | `more-repeats`, or `change-reads` if it takes it along |
| The worktrees of the clone: `worktree list --porcelain -z` | 28 | 1 | `listWorktrees` (`src/workspace/attempt-worktrees-git.ts:257`) through `attach` and `clean` | Once per attempt start and per cleanup; a `worktree add` comes between two of them, so the answer changes each time | none: it is not a repeat |
| The status of an attempt worktree in the cleanup | 29 | 24 | `statusOf` (`src/workspace/worktree-removal-git.ts:50`) | The killed life's four worktrees are asked again by the restart's cleanups; otherwise each worktree is asked once | none: a brewer may change the folder between two cleanups |

No process is counted in two rows.
The state branch's `add -A` and `diff --cached --quiet` also run 32 times each with one argv, but the folder they read changes before each flush, so they are not repeats.

## The test map memo

`testMaps` (`src/checks/test-map.ts`) remembers a repository's test map, or that it has none, at a full 40-hex commit sha, for as long as the driver lives; the one reader the driver builds is shared by every reader serve wires ([ADR 1390c](../../adr/1390c-a-test-map-read-at-a-full-commit-is-read-once.md)).
It holds 64 entries and drops the oldest read first.
Nothing in that time can change the answer: a commit's tree is fixed by its sha, and the question names the commit only.
A read by branch name or short sha, and a read that failed, timed out or was stopped, is never kept and asks again.

## What each planned fix takes away

- `common-dir` remembers the common git directory per opened worktree manager, worktree merge, merge tree and branch push (`asked` and `ownNamesOf` in `src/workspace/clone-git.ts`): the 23 asks of 2 questions above, each opener asking once.
- `test-map-memo` remembers the test map at a full commit sha for the driver's life, shared by every reader serve wires: the 55 asks of 4 questions above; the 5 reads of a map by branch name (`ls-tree -z refs/heads/foedrum/<attempt> -- .foedrum/test-map.jsonc`) still ask.
- `change-reads` remembers one range's change and house-yeast reads in `createAttemptPlans` (`remembered` in `src/brewers/clone-reads.ts`), for the last 8 ranges and not after a failed read: the 60 asks of 16 questions above, at least the four-in-one-pass of each taste round.
- `more-repeats` is left with the attempt branch's commit, the state worktree's head, the fetch per attempt, the guard's repeated diff and test files, the partial-clone question and the ancestry checks, unless one of the three above takes it along.
