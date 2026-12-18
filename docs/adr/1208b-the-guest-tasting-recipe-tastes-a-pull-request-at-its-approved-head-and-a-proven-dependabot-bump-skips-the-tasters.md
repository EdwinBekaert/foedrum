# 1208b. The guest-tasting recipe tastes a pull request at its approved head, and a proven Dependabot bump skips the Tasters

Date: 2026-12-18 · Status: Accepted · Amends [1208a](1208a-foedrum-pr-claims-an-open-pull-request-and-holds-its-batch-to-the-head-a-person-approved.md) (a default recipe `guest-tasting` ships, so `foedrum pr` no longer needs the Brewery to add one; and a Taster of a claimed pull request is given the change from its base to its approved head)

## Context
[1208a](1208a-foedrum-pr-claims-an-open-pull-request-and-holds-its-batch-to-the-head-a-person-approved.md) holds a claimed pull request's batch to the head a person approved and refuses to start without a recipe `guest-tasting`, but ships none and builds no input that gives a brewer the head or the base. Every attempt still started at the base as it stands, so no step ran on the head, and a Taster would have read the empty change from the commit its worktree started at to itself.

The head is a stranger's code. Its setup, its checks and the Lab tech's `npm` run on the Brewery's machine, and its diff reaches a Taster's prompt.

## Decision
- **`defaults/recipes/guest-tasting.jsonc`** is the recipe a claimed pull request is brewed with: type `brew`, test-first off, so no Gauger, no red proof and no survey of the stranger's tests. Its steps are `green`, the repository's five checks, and `taste`, one Taster on the strong level through all seven diff lenses (`diff/correctness`, `diff/acceptance`, `diff/security`, `diff/design-conformance`, `diff/test-design`, `diff/necessity` and `diff/cross-platform`). Nothing in it writes: no brewer that commits, no action that opens a pull request, and no route for a Taster's findings, since nothing could write a fix. No Innkeeper or Brewmaster offers it as a choice: only `foedrum pr` brews it.
- **Every attempt of a claimed pull request's batch starts at the head a person approved**, never at the base, which moves while a stranger's head waits. The head is the one `foedrum pr` recorded, and the head check before each attempt (1208a) still stops the batch when the pull request moved.
- **A Taster reads the change from the pull request's base to its head.** The start is the commit the head branched from `origin/<base>` in the clone, as git's `merge-base` answers.
- **A failed check goes on.** In a claimed pull request's batch, a check that fails does not stop the step: the checks after it run, and the step ends as succeeded with each reading kept, so the Taster reads every check as it ended. No route sends a failed check back. A repository setup that fails still ends the step blocked on the environment, as before. The batches of other recipes stop at their first failed check, as before.
- **The head runs only where a sandbox holds it.** At the permissions-only level, or on native Windows, the check step of a claimed pull request's batch ends blocked on the environment, naming the sandbox, before the repository's setup runs, and no check runs. Serve gives the check runner the isolation level it runs at.
- **A same-repository Dependabot bump may skip the Tasters, and only when every condition holds** (`skipsTasters`, `src/engine/guest-tasting.ts`): the pull request was opened by `dependabot[bot]`; its head branch lives in the repository it merges into, compared without case, as GitHub names repositories; it has at least one commit, and every commit was committed by `dependabot[bot]` and verified by GitHub; and it changes at least one file, every one a dependency manifest or lock file (`package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, in any folder). The facts are GitHub's, never the title or body, which whoever opens a pull request writes. A fact GitHub does not give, such as no commit or no file, never skips them.

## Consequences
- 1208a's line that this order builds no input that gives a brewer the head or the base no longer holds: a Taster of a claimed pull request reads the change from the base to the head.
- A claimed pull request on a machine without a sandbox ends blocked at its first step. The fix is a machine that sandboxes: Linux, WSL2 or macOS.
- The decision of the Dependabot skip is built and tested as a function of GitHub's facts; this change does not read those facts from GitHub, and no step is skipped by it yet.
- The claimed pull request's check step now records readings of failed checks under a succeeded step, which nothing else does; readers of a step's readings take the readings, not the ending.

## Alternatives considered
- **Start at the base and check out the head in the step.** A step would run on whatever the clone held, and the base would move under the review.
- **Route a failed check back to a fixing step.** Nothing in the recipe may write to a stranger's pull request.
- **Skip the Tasters for any bot.** A bot's login is not a proof that its commits are its own: only a verified commit of the pull request's own repository, changing only dependency files, is.
- **Refuse unsandboxed levels in `foedrum pr`.** The command is run on one machine and serve on another: the level that matters is where the head would first run.
