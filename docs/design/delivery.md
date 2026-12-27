# Delivery

Foedrum ships as an npm command-line program with a companion Claude Code plugin ([ADR 0016](../adr/0016-delivery-npm-cli-and-companion-plugin.md)):

| Part | What it is | How users get it |
|---|---|---|
| `foedrum` CLI | The engine (`foedrum serve`), `init`, `doctor`, `status`, `stuck`, `replay`, and the default brewers, recipes and lenses | `npm install --global foedrum` or `npx foedrum`, published with provenance from the second version on |
| Claude Code plugin | One skill, `/foedrum:<command>`, per command of the registry that is not terminal-only ([the plugin](humans/plugin.md)), in `plugin/`; Markdown only, each runs the CLI with `--via plugin` ([ADR 0125](../adr/0125-the-foedrum-plugin-is-markdown-skills-that-run-the-terminal-with-via-plugin.md)) | `claude plugin marketplace add EdwinBekaert/foedrum`, then `claude plugin install foedrum@foedrum --scope project`, in the Brewery's clone |
| Brewery | The user's control repository | `foedrum init` |
| Brewhouse (M8) | Dashboard served by the engine | `foedrum serve` prints its local address |

Run from a checkout, `foedrum init` offers a `foedrum` command in a user folder on the PATH that runs the checkout's `src/cli/main.ts` ([ADR 0210](../adr/0210-foedrum-init-writes-the-foedrum-command-into-a-user-folder-on-the-path.md)).
Run from the installed package, it writes none and, when no `foedrum` but npx's own is on the PATH, says to run `npm install --global foedrum` or `npx foedrum <command>` ([ADR 0390](../adr/0390-foedrum-init-offers-the-shim-only-from-a-checkout.md)).
Until `foedrum` is on the PATH, `/foedrum:init` runs a checkout's `src/cli/main.ts` that the engineer names ([ADR 0212](../adr/0212-foedrum-init-takes-every-answer-as-an-option-and-foedrum-init-asks-them-in-a-session.md)).

