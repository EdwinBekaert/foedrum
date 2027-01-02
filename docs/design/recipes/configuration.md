# Configuration files

Both are JSONC with a `$schema` reference for editor autocompletion; unknown fields are rejected.

**`foedrum.jsonc`** (`src/schemas/brewery-config.ts`, `schemas/foedrum.json`) maps each registered repository's checks to commands ([ADR 0023](../../adr/0023-language-independent-recipes.md)):

```jsonc
{
  "$schema": "./.foedrum/schemas/foedrum.json",                  // for editors; `foedrum init` writes none yet
  "permissionCeiling": ["run(npm *)", "run(dotnet *)"],         // the most a repository may add
  "schedules": [                                                 // the Brewery issues serve opens when due (ADR 1893, ADR 2339)
    { "recipe": "repitch", "every": "28d" },
    { "recipe": "rack", "every": "28d", "after": "repitch" }
  ],
  "defaultRecipe": "mash-in",                                    // this and the next four name what fills a role (ADR 2339)
  "pullRequestRecipe": "guest-tasting",
  "barkeeperRecipe": "nip",
  "evaluationRecipe": "split-batch",
  "sanitizerBrewer": "sanitizer",
  "webAccess": true,                                             // false: no Hop scout, Barkeeper's session or discussion reaches the web (ADR 0841, ADR 1211a, ADR 1211f)
  "repositories": {
    "acme/billing": {
      "checks": {                                                // all five, a command or null
        "build": "dotnet build",
        "typecheck": null,                                       // not available: skipped and recorded
        "lint": { "run": "dotnet format style --verify-no-changes", "files": true }, // takes paths (ADR 0381)
        "format": { "run": "dotnet format --verify-no-changes", "windows": "…" },
        "test": "dotnet test --logger junit"
      },
      "testReport": { "format": "junit", "path": "tests/TestResults/results.xml" },
      "setup": { "command": "dotnet restore", "timeout": "15m" },  // before a brewer attempt and a check step's checks (ADR 0163)
      "afterRules": { "command": "dotnet run --project tools/index", "timeout": "5m" }, // after the repository's rules are written (ADR 1190b)
      "systemRun": { "start": "dotnet run", "settle": "20s" },   // the system run of a proven Dependabot bump (ADR 2008)
      "tools": ["run(dotnet test*)", "run(dotnet build*)"],      // added to every brewer's allowlist but a pilot's and a Hop scout's (ADR 1981d, ADR 0841b)
      "houseYeast": "repo",                                      // or "brewery" (ADR 0018)
      "testMap": "repo",                                         // or "brewery" (ADR 0274)
      "projectFiles": true,                                      // false: not the recipes, brewers and lenses of its .foedrum/; default true (ADR 2269e)
      "alias": "billing",                                        // batches billing-<issue>
      "intake": { "labels": ["foedrum"] },                      // claim and brew its labelled issues
      "sensitivePaths": [".github/workflows/**", "src/Auth/**"], // named when a batch touches them, and to the brewers that read the repositories (ADR 0201, ADR 2028)
      "orderDependabot": true,                                   // serve orders a proven bump and the later round of a reviewed pull request of Dependabot or `users` itself; default true (ADR 1880, ADR 2058, ADR 0586a)
      "description": "the billing service; deploys on every merge" // one line the system map shows (ADR 0317)
    }
  }
}
```

- `checks` requires all five keys, so a missing check is always an explicit `null`.
  It may add a sixth, `testChanged`, a command written the same way whose every line holds `{base}`, such as `"testChanged": "npx vitest run --changed {base}"`: a check step runs it in place of `test` from the commit the batch's change starts from, and setting it says that the pull request's checks run the full `test`, the full gate ([check steps](../checks/check-steps.md), [ADR 0242](../../adr/0242-a-repository-can-name-a-fast-local-test-and-its-pull-request-checks-are-the-full-gate.md)).
  It needs a `test` check, and `foedrum doctor` lists, per repository, which test the check step runs and what the full gate is.
  It may also add `testFiles`, a command written the same way whose every line holds `{files}`, such as `"testFiles": "node --test {files}"`, replaced by test files' paths with a space between them: a Brett mutant's run then runs only the test files Brett names for it and the test files the batch added or changed, instead of the whole `test` check, and so does a red proof, with the test files the proven step added or changed, and it needs a `test` check too ([check steps](../checks/check-steps.md), [ADR 0512](../../adr/0512-the-red-proof-runs-only-the-test-files-the-step-changed-when-the-repository-names-testfiles.md), [ADR 0489](../../adr/0489-brett-s-mutants-run-the-tests-brett-names-with-no-baseline-coverage-run.md)).
  It may also add `testMerged`, a command written the same way, such as `"testMerged": "node --test --test-reporter=tap --test-reporter-destination=.foedrum/tmp/test-report.tap"`, the `test` line without its coverage flags but with its TAP report, which names a failed run's tests: the checks of an open pull request's merged tree run it in place of `test`, so a repository can leave out the coverage flags nothing reads there, while a check step's own run keeps `test`; it needs a `test` check too ([check steps](../checks/check-steps.md), [ADR 1818](../../adr/1818-a-merged-tree-check-runs-no-coverage-and-a-draft-pull-request-waits-for-ready-before-its-whole-suite-run.md)).
  A command is one line, or `{ "run", "windows", "macos", "linux" }` with per-OS overrides.
  `"files": true`, which any command object takes and only a `lint`, `format` or `test` command's is read, says its line takes paths: the checks before a brewer's end then add the changed files to lint and format, and the red step's test files to test, which otherwise does not run there; a check step runs the line as written ([ADR 0381](../../adr/0381-a-brewer-that-writes-code-runs-the-quick-checks-before-its-end-and-is-sent-back-once.md)).
