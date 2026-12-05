# git's answers to the attempt worktree manager, recorded once

What git 2.56.0.windows.2 answered the attempt worktree manager (`openAttemptWorktrees` in `src/workspace/attempt-worktrees-git.ts`) and `changedPaths` (`src/workspace/attempt-commits-git.ts`), recorded once by hand in repositories under `.foedrum/tmp/`, with no global or system configuration and every author and committer date set to `2026-12-05T12:00:00Z`, so the commit ids come out the same on a second recording.
`test/helpers/recorded-worktree-git.ts` answers its fake git with them, for `test/unit/attempt-worktrees-recorded-git.test.ts` (ADR 1456).

Each file is one repository and the calls Foedrum sent there:

- `commits`: the commits the recording made, by role, each the id `git rev-parse` printed;
- `layout`: the files of the worktrees and their records that Foedrum reads (a worktree's `.git` file, a record's `gitdir` and `locked`), as they were before the first call;
- `calls`: every git command Foedrum sent, in the order it sent them, with the folder it ran in, git's exit code, its whole stdout and its stderr; and, for a call that changed them, the files of the worktrees and records git wrote (`wrote`) and the folders and files it removed (`removed`).

The folder of the recording is written as `/work`, with forward slashes in every path, as git writes them; the helper puts the test's folder in its place.

## The repositories

In each of `lifecycle`, `repair` and `managed`, `seed` is made with `git init -b main`, its first commit (`Initial commit`) holds `readme.txt` (`hello`) and is `main`; `origin.git` is `git clone --bare seed`, and `user`, the user's clone, is `git clone origin.git`, switched to a branch `topic` with `readme.txt` changed and not committed, and with a worktree of its own, `mine`, added by `git worktree add -b mine ../mine main`.
The manager's work root is `foedrum`, its repository `acme/app`; `brew` is `work.txt` (`brewed`) written in a worktree and committed there as `Brew`.

- `lifecycle`, in `user`: `create` of `12-1/implement/1` at `origin/main`; `create` of `12-1/review/1` at the commit the first gave back; `brew` in the first (`brewed`); `tip` of `12-1/implement/1`; `checkout` of `12-1/plan/1`'s `app`, new at `origin/main`, then resumed at the commit it gave back; `clean` with batch `12-1` ended, scoped to it.
- `repair`, in `user`: `create` of `12-1/implement/1`, `14-1/implement/1` and `13-1/implement/1` at `origin/main`; `brew` in `13-1`'s (`brewed`); the `.git` file of `12-1`'s worktree deleted; `clean` with `12-1` ended and `13-1` live, and no scope.
- `managed`: `ensureManagedClone` from `origin.git` with `user` as its reference, not recorded; then in the bare clone it made, `foedrum/acme.app/clone.git`, `create` of `12-1/implement/1` at `origin/main` and `clean` with `12-1` ended.
- `changed-paths`: `clone` made with `git init -b main`; `src/kept.ts`, `src/changed.ts`, `src/gone.ts` and `src/old name.ts`, each one line, committed as `Start` (`start`); on a branch `foedrum/21-1/implement/1`, `src/changed.ts` changed, `src/a new file.ts` added, `git rm src/gone.ts`, `git mv "src/old name.ts" "src/new name.ts"`, committed as `The attempt` (`attempt`); then `changedPaths` from `start` to that branch.

## Recording again

Build each repository by those commands in a folder under `.foedrum/tmp/`, with `GIT_CONFIG_GLOBAL` pointing at an empty file, `GIT_CONFIG_NOSYSTEM=1`, and `GIT_AUTHOR_*` and `GIT_COMMITTER_*` set to `Test`, `t@example.com` and the date above.
Then make those calls with `git` a wrapper over `runGit` (`src/workspace/git.ts`) that keeps each command's folder, arguments and result, and around each call compares the worktree `.git` files and the records' `gitdir` and `locked` files below the folder before and after, keeping what was written and the outermost of what went; write `{ commits, layout, calls }` here as JSON, with the folder replaced as above, and format it with `npm run lint -- --write`.
A recording again is the same file when git answers the same.
