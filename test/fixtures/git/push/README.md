# git's answers to the openPullRequest push, recorded once

What git 2.56.0.windows.2 answered the push of the openPullRequest action (`src/workspace/branch-push-git.ts`), recorded once by hand in repositories under `.foedrum/tmp/`, with no global or system configuration and every author and committer date set to `2026-12-05T12:00:00Z`, so the commit ids come out the same on a second recording.
`test/helpers/recorded-push-git.ts` answers its fake git with them, for `test/unit/branch-push-recorded-git.test.ts` (ADR 0557).

Each file is one repository and the calls `openBranchPush` sent in its clone:

- `commits`: the commits the recording made, by role, each the id `git rev-parse HEAD` printed;
- `calls`: every git command the push sent in the clone, each once, with its input on stdin when it had one, git's exit code, its whole stdout and its stderr. The scan's patch calls (`--patch`) were recorded with `--no-renames`; the helper matches such a call whichever rename option it carries, since these repositories hold no rename and git prints the same patch either way.

Two things are written in place of what git printed: the folder of the recording as `/work`, and the GitHub token the scans find as `<token>`, which the helper puts back at run time, so no scanner takes a fixture for one that holds a token.
The token is `ghp_` followed by `A1b2` nine times.

## The repositories

Each repository is a `seed` made with `git init -b main`, whose first commit (`Initial commit`) holds `readme.txt` (`hello`); `origin.git` is `git clone --bare seed`, and `user`, the clone, is `git clone origin.git`, switched to a branch `work` (`start` is its first commit).
Each commit is `git add` of its files and `git commit -m <message>`.

- `pushes`: `plan.txt` (`plan`) committed as `Plan` (`plan`). A second clone of the origin, `other`, commits `Left by an ended batch` with `--allow-empty` (`left`), pushes it to `foedrum/acme.brewery/13-1/acme.app`, and commits `Pushed after the check` (`moved`). The calls: `push` of `plan` to `foedrum/acme.brewery/12-1/acme.app`; `push` of `plan` to `13-1`'s branch, which is at `left` (refused: fetch first); `other` pushes `moved` to `13-1`'s branch; `replace` of `left` with `plan` on it (refused: stale info); `replace` of `moved` with `plan` on it.
- `files`: `.github/workflows/ci.yml` written, `git mv readme.txt "auth/ré adme.txt"` and `plan.txt` committed as `Plan`, then `.github` as `Add CI` (`sensitive`); `web/package.json` (`{"dependencies":{"zod":"3.24.0"}}`) and `db/migrations/1.sql` (`select 1;`) as `Add web` (`web`); `src/a.ts` (three lines), `src/b.ts` (one line) and `package-lock.json` (`{`, `}`) as `Add two sources and a lock file` (`sources`); `src/c.ts` (two lines) and the binary `src/logo.png` (bytes 0 1 2 0 255) as `Add a source and an image` (`image`). The calls: `touchedFiles` from `start` to `sensitive` and from `sensitive` to `web`; `fileAt` of `web/package.json` at `web` and at `sensitive`; `changedLines` from `web` to `sources` and from `sources` to `image`.
- `scan-<name>`: one `secretScan` from `start` to the tip (`tip`) of what each commits:
  - `clean`: `plan.txt` (`plan`) as `Plan`;
  - `author`: the same, with `--author="<token> <x@y.z>"`;
  - `encoding`: the same, committed by `git -c i18n.commitEncoding=<token> commit -m Plan`;
  - `line`: `a.txt` of the lines `line 1` to `line 20` as `Add a`, then line 3 changed to `third` and line 15 to `key <token>` as `Change a`;
  - `binary`: `src/a.ts` (two lines) and `src/logo.png` as in `files`, as `Add a source and an image`;
  - `merge`: a branch `side` from `start` commits `side.txt` (`side`) as `Side`; back on `work`, `plan.txt` (`plan`) as `Plan`; then `git merge --no-commit --no-ff side`, `plan.txt` written as `plan` and `<token>` and committed as `Merge side`.

## Recording again

Build each repository by those commands in a folder under `.foedrum/tmp/`, with `GIT_CONFIG_GLOBAL` pointing at an empty file, `GIT_CONFIG_NOSYSTEM=1`, and `GIT_AUTHOR_*` and `GIT_COMMITTER_*` set to `Test`, `t@example.com` and the date above.
Then call `openBranchPush` with `clone` the user's clone and `git` a wrapper over `runGit` (`src/workspace/git.ts`) that keeps each command's arguments, its stdin and its result; write `{ commits, calls }` here as JSON, with the folder and the token replaced as above, and format it with `npm run lint -- --write`.
A recording again is the same file when git answers the same.
