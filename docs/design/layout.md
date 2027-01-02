# Layout

**Foedrum repository:**

```
src/
  cli/          entry point and commands
  engine/       events, fold, store, state branch, scheduler, supervisor, executor
  brewers/      brewer loading, prompt assembly (ADR 0041), house-yeast selection (ADR 0122), CLI invocation
  recipes/      schema and loading
  github/       client, auth, intake, projection
  workspace/    git (a non-interactive runner with timeouts) and worktrees
  platform/     OS differences: removal, path comparison, process trees ([cross-platform rules](platform/cross-platform.md))
  checks/       gravity readings and the setup, the red proof, the testsUnchanged guard, the test map and its survey, the uncovered-line check, Brett's mutant runs (ADR 0274, ADR 0298, ADR 0313), the lines a change only moved, which a mutant run leaves out and the list of decision records a change asks its reviewer to read, which `scripts/adr-list.ts` prints, takes no record from (ADR 0844b, ADR 2062b) and `src/brewers/adr-list-at.ts` reads with git in the clone for the design-conformance lens (ADR 2056)
  evals/        flight, blind tasting, tasting suggestions
  schemas/      zod schemas (source of types, validation and JSON Schema)
  formats/      JSONC, frontmatter and TOML readers (limits for untrusted input: 64 levels, 1 MiB; ADR 0020), TAP, JUnit XML, LCOV and Cobertura readers (ADR 0274), the system map's manifest readers (ADR 0317, ADR 0320), and git diff readers; the limits and filters the texts of an attempt's inputs share (`input-text.ts`)
schemas/        JSON Schema files generated from src/schemas (npm run schemas)
defaults/       default brewers, recipes and tasting lenses, and models.jsonc, which translates the levels and efforts the default brewers name and merges entry by entry under the Brewery's (ADR 0153, ADR 0397), and barkeeper/guide.md, the guide the Barkeeper's session starts with (ADR 1211b), and barkeeper/helper.md, the brewer file of `foedrum helper` (ADR 1211h)
scripts/        development scripts: the check, the gate, the review's tools, npm run demo (a scratch Brewery brewed with Pint's steps and a parallel group of four lenses whose findings all go back once (ADR 0354), through serve's seams with the tests' fakes, then foedrum lenses, brew, resume and replay, and an order mashed to a plan that waits for its review; and `npm run demo -- ladder`, an order planned across a library and an application, the library released and the application bumped to it, two pull requests that name each other and the order closed; ADR 0097, ADR 0139, ADR 0185, ADR 0193, ADR 0283, ADR 0294); never shipped
plugin/         companion Claude Code plugin (Markdown commands and skills)
test/           unit, property, chaos, integration; helpers/ holds the fakes, never shipped (the package's files are dist/, built from src/, defaults/, schemas/, src/platform/job-object.ps1 and, of docs/, design/, glossary.md and architecture.md; docs/design/delivery.md)
docs/
```

**A Brewery:**

