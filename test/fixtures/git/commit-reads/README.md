# git's answers to the commit-reading shells, recorded once

What git 2.56.0.windows.2 answered the shells that read a commit without checking it out in the clone (`openMergeTree`, `openMergedTree`, `openCommitTree` and `openBranchCommit` in `src/workspace/merge-tree-git.ts`, `readFilesAt` in `src/workspace/finding-files-git.ts`, `readPathsAt` in `src/workspace/plan-paths-git.ts`, and the house-yeast reads of `createHouseYeastReads` in `src/brewers/attempt-house-yeast.ts`), recorded once by hand in repositories under `.foedrum/tmp/`, with no global or system configuration and every author and committer date set to `2026-12-05T12:00:00Z`, so the commit ids come out the same on a second recording.
`test/helpers/recorded-worktree-git.ts` answers its fake git with them, for the recorded-answers tests in `test/unit/merge-tree-git.test.ts`, `finding-files-git.test.ts`, `plan-paths-git.test.ts` and `house-yeast-plans.test.ts` (ADR 1472).

Each file is one scenario, in the form `test/fixtures/git/attempt-worktrees/README.md` describes (`commits`, `layout`, `calls`, with `wrote`); `layout` is empty.
`wrote` holds what the merge-tree shells read of what git wrote below the work root `root`: the `HEAD` of the git directory `root/one.git` that `git init` made, so the folder is there for the files the shell writes into it, and every file `git worktree add` checked out in `root/one.tree`, its `.git` file among them.
The shells remove both themselves, so nothing is `removed`.
The folder of the recording is written as `/work`, with forward slashes in every path, as git writes them; the helper puts the test's folder in its place.

## The repositories

- `merge-tree`, `merged-tree`, `commit-tree` and `branch-commit`: `clone` is made with `git init -b main`; its first commit (`Start`, `start`) holds `app.txt` and `other.txt` (`one`) and `.gitattributes` (`* merge=always`), tagged `v1.0.0`, and the clone's configuration sets `merge.always.driver` to `true`, a driver that always resolves.
  On a branch `bottle`, `app.txt` is `the batch`, committed as `The batch` (`head`); on `main`, `other.txt` is `main`, committed as `Main elsewhere` (`clean`), then `app.txt` is `main too`, committed as `Main in the same place` (`conflict`).
  The branch `foedrum/12-1/implement/1` is made at `head`.
  Each shell gets `clone`, the work root `root` and the id `one`.
  - `merge-tree`: `openMergeTree` of `head` and `clean`, then of `head` and `conflict`.
  - `merged-tree`: `openMergedTree` of `head` and `clean`, reading `app.txt`, `other.txt` and the git directory's `packed-refs`.
  - `commit-tree`: `openCommitTree` of `head` with an edit of `app.txt` from `the batch` to `the mutant`, reading `app.txt`; then of `head` with a run that throws.
  - `branch-commit`: `openBranchCommit` of `foedrum/12-1/implement/1` with the message `Refresh app.txt`, whose run writes `app.txt` (`refreshed`) and names it; `refreshed` is the commit it made.
- `merged-tree-blobless`: after the four above, `uploadpack.allowFilter` is set in `clone`, `blobless.git` is `git clone --bare --filter=blob:none` of the clone's `file://` URL, and its `origin` is set to `nowhere.git`, which does not exist; then `openMergedTree` of `head` and `clean` in `blobless.git`, with the clone's `file://` URL as the URL Foedrum names, reading `app.txt` and `other.txt`.
- `finding-files` and `finding-files-case`: `origin` is made with `git init -b main`; `src/a.ts` (`one`, `two`) and `[x].md` (`# x`) are committed as `Initial commit` (`reviewed`), then a line `three` is added to `src/a.ts` and committed as `Add a line` (`later`); `clone.git` is `git clone --bare` of it.
  `finding-files` is `readFilesAt` at `reviewed` of `src/a.ts`, `[x].md`, `src` and `x.md`; `finding-files-case` of `SRC/a.ts` and `src/A.ts`.
- `plan-paths`: `origin` is made with `git init -b main`; `src/deep/a.ts` and `[x].md` are committed as `Initial commit` (`commit`), `uploadpack.allowFilter` set; `clone.git` is `git clone --bare --filter=blob:none` of it, and `origin` is then deleted, so a read that fetched a blob would fail.
  Then `readPathsAt` at `commit` of `src/deep/a.ts`, `src`, `src/deep`, `[x].md`, `x.md` and `src/gone.ts`.
- `house-yeast`: `clone` is made with `git init -b main`, and its commits with git's plumbing (`hash-object -w`, `update-index --cacheinfo`, `write-tree`, `commit-tree`, each with `-c core.protectNTFS=false`), so a path no Windows file system takes can be in one.
  `Initial commit` (`base`) holds `src/wait.ts` and, in `.foedrum/house-yeast/`, `waits.md` (a rule with the globs `src/**`), `accents.md` (a rule saved in Windows-1252, its `é` one byte that is not UTF-8), `link.md` (a link to `waits.md`), `folder.md/deeper.md` (a rule a folder deeper) and `notes.txt`; `Say hi` (`head`) adds `src/say "hi".ts`.
  Then `createAttemptPlans`'s plan of the default Taster's `correctness` attempt of batch `12-1`, a step after `implement` in a recipe `amber`, `implement` started at `base` and `correctness` at `head`, with the repository's rules kept in the repository.

## Recording again

Build each repository by those commands in a folder under `.foedrum/tmp/`, with `GIT_CONFIG_GLOBAL` pointing at an empty file, `GIT_CONFIG_NOSYSTEM=1`, and `GIT_AUTHOR_*` and `GIT_COMMITTER_*` set to `Test`, `t@example.com` and the date above.
Then make those calls with the shell's `git` a wrapper over `runGit` (`src/workspace/git.ts`), a fresh one per scenario, that keeps each command's folder, arguments, input and result, and around each call compares the files below the work root named above before and after, keeping what was written; write `{ commits, layout, calls }` here as JSON, with the folder replaced as above, and format it with `npm run lint -- --write`.
A recording again is the same file when git answers the same.