- `checks.ciTestStep` is the name of the step of the repository's CI jobs that runs its tests, optional: a failed job whose first failed step comes before it never ran the tests, so it runs again and counts no round ([open pull requests](../intake/open-pull-requests.md), [ADR 1758](../../adr/1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md)).
- `concurrency` and `checkConcurrency`, at the top level, follow the file while `foedrum serve` runs, as every setting it [takes over](#while-serve-runs) does, so `foedrum concurrency <n> [--checks <n>] [--open-orders <n>] [--reviews <n>]`, which writes these two, `openOrders` and `reviewConcurrency`, and a hand edit take effect without a restart ([limits](../intake/limits.md), [ADR 1758](../../adr/1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md)).
- `barkeeperDecidesReady`, at the top level, is true unless the file says false: a pull request Foedrum opened then stays a draft until `foedrum ready` gave its head a verdict and every check on that head passed ([the last word](../humans/github.md#the-last-word), [ADR 1211c](../../adr/1211c-the-barkeeper-has-the-last-word-on-ready-to-merge-and-reviews-run-when-asked.md)).
  After an upgrade, a pull request already marked ready whose merge brief still holds gets a new brief and waits for a verdict as a draft too; `"barkeeperDecidesReady": false` marks a pull request ready once its checks pass, as before, and `foedrum ready` is then refused, [but for a head pushed by hand that still waits](../humans/commands.md#the-verdict-and-the-review).
  `false` also refuses the Barkeeper [`foedrum merge-after`](../humans/commands.md#merge-after), which a person may still give, and a wait holds under either value.
  It refuses the Barkeeper [`foedrum point`](../humans/commands.md#the-outcome-of-a-problem) and `send-back --points` too, which a person may still give.
  Both `barkeeperDecidesReady` and `reviewConcurrency` follow the file while `foedrum serve` runs, as every setting it [takes over](#while-serve-runs) does.
  The Barkeeper has no command that changes `barkeeperDecidesReady`.
- `reviewConcurrency`, at the top level, is a whole number from 1 to 20, default 2: how many sessions of [`foedrum review`](../humans/commands.md#the-verdict-and-the-review) and of [`foedrum fix`](../humans/commands.md#a-small-fix) run at once, the two together, which take no brewing slot.
- `helperConcurrency`, at the top level, is a whole number from 1 to 20, default 2: how many [helpers](../humans/barkeeper.md#helpers) of `foedrum helper` run at once, which take no brewing slot; one more waits.
  It is the engineer's to set, and each helper reads it as it starts.
  A helper's model level, effort and deadline are `model`, `effort` and `deadline` of the brewer file `brewers/helper.md`; `model` and `effort` are read of that brewer alone, and refused in every other brewer file.
- `fixBrewers`, at the top level, is a list of 1 to 20 brewer names `foedrum fix` may name, `scrivener-docs`, `nipper`, `gauger` and `finer-fine` when left out; one that writes and commits nothing is refused all the same ([a small fix](../humans/commands.md#a-small-fix), [ADR 2373](../../adr/2373-a-small-fix-of-a-pull-request-is-pushed-after-its-commit-is-approved.md)).
- `fixLines`, at the top level, is a whole number from 1 to 1000, default 50: how many changed lines a small fix may hold, tests included.
  It follows the file while `foedrum serve` runs, and `fixBrewers` is read as each fix is ordered.
- `testReport` is `{ "format": "tap" }` (the test command writes TAP to standard output), `{ "format": "tap", "path": … }` or `{ "format": "junit", "path": … }`; the path is relative to the worktree, never leaves it, and uses only file names Windows can create (no device names such as `con`, no trailing dot or space, none of `<>:"|?*` or control characters).
  A test report needs a `test` command.
  The red proof reads the test map's reports, not this one; freshness by runs reads where it is written ([the test map](../checks/test-map.md)).
- `schedules`, at the top level, is a list of entries that `foedrum serve` runs: when an entry is due it opens a Brewery issue titled for the entry, labelled `recipe:<recipe>`, with the entry's `repository` on its first line and its `body` after it, and none while the entry's last issue is open ([the Cellar](../engine/drivers.md), [ADR 1893](../../adr/1893-foedrum-jsonc-schedules-are-run-by-serve.md)).
  An entry has a `recipe` (one of the Brewery's), `every` (a whole number of days from `1d` to `9999d`, counted from when the entry's last issue was opened) and, all optional, `on` (`mon` to `sun`), `at` (a local time `HH:MM` on a 24-hour clock, in the machine's time zone), `repository` (one of the Brewery's `owner/name`), `body` (the text of the issue, such as `lenses: design-conformance`) and `after`.
  `after` names the recipe of another entry with the same repository: the entry then opens once its own days have passed, the other entry's last issue is newer than its own last, and that issue's batch has asked its list or ended, or the issue is closed or 28 days old ([ADR 2339](../../adr/2339-each-role-is-a-setting-and-rack-is-a-schedule.md)).
  A cleanup recipe, one with an `archive` step, has to run `after` the entry of a learning recipe, one with a step that `chooses` proposals, while a learning recipe that is not turned off exists; so a cleanup without learning takes the `repitch` entry out, turns `repitch` off and leaves `after` out.
  That, an `after` that names no entry or its own, and a circle of entries are refused when the file is loaded: `serve` and `brew` do not start, `recipe` and `order` refuse, a running serve keeps the last good settings, and `doctor` prints the line with its fix.
  With `on` or `at`, the next time is the first such weekday on or after the day `every` days after the last issue, at that time of day (midnight without `at`); an entry never opened is due at once, at serve's next read of the schedules ([the Cellar](../engine/drivers.md)).
  A recipe or repository the Brewery does not have, a recipe it [turned off](#turning-a-file-off), and an entry for a recipe and repository an earlier entry has, are refused when the file is loaded, one line each.
  `foedrum init` writes `{ "recipe": "repitch", "every": "28d" }` and `{ "recipe": "rack", "every": "28d", "after": "repitch" }` into a new file, the learning and the cleanup every 4 weeks, and changes no file that exists.
  `foedrum doctor`, and `foedrum serve` once at its start, name a learning or cleanup recipe that has no entry and is not turned off, with the entry to add, and stop nothing: an existing Brewery with only the `repitch` entry adds the `rack` one, or it is not cleaned.
  `foedrum status` lists each entry with its next time, read from the Brewery's issues, or the issue it waits for.
- `planning.subOrderLines`, at the top level, is a whole number of 1 or more, default 1500: the changed lines a plan aims each sub-order at when it splits an order, read as the input `subOrderLines` ([work breakdown](../intake/work-breakdown.md), [ADR 1802](../../adr/1802-a-plan-makes-fewer-bigger-sub-orders-and-the-brewery-sets-their-size.md)).
- `planning.subOrderMostLines` is a whole number of 1 or more, default 2500: the most changed lines a sub-order holds, so an order under it is built whole, read as the input `subOrderMostLines`; it is refused below `planning.subOrderLines`, each read with its default, so an aim alone past 2500 is refused too ([work breakdown](../intake/work-breakdown.md), [ADR 2116](../../adr/2116-a-plan-aims-at-the-brewery-s-sub-order-size-and-keeps-an-order-whole-up-to-its-most.md)).
- `lessonRepeats`, at the top level beside `concurrency`, is a whole number of 1 or more, default 2: a rule or guidance proposal of a learning list reaches a person only when that many distinct batches of the store cite it, counted by the learning list's own counter (`checkProposals`, `src/engine/learning-list.ts`, [ADR 2089b](../../adr/2089b-a-learning-list-counts-the-batches-that-cite-a-proposal-with-its-own-counter.md)).
  A proposal a person left out counts only the batches after that list, and a guidance change only the batches a sign of a wrong recipe is on ([ADR 0908e](../../adr/0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md)).
  A proposal that cites [a person's lesson](../house-yeast.md) is offered without that count, an exception too, until a person left a proposal that cites the same lesson out of a list; a lesson given again with `--always` after the cropper of that list started counts as new.
  A curation of the house yeast (a merge, a combine or a retire) cites no batch, so it reaches a person at once; once a person left it out, it waits for that many batches after that answer ([ADR 1189](../../adr/1189-the-learning-list-proposes-curating-the-house-yeast-merging-combining-and-retiring-rules.md)).
  An exception (a `do not apply when` for one rule) cites batches as a rule does, and reaches a person only when at least 2 distinct batches cite it, so a `lessonRepeats` of 1 never offers one for a single dismissal ([ADR 2061](../../adr/2061-the-cropper-proposes-a-do-not-apply-when-for-a-rule-argued-as-not-applying-in-more-than-one-batch.md)).
- `permissionCeiling` and `tools` hold rules in the words of [a brewer file's](brewers.md), such as `run(npm test)`; any other word is refused when the file is loaded, with the words it may use ([ADR 1600d](../../adr/1600d-a-brewer-s-rules-are-written-in-foedrum-s-own-words.md)).
- Every `tools` rule must stay within `permissionCeiling`, which fails closed ([ADR 0026](../../adr/0026-how-a-permission-ceiling-covers-a-rule.md)).
  A ceiling rule covers the same word when it has no specifier, when its specifier is the rule's, or when its specifier, read as a glob, matches the rule's specifier (`run(dotnet *)` covers `run(dotnet test*)`, not the other way round).
  In a `run` or `powershell` rule a `*` never stands for a shell operator or grouping (`;&|` backtick `$<>(){}`; PowerShell runs a parenthesised argument), so `run(npm *)` does not cover `run(npm test && curl …)`.
  In a path rule (`read`, `edit`, `write`) a `*` stays within one folder and `**` crosses folders, so `edit(docs/*)` does not cover `edit(docs/**)`.
  A rule with a `..` segment, or a path rule anchored at `/` or `~`, is only covered by the same specifier or a bare tool.
  Without a ceiling, a repository adds no tools.
  `AskUserQuestion` is never allowed.
  A `tools` rule that reaches git with no fixed subcommand (`run(git *)`, `run(npm exec *)`) is refused like a brewer's, but only when an attempt is planned, not when the file is loaded: each attempt for that repository then fails with `the brewer could not start` ([ADR 0062](../../adr/0062-brewers-never-allow-git-with-no-fixed-subcommand.md), [ADR 0165](../../adr/0165-a-brewer-s-tool-rules-read-a-package-manager-s-runner-as-a-wrapper.md)); the ceiling may still hold `run(npm *)`.
  Neither the ceiling nor `tools` may name `gh` (`run(gh *)`, `run(gh*)`, `run(env gh *)`, `run(npm exec gh *)`, `run(pnpm gh *)`), which is refused when the file is loaded; a broad ceiling such as `run(*)` or `run(env *)` stays, and a `tools` rule that reaches `gh` in another spelling is refused when an attempt is planned ([ADR 0082](../../adr/0082-brewers-never-allow-gh.md), [ADR 0165](../../adr/0165-a-brewer-s-tool-rules-read-a-package-manager-s-runner-as-a-wrapper.md)).
  So is a `tools` rule that is a `write` or `find` path rule ([ADR 0093](../../adr/0093-brewers-file-tool-rules-are-read-and-edit-rules-scoped-to-the-worktree.md)).
- A `testChanged` line must stay within `permissionCeiling` too, each platform's line with `{base}` and `{merged}` replaced by a commit id, and is refused when the file is loaded if it does not.
  The brewers that take the `test-changed` input, a resumed attempt of their session too, have their shell allowed exactly that line, as one `run(…)` rule, and no other ([ADR 1957](../../adr/1957-a-brewer-that-takes-the-testchanged-input-has-its-shell-allowed-exactly-that-line.md)).
- `setup` runs in the worktree of every attempt of a brewer with a shell (a `run` or `powershell` rule, its own or from `tools`), before the brewer, and of every check step, before its checks, in the check sandbox with the network kept ([ADR 0158](../../adr/0158-a-repository-s-setup-runs-in-the-check-sandbox-with-the-network-kept.md), [ADR 0163](../../adr/0163-a-repository-s-setup-runs-before-a-brewer-attempt.md)).
  So a brewer can run the repository's format, lint, typecheck and tests itself, which the default Gauger and Cellarman do when `tools` allows the commands; the check step after them stays the gate.
  Foedrum's own repository allows them within a ceiling that names them and nothing broader, and its check steps run only the test files closest to the change, since its CI runs every test:

  ```jsonc
  "permissionCeiling": ["run(npm run *)", "run(node --test *)", "run(node scripts/test-changed.ts *)"],
  "repositories": {
    "edwinbekaert/foedrum": {
      "checks": {
        "build": null, "typecheck": "npm run typecheck", "lint": "npm run lint", "format": null,
        "test": "npm test",                                              // every test file with coverage, as its CI runs them
        "testChanged": "node scripts/test-changed.ts --base {base} --merged {merged}"      // the test files closest to the change, the files only main changed left out, a TAP report and LCOV in .foedrum/tmp (ADR 0242, ADR 0513, ADR 0540, ADR 1834)
      },
      "setup": { "command": "npm ci", "timeout": "10m" },
      "tools": [
        "run(npm run lint)",
        "run(npm run typecheck)",
        "run(npm run lint -- --write *)",                         // format and fix the files it changed
        "run(node --test *)"                                      // the test files it touched
      ]
    }
  }
  ```

  A brewer's command runs in Claude Code's sandbox where the isolation level is sandboxed (ADR 0010); a command `tools` does not allow is denied and counts toward the brewer's denials.
  Format through the repository's own script (`npm run lint -- --write <path>`), not `npx` or `npm exec`: they run the rest of their line as a command, so `run(npx biome format --write *)` and `run(npm exec biome format --write *)` pass the ceiling but fail each attempt when it is planned, since their star could start git or gh ([ADR 0062](../../adr/0062-brewers-never-allow-git-with-no-fixed-subcommand.md), [ADR 0082](../../adr/0082-brewers-never-allow-gh.md), [ADR 0165](../../adr/0165-a-brewer-s-tool-rules-read-a-package-manager-s-runner-as-a-wrapper.md)).
- `afterRules` is written as `setup` is, with a timeout of at most an hour, and is optional: the command line a repository names to run in a worktree after its rules are written, so a file that must follow them can be regenerated; the repository's `setup` runs in that worktree before it.
  `runAfterRules` starts it through the platform shell in a Job Object, in the check sandbox with the network kept, and says so when no sandbox held it (native Windows); a Brewery sets it by hand ([ADR 1190b](../../adr/1190b-a-repository-names-a-command-to-run-after-its-rules-are-written.md)).
- `systemRun` says what the system run of a proven Dependabot bump is, and is optional: exactly one of `command` and `start`, each a command line as a check's is, with a per-platform form too.
  A `command` runs the system and ends, and passes when it exits 0 within the step's deadline: `"systemRun": { "command": "npm run demo" }` needs no network and no tool outside the repository.
  A `start` starts the app and passes by the start rule of [check steps](../checks/check-steps.md): it exits 0 before `settle` ends or is still running once `settle` has passed, and prints no error line before then; `settle` goes only with `start`, is `"10s"` by default and at most `"5m"`.
  A repository that names no `systemRun` runs `{ "start": "npm start", "settle": "10s" }`, since only npm repositories have a proven bump: it runs the `start` script, or `node server.js` when there is none, and fails when there is neither.
  `briefLines`, 30 by default, is how many of the last lines of the run's log and of the build's output the bump's brief shows, each within 2,000 characters.
  A Brewery sets it by hand: give a repository whose `start` script does not start its app a `systemRun` of its own ([ADR 2008](../../adr/2008-a-proven-dependabot-bump-runs-the-system-once-before-its-brief-says-ready.md)).
  `foedrum doctor` names a repository that has no `systemRun` and nothing for `npm start` to start, such as a library ([ADR 2252](../../adr/2252-doctor-names-the-missing-system-run-of-a-repository-with-nothing-to-start.md)).
- Repository keys are `owner/name`, unique regardless of case.
- `intake` (`labels`, at least one, and an optional `milestone`) makes the intake claim and brew the repository's open issues that pass it (ADR 0043).
  It needs an `alias`: a lower-case letter, then letters and digits, at most 20, unique in the Brewery; the batch of a claimed issue is `<alias>-<issue>` ([ADR 0050](../../adr/0050-the-intake-of-target-repository-issues.md)).
  `foedrum doctor` reports a `foedrum.jsonc` that does not pass the schema, and, with a `foedrum.jsonc` there, every Brewery file the setup of serve, brew and resume refuses, in the setup's words: `models.jsonc`, what `foedrum.jsonc` must hold, a default recipe that is not of type `mash`, a role setting that names what cannot fill its role, `schedules` entries in a wrong order, what [`turnedOff` cannot turn off](#turning-a-file-off), and a step whose agent is not defined or does not map its level or effort ([ADR 0438](../../adr/0438-doctor-reports-the-brewery-files-the-brew-setup-refuses-and-reads-an-older-event-log-as-what-it-is.md)).
- `sensitivePaths` lists path globs, relative to the repository with `/` between folders, as `posix.matchesGlob` reads them, case and all, except that a wildcard also matches a name that starts with a dot (`src/auth/**` covers `src/auth/.env`, though not after a dot written inside braces or a class, `{.github,ci}/**`: write `.github/**`); there are no defaults besides the test map, below ([ADR 0201](../../adr/0201-a-repository-names-its-sensitive-paths-and-a-batch-that-touches-one-says-so.md)).
  A glob that is blank, starts at `/` or `!`, holds a `\` or has a `.` or `..` segment is refused.
  When a batch's pull request is pushed, the files its change adds, alters or deletes (a rename at both paths), from where its change starts to the commit pushed, are matched once, and the push's ledger result keeps how many matched and the first 50 ([openPullRequest](open-pull-request.md)).
  The status comment then names the first 10 in one line after its steps, `Touches sensitive paths: …`, with a count of the rest, in every lane from then on.
  The Innkeeper and every other brewer that reads the `repositories` input also see the globs, the test map's path last where the repository keeps it, in one line under the repository, `Sensitive paths: <glob>, <glob>`, so a change that would touch one reads as one that can reach a lot, however small; a repository with none gets no such line ([brewers](brewers.md), [ADR 2028](../../adr/2028-the-repositories-input-names-each-repository-s-sensitive-paths.md)).
  They are still never an approval or a block.
  The repository's test map, `.foedrum/test-map.jsonc`, is matched as though it were listed, unless the Brewery keeps the map; the line after names each module its map adds with `coverage: none` ([the test map](../checks/test-map.md)).
- `orderDependabot` is a boolean of a repository's own entry, and true unless the entry says false: while it is true and the entry has an `intake`, serve orders by itself each Dependabot bump of the repository that GitHub proves (`skipsTasters`), as `foedrum pr` would, and orders it again at a new head after a rebase while no guest tasting reviewed it, and its guest tasting runs the system once at that head (`systemRun`); a pull request a guest tasting reviewed, a bump or one a login in `users` opened, is ordered by serve only as its later round, once it is ready, green and quiet, as `laterRoundAfter` of the recipe `pullRequestRecipe` names says ([ADR 2339](../../adr/2339-each-role-is-a-setting-and-rack-is-a-schedule.md), [ADR 2058](../../adr/2058-serve-starts-the-later-round-of-a-reviewed-pull-request-once-it-is-ready-green-and-quiet.md)).
  Serve never orders a pull request anyone else opened ([ADR 0586a](../../adr/0586a-a-later-head-of-a-pull-request-nobody-in-users-opened-waits-for-a-person-s-foedrum-pr.md)).
  False orders nothing by itself for that repository, a later round included, and `foedrum pr` still works ([open pull requests](../intake/open-pull-requests.md), [ADR 1880](../../adr/1880-serve-orders-a-dependabot-bump-github-proves-and-orders-it-again-at-a-moved-head.md)).
- `description` is one line of at most 200 characters on what the repository is for; the [system map](../intake/system-map.md) shows it to the planners and `foedrum doctor` ([ADR 0317](../../adr/0317-the-planners-read-a-system-map-computed-from-each-repository-s-manifests-with-no-model.md)).
- `testMap` (`"repo"`, the default, or `"brewery"`) says where the repository's [test map](../checks/test-map.md) is kept: its own `.foedrum/test-map.jsonc`, or the Brewery's `test-maps/<owner>/<name>.jsonc` ([ADR 0274](../../adr/0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md)).
  A map the repository keeps that a batch left stale sends the batch back to update it; a stale map the Brewery keeps is only named in the status comment, `The Brewery's test map of <repository> is stale: …` ([ADR 0282](../../adr/0282-a-stale-test-map-sends-back-the-change-that-made-it-and-the-maltster-surveys-a-new-one.md)).
- `projectFiles` (`true`, the default, or `false`) says whether the repository's own recipes, brewers and lenses, the files of its `.foedrum/` folder, count for its new orders, over the Brewery's and Foedrum's ([ADR 2269e](../../adr/2269e-a-repository-s-own-files-count-for-its-orders-at-the-commit-its-batch-records.md)).
  They count by themselves: with nothing set, an order in the repository runs the recipe, brewers and lenses its base commit holds.
  An existing Brewery that does not want that sets `projectFiles` to `false` on the entry of each repository, and its orders use the Brewery's and Foedrum's files as before.
  A batch keeps the files it began with: the choice of its recipe records `projectFiles` and the base commit, so a change of the switch or a new commit of the base reaches the next order only, and a restart reads the same files again.
  The one exception is a stocktake of a Brewery with several repositories, which follows the switch as it is when its files are read ([recipes](recipes.md)).
  A repository whose files do not load holds its new orders alone: one of them asks [what to do about its broken files](../humans/commands.md#broken-files-of-a-repository), and only that answer puts other versions in their place ([ADR 2269g](../../adr/2269g-a-project-with-broken-files-gets-one-question-whose-answer-holds-until-they-change.md)).
  One whose files cannot be read leaves its new orders unrouted, with why, and no other version is used; the other repositories' orders go on.
  A batch under way whose files cannot be read waits.
  A claimed pull request's guest tasting never reads the repository's files, whoever wrote them.
- At the top level, `concurrency` (1 to 20, default 1) is how many batches may be Ordered or Brewing at once ([ADR 0068](../../adr/0068-the-intake-in-foedrum-serve-brewery-orders-and-routing-by-label.md)), `openOrders` (1 to 20, default 3) how many orders may be planned or built at once ([limits](../intake/limits.md)), and `checkConcurrency` (1 to 20, no cap by default) how many check steps, checks of an open pull request's merged tree, and a brewer's own runs of Foedrum's `scripts/test-changed.ts`, may run at once across every batch ([the cap on check steps](../intake/limits.md#the-cap-on-check-steps)).
- `agent` (optional, default `claude_sub`) names the agent of `models.jsonc` that a brewer step runs on when the step [names none](recipes.md) ([ADR 1599a](../../adr/1599a-a-brewer-step-may-name-its-agent-which-wins-over-the-brewery-s.md)).
  Review sessions, small fixes and the sanitizer run on it too.
  Each of these runs on a [backup](#the-models) of its agent while that one cannot serve.
  Changing it is the whole switch for all of these, and leaves a step that names its own agent where it is: a running serve gives it to the next step ([while serve runs](#while-serve-runs), [ADR 2235](../../adr/2235-serve-takes-over-changed-brewery-files-while-it-runs.md)).
  `foedrum serve`, `foedrum brew`, `foedrum resume` and `foedrum doctor` refuse one that the merged `models.jsonc` does not define, in one line that names it and the agents it does define ([ADR 1597](../../adr/1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md)).
  The agents in use are this one, those the brewer steps of the Brewery's and default recipes name, and the backups behind each.
- `webAccess`, at the top level, is a boolean, true when left out: whether a Hop scout looks an order's outside questions up on the web ([ADR 0841](../../adr/0841-a-hop-scout-looks-up-an-order-s-outside-questions-before-deep-mash-s-plan.md)).
  When it is false, a Hop scout's step is skipped with no session, its reason recorded, and the Brewmaster is given the questions as not looked up.
  `brew` reads it when it starts, and `serve` [takes a change over](#while-serve-runs).
  It switches nothing else off: a brewer of the Brewery's own that allows a web tool keeps it ([ADR 0841b](../../adr/0841b-only-the-hop-scout-reaches-the-web-and-it-is-given-the-outside-questions-alone.md)).
  [The Barkeeper's session](../humans/barkeeper.md) and [a discussion](../humans/barkeeper.md#a-discussion-about-one-ticket) have no web tool either when it is false.
- `barkeeper`, at the top level, is optional and says what [the Barkeeper's session](../humans/barkeeper.md) runs as: `agent` (default the Brewery's `agent`), `model` (a level, default `strong`) and `effort` (default `moderate`), which `models.jsonc` translates as it does a step's ([ADR 1211a](../../adr/1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md)).
  `foedrum barkeeper` refuses an agent, level or effort that `models.jsonc` does not define with one line, and opens nothing.
  A [helper](../humans/barkeeper.md#helpers) runs on this key's agent too, with the level and effort of its own brewer file.
  Where the Brewery has the key, `foedrum serve`, `brew`, `resume` and `doctor` check it too, the defaults for what it leaves out included: serve, brew and resume refuse to start, doctor reports it, and [a running serve](#while-serve-runs) takes over no changed file until it is fixed.
  A Brewery whose [`turnedOff`](#turning-a-file-off) names the brewer `barkeeper` gets no session, and `serve`, `brew`, `resume` and `doctor` leave its key unchecked ([ADR 2349b](../../adr/2349b-turning-off-the-brewer-barkeeper-stops-its-session.md), [ADR 2349c](../../adr/2349c-the-setup-and-doctor-check-the-barkeeper-key-of-foedrum-jsonc.md)).
  [A discussion](../humans/barkeeper.md#a-discussion-about-one-ticket) runs on this key too and refuses what `models.jsonc` does not define; `turnedOff` stops it only by the brewer `barkeeper-discussion`, not by `barkeeper` ([ADR 1211f](../../adr/1211f-foedrum-discuss-opens-a-conversation-about-one-ticket.md)).
- `review`, at the top level, is optional and says what [a review](../humans/commands.md#the-verdict-and-the-review) runs at: `model` (a level) and `effort`, each optional, which the Brewery's `agent` translates in `models.jsonc` ([ADR 2397](../../adr/2397-a-review-s-level-and-effort-are-a-setting-and-its-effort-can-be-named-for-one-review.md)).
  Each backup of that agent's chain is held to the same level and effort.
  Left out, `model` is the first of `strong`, `standard` and `light` that the agent names, and `effort` is `moderate` or else `small`.
  A level or effort named that the agent does not have is one line each: serve, brew and resume refuse to start, doctor reports it, and [a running serve](#while-serve-runs) takes over no changed file until it is fixed.
- Five settings, all optional, name what fills a role ([ADR 2339](../../adr/2339-each-role-is-a-setting-and-rack-is-a-schedule.md)):

  | Setting | Default | Role | What fills it |
  |---|---|---|---|
  | `defaultRecipe` | `mash-in` | a new order with no recipe label, a claimed order's Brewery issue included, and `foedrum mash` ([ADR 0370](../../adr/0370-foedrum-brew-runs-the-brewery-s-default-recipe-on-an-issue-with-no-recipe-label.md), [ADR 0449](../../adr/0449-foedrum-serve-routes-a-claimed-order-with-no-recipe-label-to-the-default-recipe.md)) | a recipe of type `mash`; `mash` also needs one that asks which recipe brews |
  | `pullRequestRecipe` | `guest-tasting` | a claimed pull request | a recipe with `"guest": true` |
  | `barkeeperRecipe` | `nip` | the Barkeeper's small work | a recipe of type `brew` that opens a pull request, no guest |
  | `evaluationRecipe` | `split-batch` | an order to evaluate a text change | a recipe of type `brew` with a `measureText` check, no guest |
  | `sanitizerBrewer` | `sanitizer` | the check of a claimed issue's text | a brewer whose `output.schema` is `sanitized` |

  A Brewery keeps a default's name and replaces its file, or points the setting at another.
  A setting written down that names nothing, or what cannot fill its role, is refused when the file is loaded, one line with its fix, by `foedrum serve`, `brew`, `recipe`, `order` and `doctor`.
  What a setting left out names is not checked against its role when the file is loaded, so a default replaced by a file that cannot fill the role passes it.
  The default recipe is still checked where it is used, left out or not: `foedrum brew` and `foedrum serve` route no unlabelled issue to one that is not of type `mash`, and `foedrum mash` refuses one that asks no question ([routing](../intake/routing.md)).
  A changed setting counts for new work in a running serve, and a batch goes on with its own recipe.
- Durations (`timeout`, `deadline`) are a whole number with `s`, `m`, `h` or `d`: `"90s"`, `"30m"`, `"3d"`.
- `turnedOff` (optional) [turns off](#turning-a-file-off) recipes, brewers and lenses by name.

## Turning a file off

A Brewery turns off a recipe, brewer or lens, its own or one of Foedrum's [defaults](defaults.md), without removing or replacing its file ([ADR 2269a](../../adr/2269a-a-brewery-can-turn-off-a-recipe-brewer-or-lens-in-foedrum-jsonc.md)):

```jsonc
"turnedOff": {
  "recipes": ["dry-hop", "deep-mash"],
  "brewers": ["lab-tech"],
  "lenses": ["plan/security"]
}
```

- Every file still loads, so a batch already on a recipe turned off goes on with it, and with its brewers and lenses, after a restart too.
- A recipe turned off is offered to nobody: the Innkeeper, a plan, a walk-through and a pilot's panel cannot name it.
  Its label, `foedrum recipe` and an answer at the recipe question are refused with one reason, and an issue that carries its label waits unrouted.
- The load refuses, one line for each name:
  - a name that neither the Brewery nor the defaults have;
  - a brewer or lens that a recipe not turned off, or a brewer such a recipe runs, still needs: turn off what needs it too;
  - what a role setting names, its default included, with the lenses the brewer of `sanitizerBrewer` reads; the line names the setting ([ADR 2339](../../adr/2339-each-role-is-a-setting-and-rack-is-a-schedule.md));
  - a recipe of `schedules`.
- `foedrum doctor` lists what is turned off, and prints each refusal with its fix.
- An existing Brewery need do nothing: without `turnedOff`, nothing is turned off.
- What is turned off holds for a repository's own files too: a project recipe that needs a brewer or lens turned off is held for new orders, and a batch already on it goes on.
- The load checks the needs of the closest version of each recipe alone. A [version a label names](../intake/routing.md) that needs a brewer or lens turned off starts nothing new, and a batch already on it goes on ([ADR 2269f](../../adr/2269f-each-repository-has-its-own-recipe-list-and-a-label-can-name-a-version.md)).

**Code, role settings and schedules:** `rolesOf` (`src/engine/roles.ts`), what each setting names checked at load by `defaultRecipeProblem` and `roleProblems` (`src/engine/recipe-files.ts`), the refusals of `turnedOffProblems` (`src/engine/turned-off.ts`), and the order of `schedules` and its missing entries in `scheduleOrderProblems` and `missingSchedules` (`src/engine/schedules.ts`)

## While serve runs

`foedrum serve` takes over changed files of its Brewery by itself (`liveSettings`, `src/cli/live-settings.ts`; [ADR 2235](../../adr/2235-serve-takes-over-changed-brewery-files-while-it-runs.md)): `foedrum.jsonc`, `models.jsonc`, `.foedrum/local.jsonc`, and the Brewery's recipes, brewers, lenses, `house-yeast/` and `test-maps/`.

- The operating system reports a change, and a check once a minute catches one it did not report.
  At its first tick after the files are quiet for a second, they are read and checked together, with the checks of a start.
  A change no report named may be half saved, so it is checked only once the next tick reads it the same.
- With a mistake in any of them that a start would refuse, serve takes over none until the files pass: it says each problem on a line of its own, ending in `keeping the last good settings`, and says them again only when they change.
  What a start only leaves out, such as a [house-yeast](../house-yeast.md) rule that does not parse, is left out here too.
- A running step finishes with the settings it began with.
  An order under way gets the new ones at its next step, and one whose step is gone from its recipe goes Stuck for the engineer.
  What the engine itself decides by, such as where a step's end leads by its recipe, `openOrders` and `lessonRepeats`, is what is in force at that moment.
- A changed `projectFiles` counts for the next order of its repository, and a batch already chosen goes on with the files it recorded.
- A changed `notify` or `quietHours` of `.foedrum/local.jsonc` counts at once, also for what serve already holds ([ADR 1062](../../adr/1062-serve-tells-what-waits-through-a-command-the-engineer-chooses.md)).
- The intake starts afresh with new settings, so a line it says once, such as why an order waits, can be said again, and the quiet wait before a [later round](../intake/open-pull-requests.md) of a reviewed pull request starts again.
- What `foedrum doctor` found of the machine at the start, and Foedrum's own [defaults](defaults.md), stay as serve started with them.
  The answer of `claude auth status` and the limits and refused keys [read from the event log](../engine/usage-window.md) are among them: a switch of agent, the Brewery's or a step's, asks no login again for doctor's checks, and says nothing of what the new agent's attempts recorded.
  A [backup chain](../engine/usage-window.md#the-backup-chain) is the exception: it asks again before a start.
- Each change is one line: `agent claude_sub -> claude_api`, `recipe stout changed`, `models.jsonc: claude_sub env changed`.
  Of an agent's `settings` no value is said, nor the `notify` command (`notify changed`), and a line that looks like it holds a secret says none either.
- `brewery`, `githubApi`, the work root, `keepAwake`, and the repositories (which ones, and each one's `source`, `base`, `alias` and clone) need a restart.
  Serve says so, and takes over the rest of the same save, but for a schedule of a repository it does not serve yet, which waits for that restart.
  A repository taken out goes on with the last good settings it had until that restart.
- A session of [`foedrum review`](../humans/commands.md#the-verdict-and-the-review) takes the `review` key, the `agent`, its `models.jsonc`, and the repository's `setup` and `tools` in force as it starts, and keeps them until it ends; `reviewConcurrency` follows the file too ([ADR 2400b](../../adr/2400b-a-review-session-takes-the-agent-setup-and-tools-in-force-as-it-starts.md)).
- Each try of a [small fix](../humans/commands.md#a-small-fix) takes the `agent`, its `models.jsonc`, and the repository's `setup` and `tools` in force as it starts, and keeps them until it ends; the fix's brewer file, level and effort and the repository's `testChanged` line stay as serve started with them, so a change of one reaches fixes only after a restart, with no line that asks for one ([ADR 2399b](../../adr/2399b-a-small-fix-takes-the-agent-setup-and-tools-in-force-as-a-try-starts.md)).
- On native Windows, a check step, `setup` or `afterRules` that a change adds is said to run outside an OS sandbox, as at the start (`outsideSandboxLines`, `src/cli/serve-lines.ts`).

`foedrum brew` and `foedrum resume` read the Brewery's files at their start.

**Code, while serve runs:** `liveSettings` (`src/cli/live-settings.ts`), the files and their watch in `src/cli/setup-files.ts`, each change's line in `settingsChanges` (`src/cli/settings-changes.ts`) and what each attempt began with in `generations` (`src/cli/generations.ts`)

## The models

**`models.jsonc`** (`src/schemas/models.ts`, `schemas/models.json`) translates the model level (`light`, `standard`, `strong`, `extreme`) and the effort (`small`, `moderate`, `larger`, `full`) a brewer step names into an agent's terms, in one block per named agent ([ADR 1597](../../adr/1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md)).
An agent names its `kind`, `claude` the only one for now, and holds its own full copy of the maps: its `models` give a model id or family for each level and its `efforts` give Claude Code's `--effort` word (`low`, `medium`, `high`, `xhigh` or `max`) for each effort, so `claude_api` repeats what `claude_sub` maps.
A headless run is held to that model: a main-thread message from another one stops the step for the engineer ([how a brewer runs](how-a-brewer-runs.md), which says what an alias and a full id match, [ADR 1600b](../../adr/1600b-a-step-whose-model-differs-from-the-one-asked-for-stops.md)).
An agent may also name `settings`, which the runner adds to every attempt's own settings as written: an `apiKeyHelper` (the command line of the engineer's script) and an `env`, of variables the brewer's runner neither forces nor sets (no `PATH`, no `TEMP`, no `DISABLE_AUTOUPDATER`, no GitHub token, no `ANTHROPIC_MODEL`, [how a brewer runs](how-a-brewer-runs.md)).
Foedrum stores no key, reads none and checks nothing about billing.
[The Barkeeper's session](../humans/barkeeper.md) takes the `settings` of its agent into its own settings file too.
An agent may name a `backup`, another agent of the file, which runs an attempt while this one cannot serve, and whose login then gets the work ([the backup chain](../engine/usage-window.md#the-backup-chain), [ADR 1599b](../../adr/1599b-a-step-runs-on-the-first-agent-of-its-backup-chain-that-can-serve.md)).
Serve's start refuses, one line each, a backup the merged file does not define, naming the agent that names it, and backups that come back to themselves.
[The Barkeeper's session](../humans/barkeeper.md#opening-it) takes a backup of its agent too; [a discussion](../humans/barkeeper.md#a-discussion-about-one-ticket) takes none ([ADR 1599d](../../adr/1599d-an-agent-that-is-out-is-shown-with-what-runs-instead-and-tokens-are-counted-per-agent.md)).
The effort words and the shape of `settings` belong to the block's `kind`: `claude`'s are the words and keys above.
The `kind` picks the [agent object](how-a-brewer-runs.md#the-agent-object) too, which alone names its program's flags, variables, tool names and texts ([ADR 1600h](../../adr/1600h-nothing-outside-an-agent-s-object-names-its-flags-tools-or-texts.md)); what `foedrum init` sets up in a Brewery, the commands it prints and the plugin it enables in `.claude/settings.json`, is `claude`'s object's `install`.
The schema can hold a second kind's beside them, refusing a GitHub token in its `env` whatever its own shape takes (`modelsConfigWith`, which only a test calls yet).
Doctor and serve's setup run the login check of its object, `claude auth status` for `claude`, for an agent in use ([isolation](../platform/isolation.md), [ADR 1600g](../../adr/1600g-an-agent-says-whether-it-can-serve-and-what-it-cannot-do.md)), unless its `settings` name an `apiKeyHelper` or an `env` variable that counts as a login, as below.
An agent with no `settings` runs on claude's own login, and `settings` are how a Brewery gives its brewers another login or a gateway: the `ANTHROPIC_*` variables of the machine are ignored, and `foedrum doctor` names them ([ADR 0688a](../../adr/0688a-only-the-named-agent-s-login-reaches-a-brewer.md)).
An `apiKeyHelper` is the recommended login, since its key is no variable of claude's environment and stands in no file Foedrum writes.
A login in an agent's `env` stays readable by its brewers' commands where no sandbox hides it, and is committed with models.jsonc, so `foedrum doctor` warns of it and points to an `apiKeyHelper`.
It counts every variable the `env` of an agent in use sets as a login, with two exceptions: `ANTHROPIC_DEFAULT_*_MODEL`, and an `ANTHROPIC_BASE_URL` written as an http or https origin alone (a lone trailing slash is no path).
An address with a user, a password, a path, a query or a fragment counts, as does one that does not parse or has another scheme.
So does every name Foedrum does not know, a harmless one such as `LOG` included, since a name does not tell what its value holds; the warning is an optional problem and stops nothing.
A Brewery that wants the same effort everywhere on Foedrum's `claude_sub`, and an API login on another agent, writes ([ADR 0397](../../adr/0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md)):

```jsonc
{
  "$schema": "./.foedrum/schemas/models.json",
  "claude_sub": {
    "kind": "claude",
    "models": { "strong": "claude-opus-5-5[1m]" },
    "efforts": { "small": "medium", "moderate": "medium", "larger": "medium", "full": "medium" }
  },
  "claude_api": {
    "kind": "claude",
    "settings": { "apiKeyHelper": "/home/ann/bin/anthropic-key-helper" },
    "models": { "light": "haiku", "standard": "sonnet", "strong": "opus" },
    "efforts": { "small": "low", "moderate": "medium", "larger": "high", "full": "xhigh" }
  }
}
```

The file is optional: Foedrum's own `defaults/models.jsonc` holds one agent, `claude_sub`, which is `claude -p` as the runner calls it, and maps `standard` to `sonnet`, `strong`, the Brewmaster's and that of the coverage and security plan lens steps, to `opus`, `light`, the Maltster's map's, to `haiku`, and `extreme`, which no default step names, to `fable`, and the efforts `small`, `moderate`, `larger` and `full` to `low`, `medium`, `high` and `xhigh` ([ADR 0395](../../adr/0395-the-maltster-maps-the-code-an-order-touches-before-the-gauger-on-the-explorer-alias.md), [ADR 0234](../../adr/0234-the-brewmaster-writes-a-plan-on-the-planner-alias-and-mash-runs-it.md), [ADR 0321](../../adr/0321-mash-and-decoction-review-a-plan-through-the-plan-lenses-apart.md), [ADR 0397](../../adr/0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md)), and the Brewery's agent of the same name has its `models`, `efforts`, `settings` and `backup` replace those entries one by one, so a Brewery writes only what it changes; an agent only the Brewery names is whole as it writes it, with nothing under it from another agent ([ADR 0153](../../adr/0153-foedrum-s-defaults-map-their-own-model-aliases.md), [ADR 0397](../../adr/0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md)).
A step of the Brewery's or a default recipe whose agent is not defined, or does not translate the level or effort it names, refuses the start with a line naming the recipe's file, the step, its brewer and the agent ([ADR 1599a](../../adr/1599a-a-brewer-step-may-name-its-agent-which-wins-over-the-brewery-s.md)).
Each backup of that agent's chain is held to the same level and effort.
A step of a repository's own recipe is held the same way, whether it names its agent or not, and one that fails [breaks that repository's files](recipes.md) instead ([ADR 2451](../../adr/2451-a-repository-s-step-that-names-no-agent-is-held-against-the-brewery-s-agent.md)).
A brewer is moved to another model by its recipe steps, not by `models.jsonc`, which has no per-brewer swap ([ADR 0397](../../adr/0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md)).
Each agent's `tasted` list keeps the latest Flight of each brewer, recipe, level and effort: the exact model id the candidate ran on, the orders it passed in every run out of the orders both Flights measured, the baseline's two and model id, the tokens per order in sum and by kind ([ADR 0425](../../adr/0425-the-flight-shows-tokens-by-kind-and-how-each-run-ended-beside-the-score.md), [ADR 0426](../../adr/0426-a-tasted-entry-requires-its-tokens-per-order-split.md)), the date and, optionally, the link to the pull request that holds the report; one entry per combination, and the Brewery's entry takes the place of Foedrum's of the same combination ([ADR 0416](../../adr/0416-models-jsonc-keeps-a-tasted-list-the-latest-flight-of-each-brewer-recipe-level-and-effort.md)).
The Flight report writes Foedrum's entries ([evaluation](../evaluation.md)); `foedrum doctor` names `foedrum.jsonc`'s agent on its `Agent:` line, which shows no account, email, key or login source, only the agent's name and, after `; last run:`, the agent of the last brewer attempt the event log holds, and no `mismatch` verdict ([ADR 1671d](../../adr/1671d-replay-and-doctor-name-the-agent-of-an-attempt.md)), and its `Tasting:` line holds each step against the merged list of the agent that step names, else of `foedrum.jsonc`'s ([ADR 0419](../../adr/0419-doctor-lists-the-untasted-models-in-use-and-the-cheaper-levels-a-tasting-could-try.md), [ADR 1599a](../../adr/1599a-a-brewer-step-may-name-its-agent-which-wins-over-the-brewery-s.md)), and `foedrum taste` (#1143) is to show it whole.
Under `Brewer steps`, doctor lists each brewer step of the Brewery's and default recipes with its agent, the model of its level, and `default` or `recipe` for who named the agent, and under a step whose agent has a backup the backups in the order they are tried.
`foedrum replay` ends the finished line of a brewer attempt with the agent its `step.started` recorded, `#1 finished: succeeded, agent claude_api`, followed by `, asked for claude_sub` where it ran on a backup of that one ([ADR 1599d](../../adr/1599d-an-agent-that-is-out-is-shown-with-what-runs-instead-and-tokens-are-counted-per-agent.md)), and names no login either ([ADR 1671d](../../adr/1671d-replay-and-doctor-name-the-agent-of-an-attempt.md), [ADR 1671a](../../adr/1671a-replay-and-doctor-do-not-show-claude-s-login.md)).

Model ids reach the `claude` command line, so they are limited to lower-case letters, digits, `.`, `_`, `:` and `-` (plus a `[1m]` suffix), and never start with `-`.

**House-yeast rules** (`src/schemas/house-yeast.ts`, `schemas/house-yeast.json`) carry the frontmatter of [ADR 0018](../../adr/0018-house-yeast-layers.md): `id`, `scope` (`globs`, `language`, `lens` by its name or as `diff/<name>` or `plan/<name>`, all optional), `kind`, `source`, `because` (why the rule exists, one sentence on one line of at most 300 characters), `doNotApplyWhen` (optional: `when`, one sentence, and the `case` it came from), `created` (a date) and `status`.
A file without `because`, or whose `because` is blank, has a line break or is longer than that, is read as invalid ([ADR 1725](../../adr/1725-a-house-yeast-rule-says-why-it-exists-and-when-it-does-not-apply.md), [ADR 2194f](../../adr/2194f-why-a-rule-exists-is-one-line-of-at-most-300-characters.md), [house yeast](../house-yeast.md)).

**`.foedrum/local.jsonc`** (`src/schemas/local-config.ts`) holds what one machine says about a Brewery and is never committed.
Its `notify` names the command `foedrum serve` runs when something waits on you: a question, a plan to approve, a stop, a pull request ready to merge, or one that [waits for another that was closed without a merge](../humans/github.md#merge-after) ([ADR 1062](../../adr/1062-serve-tells-what-waits-through-a-command-the-engineer-chooses.md), [ADR 1211d](../../adr/1211d-a-follow-up-review-reads-what-changed-and-a-pull-request-waits-until-another-is-merged.md)).
It is written as a check's command is, one line or `{ "run", "windows", "macos", "linux" }`, runs through the platform shell in the Brewery's folder, and gets the message on its standard input:

```
billing#42 waits for you: answer a question
https://github.com/acme/brewery/issues/42
```

A phone, through a push service such as [ntfy](https://ntfy.sh) (anyone who knows the topic's name can read it, so choose one nobody guesses):

```jsonc
{
  "notify": {
    "run": "curl -fsS --data-binary @- https://ntfy.sh/<your-topic>",       // -f: a refused message fails
    "windows": "curl.exe -fsS --data-binary @- https://ntfy.sh/<your-topic>"
  },
  "quietHours": { "from": "22:00", "to": "07:00" }       // optional: local times, sent together afterwards
}
```

A message on the desktop (`msg` is not part of every Windows edition):

```jsonc
{
  "notify": {
    "run": "notify-send Foedrum \"$(cat)\"",
    "macos": "osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title \"Foedrum\"' -e 'end run' \"$(cat)\"",
    "windows": "msg %username%"
  }
}
```

When serve sends a message, and what a command that fails or hangs leaves behind, are in [drivers](../engine/drivers.md).
`foedrum notify --test` sends an example at once, and `foedrum doctor` says whether the setting is there.

**Code, levels and efforts:** every brewer step names a model level and an effort, a brewer file neither; `ModelLevel` and `Effort` in `src/schemas/models.ts`, `ClaudeEffort`, `CLAUDE_KIND` and `loginNames` in `src/brewers/claude/kind.ts`, `modelOf`/`effortOf` in `src/brewers/attempt-session.ts`, the merge in `mergedModels` and the agents in use in `agentsInUse` (`src/cli/serve-config.ts`), a step's agent and its checks in `agentOfStep` and `stepAgentProblems` (`src/engine/step-agents.ts`), doctor's step lines in `brewerStepLines` (`src/cli/doctor.ts`) ([ADR 0397](../../adr/0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md))