The package ships the JavaScript `tsc` emits from `src/` into `dist/` (`npm run build`, `tsconfig.build.json`), not the `.ts` files, since Node strips no types under `node_modules`; development runs the `.ts` files directly ([ADR 0377](../adr/0377-the-package-ships-the-javascript-tsc-emits-and-ci-starts-the-installed-tarball.md)).
Its `files` are `dist/`, `defaults/`, `schemas/`, the Job Object helper `src/platform/job-object.ps1`, which `tsc` does not copy, and the docs [the Barkeeper's session](humans/barkeeper.md) reads: `docs/design/`, `docs/glossary.md` and `docs/architecture.md`, and no decision record ([ADR 1211b](../adr/1211b-the-barkeeper-keeps-notes-and-a-fresh-session-starts-from-the-store.md)); `bin` is `dist/cli/main.js`.
A module finds a file of the package from the package root, which lies as far above `dist/<area>/` as above `src/<area>/`: the defaults, the docs, `package.json` and the helper.
No lifecycle script builds it: CI runs `npm run build` before `npm pack`.
CI's `package` job builds, packs and installs the tarball into an empty folder outside the checkout on Linux, Windows and macOS for every push to `main`, nightly run and run by hand, and on Linux and Windows only for a pull request ([ADR 0407](../adr/0407-a-pull-request-asks-for-one-macos-job.md)), then starts the installed `foedrum` (`--version`, `--help`, `doctor`), imports every emitted module but the entry point and [the Barkeeper's hook](humans/barkeeper.md#what-it-runs) program, and runs it once more through `npx` with the tarball as the package; `ci-ok` needs it.
The job is the reusable workflow `.github/workflows/package.yml`, which CI and the release both run ([ADR 0388](../adr/0388-a-tag-on-a-green-main-publishes-through-trusted-publishing-and-a-dry-run-proves-the-rest.md)).

## The kept package of a commit of main

After its build, the package job writes the commit it builds into `dist/commit.json` (`scripts/package-commit.ts`), and fails unless the installed package names it ([ADR 2316a](../adr/2316a-ci-keeps-the-package-of-a-commit-of-main-and-an-installed-package-says-how-far-it-is-behind.md)).
On a push to `main`, and only there, its Linux leg uploads the tarball, and the job `keep-package`, which runs once `ci-ok` passed, stores it as the artifact `foedrum-<full sha>` for 90 days.
The leg's own upload has that name and lasts one day, since `ci-ok` has not passed yet when it is made.
The release calls the package job without asking for the upload, and the tarball it publishes to npm carries no commit file.

A person installs one from a checkout of Foedrum, with `gh` logged in to github.com, `npm` and `tar`:

- Stop `foedrum serve` first, since the install replaces the files a running serve loads.
- `npm run install:package` installs the package of the newest commit of `main` that passed and whose package is still kept, looking through the newest 30 CI runs of pushes to `main`, and names each newer one it passed over with why.
- `npm run install:package -- <commit>` installs the package of the commit named, by 7 to 40 hex characters, also an older one: that is how to go back.

The script takes a package only from a run of a push to `main` of `EdwinBekaert/foedrum` on github.com whose own `ci-ok` job succeeded, whatever the run's result.
It installs nothing when the commit inside the downloaded tarball is not the run's, installs with `npm install --global --ignore-scripts`, and fails when the installed package then names another commit, which it reads since every such package has the same version.
A `gh`, `tar` or `npm` call that has not ended after 5 minutes is stopped, as Ctrl+C stops the running one, and the script then fails.
The `foedrum` command that `foedrum init` offers from a checkout is a shim in a folder on the PATH, and it can hide the installed `foedrum`: remove the shim, or call the installed one by its path, under the folder `npm prefix --global` names (in its `bin/` outside Windows).

At its start, `foedrum serve` of such a package asks GitHub how many commits `main` has beyond the package's commit, records the count, and says to install the newest package and restart serve when it is not 0.
An installed package has no checkout, so it cannot do the measuring step of the recipe `split-batch`, which a serve run from a checkout does ([ADR 1770](../adr/1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md)).

### Going back and the event store

An older package refuses an event store that a newer one upgraded, in one line, and changes nothing.
So going back stops at the last change of the store's version: a package from before it cannot read the store.
Then install the newer package again.
Or move the database `.foedrum/index.db`, with its `-wal` and `-shm` files, aside, so that the older serve rebuilds it from the state branch.
What was not pushed to the state branch is lost that way, and the older package refuses a log that holds an event it does not know.

### The proof after the merge

Once after this is merged, with two kept packages: install the newer one and run it, brew one batch, then install the one before and run that.

## Releases

A tag `v<version>` pushed on a commit of `main` runs `.github/workflows/release.yml` ([ADR 0388](../adr/0388-a-tag-on-a-green-main-publishes-through-trusted-publishing-and-a-dry-run-proves-the-rest.md)):

1. `guard` checks that the tag is `v` and `package.json`'s `version`, that the commit is on `main`, and that CI's run of its push to `main` succeeded; it reads both through the GitHub API with the workflow's own token.
   Only a merge commit has such a run, so the tag goes on one.
2. `smoke` runs the package job on Linux, Windows and macOS.
3. `build` builds and packs the tarball in a fresh checkout, in a job without `id-token`, and hands it on as an artifact.
   `publish` runs only `npm publish` on that tarball, through trusted publishing: npm trades the job's OIDC token for a publish right, so no npm token is stored anywhere, and adds the provenance statement by itself.
   A prerelease version (`0.0.1-alpha.1`) goes to the dist-tag `next`, any other to `latest`.
   It runs only for a pushed tag, in the GitHub environment `npm`, whose deployment rule lets only `v*` tags in, and the trusted publisher names that environment: a branch that changes `release.yml` gets no token npm takes, whatever its file says.
   The environment has the maintainer as its required reviewer, so every publish waits for one approval on GitHub.
4. `release` creates the GitHub release for the tag with notes generated from the merged pull requests, marked as a prerelease for `next`.

Each job has only the permissions it needs: `publish` has `id-token: write` and `contents: read`, `release` `contents: write`, and no job that runs dependency code holds `id-token`.
The version changes in a pull request of its own, like any change to `package.json`.

The dry run is the same workflow run by hand (`gh workflow run release.yml`) or by a pull request that changes `release.yml` or `package.yml`: the guards print what they find as warnings, a job of its own, `publish-dry-run`, runs `npm publish --dry-run` on the same tarball outside the environment and without `id-token`, and no release is made.
It shows that the guards' API calls work, that the package installs and starts on the three platforms, and that npm takes the package.
It cannot show the OIDC exchange with npm, the environment's rule, the trusted publisher entry, the provenance badge or the release notes: only a real publish does.

### Before the first tag

npm adds a trusted publisher only to a package already on the registry, so the first version is created by the maintainer's own npm login, once, before the trusted publisher (#1022):

1. In the repository's settings, under Environments, create `npm` with a deployment rule that allows only tags matching `v*`, and the maintainer as its required reviewer.
2. Merge a pull request that sets `package.json`'s `version`, such as `0.0.1-alpha.1`, and wait for its CI on `main`.
3. Create the package on npm from that commit with the maintainer's login and 2FA: `npm run build`, then `npm stage publish --tag next`, then approve the staged version on npmjs.com.
   Staging a name that does not exist yet publishes a placeholder `0.0.0-stage` first; the version is public only once it is approved.
   This version carries no provenance.
4. On npmjs.com, in the package's settings, add a trusted publisher: GitHub Actions, organization or user `EdwinBekaert`, repository `foedrum`, workflow filename `release.yml` (the file name only), environment `npm`, and tick "allow npm publish".
   It must publish once within two days, or it is dropped.
5. Under Publishing access, choose "Require two-factor authentication and disallow tokens"; the trusted publisher keeps working.
6. Merge the next version (`0.0.1-alpha.2`), then tag its merge commit on `main` and push the tag: `git tag v0.0.1-alpha.2 <sha>` and `git push origin v0.0.1-alpha.2`.
7. When the run is green, check the provenance badge on the package's npm page and the `next` dist-tag (`npm view foedrum dist-tags`).

A `v*` tag on a commit outside `main` runs that commit's `release.yml`, so whoever may push such a tag may publish: the maintainer, and every Claude Code session on the maintainer's machine, which pushes with the same credentials; the required reviewer is what stops such a run: a session could approve it only through a `gh api` write, which the session's permission prompts ask about.

The engine runs in a terminal or as a service the user sets up (documented for systemd, launchd and Task Scheduler); it never depends on an open Claude Code session.

**Code, release:** `.github/workflows/release.yml` (a tag `v*` on a green `main`; build without `id-token`, publish the tarball in the `npm` environment; a dry run on a pull request that changes it) and the reusable `.github/workflows/package.yml` that CI calls; the maintainer's steps before the first tag on this page ([ADR 0388](../adr/0388-a-tag-on-a-green-main-publishes-through-trusted-publishing-and-a-dry-run-proves-the-rest.md)); the kept package: `.github/workflows/ci.yml` (`keep-package`), `scripts/package-commit.ts`, `scripts/install-package.ts` and `src/cli/package-behind.ts`
