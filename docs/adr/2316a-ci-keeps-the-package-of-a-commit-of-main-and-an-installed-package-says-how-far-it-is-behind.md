# 2316a. CI keeps the package of a commit of main, and an installed package says how far it is behind

Date: 2026-12-26 · Status: Accepted · Amends [0377](0377-the-package-ships-the-javascript-tsc-emits-and-ci-starts-the-installed-tarball.md) (the package names its commit, and CI keeps the tarball of a commit of main) and [1376](1376-serve-and-status-say-that-no-serve-runs-and-that-the-checkout-is-behind-origin-main-and-refuse-neither.md) (an installed package says how far it is behind main too)

## Context
Running Foedrum from a checkout runs whatever its working tree holds, and going back means moving that tree.
CI already builds, packs and starts the package of every commit of `main`, then drops the tarball.
An installed package has no checkout, so [ADR 1376](1376-serve-and-status-say-that-no-serve-runs-and-that-the-checkout-is-behind-origin-main-and-refuse-neither.md) leaves it saying nothing of how old it is.
This is #652, a sub-order of #646.

## Decision
- **The package names its commit.** After its build the package job writes `dist/commit.json`, `{"commit": "<40 hex>"}`, and fails unless the installed package names the run's commit. A file that names no full commit counts as none.
- **CI keeps the package of a commit of main whose `ci-ok` passed.** On a push to `main` the Linux leg of the package job uploads the tarball, and a job after `ci-ok` stores it as `foedrum-<full sha>` for 90 days. That job asks for `ci-ok`'s own result, with `always()`, since a run whose macOS jobs got no runner is no success while its `ci-ok` is. The release asks for no upload.
- **A script installs one, not a `foedrum` command**: `npm run install:package -- [<commit>]`, run from a checkout. A command would give every user a public channel that only the maintainer needs.
- **The script takes a package only from a run of a push to `main`** of `EdwinBekaert/foedrum` on github.com whose `ci-ok` job succeeded, and names the host and the repository on every `gh` call. It checks the commit inside the tarball before npm runs and the installed one afterwards, and installs with install scripts off.
- **An installed package says how far it is behind main.** `foedrum serve` asks GitHub's compare at its start, on github.com for Foedrum's own repository, and records the count with the package's commit in a table of one row. `foedrum status` and the watch board say that record for the same commit and ask GitHub nothing. A checkout stays as ADR 1376 has it, and wins where there is one.
- **Going back stops at the event store's version.** An older package refuses an event store a newer one upgraded. A person then installs the newer one again, or moves the database aside so the older one rebuilds it from the state branch ([delivery](../design/delivery.md#going-back-and-the-event-store)).

## Consequences
- An existing Brewery need change nothing: no setting, file or recipe is new.
- The event store's schema is at one version more.
- The package the release publishes to npm is packed by another job, which writes no commit file, so it says nothing of main.
- A package CI keeps runs as `foedrum` on the maintainer's machine, so whoever may push to `main` may change what it runs, as for a checkout.
- The count is as old as serve's last start, as a checkout's is.
- After 90 days a package is gone, and going back further means a checkout.
- What `gh`, `tar` and `npm` do with the installer's commands runs in no test: its unit tests make their answers up.

## Alternatives considered
- **A `foedrum` command that installs CI packages.** It needs no checkout, and gives every user a public command, with registry, plugin and docs entries, for the maintainer's channel.
- **`foedrum status` asks GitHub itself, with no stored count.** No migration, but ADR 1376 rejected a network read on each status.
- **The script refuses a package that cannot read the Brewery's event store.** It runs from Foedrum's checkout and does not know the store; the older serve already refuses it and changes nothing.
