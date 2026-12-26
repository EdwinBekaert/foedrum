# git's answers to the lockfile refresh after a release bump, recorded once

What git 2.56.0.windows.2 answered the claude brewer runner's own git dependencies (`realRunnerDeps` in `src/brewers/runner.ts`: the commit count and secret scan of the attempt's commits, `changedPaths` in `src/workspace/attempt-commits-git.ts`, and `openBranchCommit` in `src/workspace/merge-tree-git.ts`) when the lockfile refresh after a release bump ran (ADR 0412), recorded once by hand in a repository under `.foedrum/tmp/`, with no global or system configuration and every author and committer date set to `2026-12-07T12:00:00Z`, so the commit ids come out the same on a second recording.
`test/helpers/recorded-worktree-git.ts` answers its fake git with them, for `test/unit/claude-runner-lockfile.test.ts` (ADR 1614).

`release-bump.json` is one scenario, in the form `test/fixtures/git/attempt-worktrees/README.md` describes (`commits`, `layout`, `calls`, with `wrote`); `layout` is empty.
`wrote` holds what git wrote below the work root `root`: the `HEAD` of the git directory `root/one.git` that `git init` made, and every file `git worktree add` checked out in `root/one.tree`, its `.git` file among them; the shell removes both itself, so nothing is `removed`.
The folder of the recording is written as `/work`, with forward slashes in every path, as git writes them; the helper puts the test's folder in its place.

## The repository

`clone` is made with `git init -b main`; its first commit, `Start` (`start`), holds `package.json` (`{ "dependencies": { "greet": "1.1.0" } }`) and `package-lock.json` (`{ "greet": "1.1.0" }`).
On a branch `foedrum/12-1/implement/1`, `package.json` names `greet` `1.2.0`, committed as `Bump greet to 1.2.0` (`bumped`); then `main` is checked out again.

## The run

The brewer runner with claude's agent object, `brewerRunnerWith` over `realRunnerDeps` with the recording git, runs attempt `implement#1` of batch `12-1` with `commitsSince` at `start`.
Its plan counts commits on `foedrum/12-1/implement/1` in `clone` and has a refresh whose own remote is `nowhere.git` (which does not exist), its work root `root` and its id `one`.
claude's stream is `test/fixtures/claude-stream/success.jsonl`, the out doc says `done`, and npm is a fake that writes `{ "greet": "1.2.0" }` to `package-lock.json` in the folder it runs in.
The runner counts and scans the commits after `start`, lists the paths they changed, refreshes `package-lock.json` beside `package.json` in a scratch tree of the branch's tip, and commits it there as Foedrum on `bumped`: `refreshed` is that commit, and the branch moves to it.

## Recording again

Build the repository by those commands in a folder under `.foedrum/tmp/`, with `GIT_CONFIG_GLOBAL` pointing at an empty file, `GIT_CONFIG_NOSYSTEM=1`, and `GIT_AUTHOR_*` and `GIT_COMMITTER_*` set to `Test`, `t@example.com` and the date above.
Then run the attempt above with the runner's `git` a wrapper over `runGit` (`src/workspace/git.ts`) that keeps each command's folder, arguments, input and result, and around each call compares the files below the work root named above before and after, keeping what was written; write `{ commits, layout, calls }` here as JSON, with the folder replaced as above, and format it with `npm run lint -- --write`.
A recording again is the same file when git answers the same.
