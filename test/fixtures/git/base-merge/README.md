# git's output for the base merge, recorded once

What git 2.56.0.windows.2 wrote for the commands `src/workspace/base-merge-git.ts` sends, run by hand once in a repository under `.foedrum/tmp/`, with no global or system configuration and every author and committer date set to `2026-12-05T12:00:00Z`, so the commit ids come out the same on a second recording.
`test/unit/base-merge-git.test.ts` answers its fake git with them.

The repository:

- `main`'s first commit holds `readme.txt` (`hello`), the binary `logo.png` (bytes 0 1 2 3) and `old.txt` (`old`);
- branch `work` from it changes all three (`mine`, bytes 0 1 2 9, `changed`): commit `744be99033b5c9c2d0d1384d91ba69dcffd963fb`, the attempt's start;
- `main` then changes `readme.txt` (`theirs`) and `logo.png` (bytes 0 1 2 7) and deletes `old.txt`: commit `4670b203b2ddb9d45a762f37c4f490a89f300836`, the base's tip;
- in `work`, `git merge --no-ff --no-edit --no-verify -m "Merge main before green" --end-of-options <tip>` conflicts in all three (exit code 1).

The files, each the command's whole stdout:

- `merge-head.txt`: `git rev-parse --verify --quiet --end-of-options MERGE_HEAD` while the merge is in progress.
- `conflicts.z`: `git diff --no-ext-diff --name-only --diff-filter=U -z` then.
- `kept-status.z`: `git status --porcelain=v2 -z --untracked-files=no --ignore-submodules` then.
- `kept-grep.z`: `git --literal-pathspecs grep -l -z -I -e "^<<<<<<< " -- logo.png old.txt readme.txt` then (exit code 0).
- `half-status.z`: the same `git status` once `readme.txt` is written as `both` and added; the `git grep` of `logo.png` and `old.txt` then wrote nothing, with exit code 1.
- `concluded-rev-list.txt`: `git rev-list --parents --max-count=1 --end-of-options <head>` once `logo.png` is added, `old.txt` removed and the merge committed with `git commit --no-edit`, at `f21b847ceeb83f2b9b4cede942bf606b5d1d0168`.

To record them again, run those commands in that order in a repository under `.foedrum/tmp/` with `GIT_CONFIG_GLOBAL` pointing at an empty file, `GIT_CONFIG_NOSYSTEM=1`, and `GIT_AUTHOR_*` and `GIT_COMMITTER_*` set to `Test`, `t@example.com` and the date above, and copy each output here.