```
foedrum.jsonc     the Brewery's owner/name (brewery) and GitHub API (githubApi); repositories (source, base, intake filter and alias, check commands, test report, setup, toolchain allowlist; ADR 0023, ADR 0050), allow-listed users (users), concurrency, the open-order limit (openOrders), how often the intake polls (pollEvery), budgets, permission ceiling (schema so far: the Brewery, the GitHub API, users, concurrency and pollEvery (ADR 0068), openOrders (ADR 0217, ADR 2341), source and base, checks, test report, setup, tools, house-yeast and test-map fallbacks, intake filter and alias, and ceiling; [configuration files](recipes/configuration.md); the ceiling: ADR 0026)
models.jsonc      each agent's model per level and effort word per effort (updated by blind-tasting pull requests)
.claude/settings.json  enables the foedrum plugin for sessions opened in the Brewery (written by foedrum init, ADR 0199)
brewers/          custom and overriding brewers (*.md)
recipes/          custom and overriding recipes (*.jsonc)
lenses/           custom and overriding tasting lenses: diff/*.md review a diff, plan/*.md a plan (ADR 0143); a brewer input "lens:diff/<name>" or "lens:plan/<name>" reads one (ADR 0098)
house-yeast/      Brewery-layer rules, and repository-layer rules for repositories with the Brewery fallback ([house yeast](house-yeast.md))
test-maps/        <owner>/<name>.jsonc: the test map of each repository with "testMap": "brewery" ([the test map](checks/test-map.md))
.foedrum/         local (git-ignored): SQLite index (index.db; foedrum status, replay and doctor open it read-only), local.jsonc (this machine's work root, clones, keepAwake, notify and quietHours, ADR 0063, ADR 0195, ADR 1062), serve-log/<YYYY-MM-DD>.log (the lasting lines `foedrum serve` prints, a failed intake read with its reason even on a terminal, one file per UTC day, the last seven days kept, ADR 1666, ADR 1954), ticket-reads/<owner>/<name>/<n>.json (which parts of a ticket `foedrum ticket read` printed, which `ticket rewrite` goes by, [ADR 1211g](../adr/1211g-the-barkeeper-reads-and-edits-any-ticket.md))

Work root (outside the checkout, default ~/.foedrum/<owner>.<name>/): brewery.json (the Brewery it belongs to) and drivers/<owner>.lock (one per driver), ADR 0037; per repository <owner>.<name>/ with attempts/<batch>/<step>/<attempt> (worktrees), clone.git (managed clone) and git-dirs/ (a git directory per base fetch, base check merge-tree, pair check merge-tree or review, ADR 0090, ADR 0137, ADR 0198, ADR 0230 and ADR 1211c, and beside one a <uuid>.tree worktree, of a merged tree for its checks, ADR 0203, or of a pull request's head for its review, with the base's files in .foedrum-base/; one a stopped call left goes at the first cleanup an hour on, ADR 0130); ADR 0029; review-settings/<session>.json (a review session's settings file, removed when the review ends and left by a kill); state/ (the state branch's worktree) and beside it state.lock (its writer lock, ADR 0107) and no-hooks/ (the empty hooks folder its git runs with, so no hook of the Brewery's clone runs, ADR 0024); brewery-orders/<batch>/<step>/<attempt>/ (a checkout of each repository for a Brewery order's read-only attempt, ADR 0301); barkeeper/<session>/ (a session of foedrum barkeeper: its settings, its prompt and a checkout of each target repository) and beside it <session>.lock, which the session holds while it lives ([the Barkeeper's session](humans/barkeeper.md#checkouts)); discuss/<session>/ (a session of foedrum discuss: its settings, its prompt, its checkouts and talk.json, which binds its commands to the ticket) and beside it <session>.lock, which the session holds while it lives ([a discussion](humans/barkeeper.md#a-discussion-about-one-ticket)); and attempt-settings/<batch>/<step>/<attempt>.json, ADR 0059 and ADR 0063, with <attempt>.system.md beside it (the attempt's system prompt file, ADR 0183)

Branch foedrum/state: batches/<id>/events.jsonl and out docs (<step>-<attempt>.md), events.jsonl for events without a batch; committed at every step boundary (ADR 0024)

Branch foedrum/proof: <batch>/<step>/<file>, one folder per batch, the Lab tech's screenshots, video and recorded commands, written by the engine after its step and deleted with the batch's archive, never on main (ADR 1879); its worktree is proof/ in the work root
```

**A target repository** receives only what its bottles bring, plus:

```
.foedrum/house-yeast/                repository-layer rules (one Markdown file per rule), committed in bottles ([house yeast](house-yeast.md))
.foedrum/test-map.jsonc             where each module's code, tests and reports are, confirmed in the pull request that carries it ([the test map](checks/test-map.md))
.foedrum/recipes/, brewers/, lenses/ the repository's own recipes, brewers and lenses (lenses in diff/ and plan/), for its orders only, unless its entry in foedrum.jsonc sets projectFiles to false ([recipes](recipes/recipes.md), ADR 2269c, ADR 2269e)
refs/foedrum/claims/issues/<n>       the claim on an issue a Brewery took from it ([target-repository issues](intake/target-issues.md), ADR 0043)
foedrum/<owner>.<name>/<rest>        branches, prefixed with the Brewery that pushed them ([the state branch](engine/state-branch.md))
```

On a claimed issue it also gets the Brewery's assignee, the `foedrum:claimed` label until the claim is released, and claim and release comments ([target-repository issues](intake/target-issues.md)).
Its issues are also opened, labelled, commented on and closed by [`foedrum group`, `file`, `label` and `close`](humans/commands.md#issues-and-pull-requests), which a person types, or the Barkeeper with the right of each.
[`foedrum ticket`](humans/commands.md#tickets-and-milestones) rewrites one of them, sets its size or its milestone, and `foedrum milestone close` closes a milestone.
A [discussion](humans/barkeeper.md#a-discussion-about-one-ticket) of one of its issues comments on it, rewrites it and takes a label off it with `foedrum talk`.
