# git's answers to the tests guard, recorded once

What git 2.56.0.windows.2 answered the testsUnchanged guard (`src/checks/tests-guard.ts`) and the test map it reads (`src/checks/test-map.ts`), recorded once by hand in repositories under `.foedrum/tmp/`, with no global or system configuration and every author and committer date set to `2026-12-05T12:00:00Z`, so the commit ids come out the same on a second recording.
`test/helpers/recorded-guard-git.ts` answers its fake git with them, for `test/unit/tests-guard-recorded-git.test.ts` and `test/unit/step-commits-first-worktree.test.ts` (ADR 0556).

Each file is one repository and one run of the guard on the implement attempt of batch `12-1`, whose Gauger finished at `gauged`:

- `commits`: the commits the recording made, by role (`start`, `red`, `gauged`, `main`, `own`, `merged`, `dropped`, `edited`), each the id `git rev-parse HEAD` printed;
- `calls`: every git command the guard and the test map sent in the clone, each once, with git's exit code, its whole stdout and its stderr.

## The repositories

Each repository is `user`, made with `git init -b main`; the step `<id>`'s worktree is added with `git worktree add -b foedrum/12-1/<id>/1 <folder> <commit>`, and each commit is `git add` of its files and `git commit -m <message>`.
`.foedrum/test-map.jsonc` names one module, `app`, with `api.test.mjs` as its tests (`add.test.mjs` and `add.mjs` as its code in `import-edited`).

- `base-merge-keep`, `base-merge-drop`: `main`'s `api.test.mjs` holds `test('answers', …)`, with `assert.equal(res.status, 200);` and `assert.ok(res.body.ok);`; the Gauger adds `test('creates', …)` with the same two lines (`Red: test creates`), then the map (`gauged`); `main` rewrites the older test as `async`, with `201` (`main`); in the implement worktree at `gauged`, `git merge --no-edit main` (`merged`, where the attempt starts). In `base-merge-drop`, a commit then drops the `200` line of `creates` (`dropped`).
- `own-merge-from-gauged`, `own-merge-from-red`: the same older test and Gauger, with no change on `main`; in the implement worktree at `gauged`, `git switch -c own <gauged or red>`, a commit that drops the `200` line of `creates` (`own`), then back on the attempt's branch `git merge --no-ff --no-edit own` (`merged`). The attempt starts at `gauged`.
- `shared-removal-keep`, `shared-removal-drop`, `shared-removal-drop-in-merge`: the older test holds `assert.ok(res.body.ok);` between `const a = 1;` and `const b = 2;`, then `const c = 3;` and the `200` line; the Gauger moves the `ok` line into a new `test('moved', …)` (`Red: test moved`), then the map (`gauged`); `main` drops the `ok` line of the older test (`main`). In the implement worktree at `gauged`: `git merge --no-ff --no-edit main` (`merged`), and in `shared-removal-drop` a commit that drops the `ok` line of `moved` (`dropped`); in `shared-removal-drop-in-merge`, `git merge --no-ff --no-commit main` then that file committed as the merge (`merged`). The attempt starts at `gauged`.
- `import-edited`: `main` holds `readme.txt`; the Gauger adds `add.test.mjs`, which imports `add` from `./add.mjs` and asserts `add(1, 2)` is `3`, and a stub `add.mjs` (`red`), then the map (`gauged`); the implement attempt, started at `gauged`, imports from `./sum.mjs` instead (`edited`).

## Recording again

Build each repository by those commands in a folder under `.foedrum/tmp/`, with `GIT_CONFIG_GLOBAL` pointing at an empty file, `GIT_CONFIG_NOSYSTEM=1`, and `GIT_AUTHOR_*` and `GIT_COMMITTER_*` set to `Test`, `t@example.com` and the date above.
Then run `guardTests` with `testMaps` on it as `recorded-guard-git.ts` does, `clone` the repository and `git` a wrapper over `runGit` (`src/workspace/git.ts`) that keeps each new command's arguments and result, and write `{ commits, calls }` here as JSON; format it with `npm run lint -- --write`.
A recording again is the same file when git answers the same.
