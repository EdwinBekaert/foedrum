# git's answers to the cleanup scripts, recorded once

What git 2.56.0.windows.2 answered the worktree cleanup (`cleanupFolder` and `cleanWorktrees` in `scripts/worktrees-clean.ts`) and the scratch removal (`removeScratch` in `scripts/remove-scratch.ts`), recorded once by hand in repositories under `.foedrum/tmp/`, with no global or system configuration and every author and committer date set to `2026-12-05T12:00:00Z`, so the commit ids come out the same on a second recording.
`test/helpers/recorded-worktree-git.ts` answers its fake git with them, for `test/unit/cleanup-recorded-git.test.ts` (ADR 1460).

Each file is one set of repositories and the calls the script sent there, in the form `test/fixtures/git/attempt-worktrees/README.md` describes (`commits`, `layout`, `calls`, with `wrote` and `removed`); `layout` also holds each record's `HEAD`, so a record without a `gitdir` file is there too.
The folder of the recording is written as `/work`, with forward slashes in every path, as git writes them; the helper puts the test's folder in its place.

## The repositories

- `worktrees-clean`: `seed` is made with `git init -b main`, its first commit (`Initial commit`) holds `.gitignore` (`.claude/worktrees/`); `origin.git` is `git clone --bare --no-hardlinks seed`, and `main` and `hub` are `git clone origin.git`.
  A worktree `<name>` is `git worktree add -b <name> .claude/worktrees/<name> origin/main` in `main`, with `<name>.txt` (`<name>`) committed as `Work on <name>` and pushed with `-u`; a merge is, in `hub`, a fetch, `git merge --no-ff -m "Merge <name>" origin/<name>`, a push of `main` and, but for `8-develop`, `git push origin --delete <name>`, as GitHub does.
  - `7-merged`, `8-develop`, `9-open` and `10-dirty` are worktrees.
  - `12-parent`, not pushed, and in it `.foedrum/tmp/12/scratch/tree`, added `--detach` at `origin/main` and then deleted, both with `worktree.useRelativePaths` set in `main` and unset after.
  - `13-live` is a worktree.
  - `15-reviewed` is a worktree whose `.gitignore` also ignores `.foedrum/`, committed as `Ignore .foedrum/` and pushed.
  - `18-forged` is a worktree.
  - `21-submodule` is a worktree with `sub`, made with `git init -b main` and holding `a.txt` (`a`) committed as `Sub`, added as a gitlink and committed as `Add a gitlink`, and pushed.
  - Then `7-merged`, `10-dirty`, `13-live`, `15-reviewed`, `18-forged`, `21-submodule` and `8-develop` are merged, in that order.
  - `10-dirty` gets an untracked `notes.txt`; `13-live` is locked with `--reason "claude session 13-live (pid 4242)"`; `15-reviewed` gets a review's scratch clone, `git clone --shared --no-checkout` of it at `.foedrum/tmp/15/scratch/tree`, checked out `--detach HEAD`, with an untracked `mutant.txt`; `18-forged` gets `forged`, made with `git init --bare` and `core.bare` set to `false`, its `.git` file replaced by `gitdir: ./forged` and `18-forged.txt` added there.
  - Last, `.foedrum/tmp/14/scratch/tree` is added `--detach` at `origin/main` in `main`, `main`'s `.foedrum` deleted, its record's `gitdir` file deleted and the record made read-only (`attrib +R` on each entry), so git cannot prune it.

  The calls are `cleanupFolder(['--session-start'], …)` from `9-open` and from `main`, each with `CLAUDE_PROJECT_DIR` set to it, then `cleanWorktrees` in `main`, with pid 4242 alive.
- `remove-scratch`: `main` is made with `git init -b main`, its first commit holds `.gitignore` (`.foedrum/`); `.foedrum/tmp/61/scratch/tree` and `.foedrum/tmp/58/scratch/tree` are added `--detach` at `HEAD`.
  The calls are `removeScratch` of `.foedrum/tmp/61/scratch`, then of `.`, both in `main`.

## Recording again

Build the repositories by those commands in a folder under `.foedrum/tmp/`, with `GIT_CONFIG_GLOBAL` pointing at an empty file, `GIT_CONFIG_NOSYSTEM=1`, and `GIT_AUTHOR_*` and `GIT_COMMITTER_*` set to `Test`, `t@example.com` and the date above.
Then make those calls with `git` a wrapper over `runGit` (`src/workspace/git.ts`) through `gitThrough` that keeps each command's folder, arguments and result, and around each call compares the worktree `.git` files and the records' `gitdir`, `locked` and `HEAD` files below the folder before and after, keeping what was written and the outermost of what went; write `{ commits, layout, calls }` here as JSON, with the folder replaced as above, and format it with `npm run lint -- --write`.
A recording again is the same file when git answers the same.
