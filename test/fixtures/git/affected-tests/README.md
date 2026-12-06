# git's answers to the affected tests' shell, written for one change

What `git` answers the shell of `scripts/affected-tests.ts` (`affectedByChange`, ADR 0241) for the repository below, and the working tree it reads, in `change.json`.
`test/unit/affected-tests-recorded-git.test.ts` answers its fake git with them, in place of the real git of the removed `test/integration/affected-tests.test.ts` (#1530).

**Not captured from git yet.** These answers were written by hand from the repository's commands and the format of each git command, with the shell of the session that wrote them refusing every git command that is not a commit command, so no recording was made. Record them again as the last section says and compare before relying on them; a difference is a fixture to fix, never a test to bend.

## The repository

`git init -b main`; the first commit (`Base`) holds, each one line:

- `src/cli/deep/format.ts` (`export const format = 1;`), `src/cli/status.ts` (imports `format`), `src/schemas/order.ts`, `src/gone.ts` and `src/still.ts`;
- `test/unit/cli/status.test.ts` (imports `status`), `test/unit/cli/format.test.ts` (imports `format`), `test/unit/order.test.ts`, `test/unit/gone.test.ts`, `test/unit/still.test.ts` (each imports its `src/` file) and `test/unit/untouched.test.ts`.

`refs/remotes/origin/main` is made to point at `Base`. Then the change:

- committed as `Change the format`: `src/cli/deep/format.ts` becomes `export const format = 2;`;
- not committed: `src/schemas/order.ts` becomes `export const order = 2;`, `src/gone.ts` is deleted, not staged, and `test/unit/new.test.ts` is created, not added.

## The files

`worktree` is the text of each file of the working tree that ends in `.ts`; `src/gone.ts` is not in it, as it is gone.
`answers` is each command's whole stdout, the paths NUL-separated (`\u0000` in the JSON):

- `diffSinceMergeBase`: `git diff --name-only --no-renames -z <Base>`;
- `diffSinceLastCommit`: the same with `Change the format` as the base;
- `untracked`: `git ls-files -z --others --exclude-standard`;
- `typescript`: `git ls-files -z --cached --others --exclude-standard -- *.ts`, the tracked files first, `src/gone.ts` among them, then the untracked one.

`git merge-base HEAD origin/main` answers `Base`'s id and a newline; the test makes an id of its own.

## Recording again

Build the repository by those commands in a folder under `.foedrum/tmp/`, with `GIT_CONFIG_GLOBAL` pointing at an empty file, `GIT_CONFIG_NOSYSTEM=1`, and `GIT_AUTHOR_*` and `GIT_COMMITTER_*` set to `Test`, `t@example.com` and `2026-12-05T12:00:00Z`.
Run the four commands there and copy each stdout; format the file with `npm run lint -- --write`.

A change under `test/fixtures/` makes `npm run check` run every test file (`scripts/affected-tests/core.ts`), so a change to this folder runs the whole suite.
