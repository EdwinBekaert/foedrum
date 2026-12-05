# git's answers to the state branch's shell, recorded once

What git 2.56.0.windows.2 answered the state branch's shell (`openStateBranch` in `src/engine/state-branch-git.ts`), on two machines sharing one origin, recorded once by hand in repositories under `.foedrum/tmp/`, with no global or system configuration and every author and committer date set to `2026-12-05T12:00:00Z`, so the commit ids come out the same on a second recording.
`test/helpers/recorded-worktree-git.ts` answers its fake git with them, for the recorded-answers tests in `test/unit/state-branch-git.test.ts` (ADR 1470).

Each file is one machine's calls, in the form `test/fixtures/git/attempt-worktrees/README.md` describes (`commits`, `layout`, `calls`, with `wrote` and `removed`); `wrote` and `removed` hold every file of the machine's state worktree git wrote or removed, its `.git` file and the files it checked out, and `layout` is empty, since the state worktree does not exist before the first call.
A scenario with two machines has a file for each, `<scenario>-a.json` and `<scenario>-b.json`, and a test replays each with a recorded git of its own in one folder.
The folder of the recording is written as `/work`, with forward slashes in every path, as git writes them; the helper puts the test's folder in its place.

## The repositories

In each scenario, `seed` is made with `git init -b main`, its first commit (`Brewery`) holds `foedrum.jsonc` (`{}`); `origin.git` is `git clone --bare --no-hardlinks seed`.
A machine `<m>` is `<m>/brewery`, `git clone origin.git`, with its work root `<m>/root`, the state worktree `<m>/root/state`, and its database `<m>/foedrum.db`.
To record an event is to append it and, when `isStepBoundary` says it ends a step, flush, as the engine does; every such flush pushed.

- `rebuild`: `a` starts, then records `batch.ordered` of `b1` (issue 6) and `b2` (issue 7), `step.scheduled` and `step.started` of `b1`'s `plan` 1, keeps its out doc `{ "status": "done" }` and `# Plan`, records its `step.finished` with `plan-1.md`, `release.observed` of `acme/lib-core` 2.4.0, `step.scheduled` of `b2`'s `brew` 1, the effect `comment` of it with `{ "id": 9 }`, and `batch.waiting` of `b2` on `b1`; the deadlines at 12:30, 12:45 and 12:50 on 2026-10-15.
  `pushed` is the commit of the last push.
  Then `a`'s database is deleted and `a` starts again; then `b` starts.
- `another-engine`: `a` starts and records `batch.ordered` of `b1`; `b` starts and records `batch.ordered` of `b2` (issue 7), `b`'s `pushed`; `a` appends `batch.ordered` of `b3` (issue 8) and flushes, which is rejected, `a`'s `local` being its worktree's head then; `a` starts again, which stops; `a`'s database is moved aside, and `a` starts again.
- `stale-locks`: `a` starts and records `batch.ordered` of `b1`; `brewery/.git/refs/heads/foedrum/state.lock` and `brewery/.git/worktrees/state/HEAD.lock` are made empty; `a` appends `batch.ordered` of `b2` (issue 7) and flushes, `pushed` its commit.
- `remote-hook`: `a` starts and records `batch.ordered` of `b1`, `pushed` its commit; `origin.git/hooks/pre-receive` is made, `echo "state pushes are closed" >&2` and `exit 1`; `a` appends `batch.ordered` of `b2` (issue 7) and flushes, which fails.

## Recording again

Build each scenario by those commands in a folder under `.foedrum/tmp/`, with `GIT_CONFIG_GLOBAL` pointing at an empty file, `GIT_CONFIG_NOSYSTEM=1`, and `GIT_AUTHOR_*` and `GIT_COMMITTER_*` set to `Test`, `t@example.com` and the date above.
Then make those calls with `openStateBranch`'s `git` a wrapper over `runGit` (`src/workspace/git.ts`), one per machine, that keeps each command's folder, arguments and result, and around each call compares the files below the machine's state worktree before and after, keeping what was written and what went; write `{ commits, layout, calls }` here as JSON, with the folder replaced as above, and format it with `npm run lint -- --write`.
A recording again is the same file when git answers the same.
