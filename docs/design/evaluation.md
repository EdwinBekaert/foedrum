# Evaluation: the tasting room and the Flight

Foedrum's tests show that its code does what it should ([Testing](testing/README.md)).
Evaluation measures how well its brewers, recipes, lenses and models do on work like a person's.
No test can pin that down, since a model's answer differs from run to run.

## The tasting room

The **tasting room** is `tasting-room/` at the repository's root: Foedrum's benchmark ([ADR 0404](../adr/0404-the-flight-s-tasting-room-is-a-folder-of-orders-each-proved-by-its-hidden-tests.md), [ADR 0410](../adr/0410-the-tasting-room-holds-all-benchmark-material-a-folder-per-kind.md)).
It is kept apart from `test/fixtures/`, which holds inputs for tests of Foedrum's own code.
It has a folder per kind of material, and [its README](../../tasting-room/README.md) says what each is for:
- `orders/`: the Flight's orders. Each is a tiny made-up repository with one trap a weaker setup can miss, the order's text, **hidden acceptance tests** a brewer never sees and a reference solution;
- `seeded/`: a seeded change with one planted defect per default diff lens and its key, and in `seeded/plan/` a seeded plan with one planted mistake per default plan lens;
- `real/`: the three orders of #879 as they stood when they brewed, and the pinned Taster the real setups start from;
- `escaped/`: one folder per defect that shipped past the brewers and the Tasters and was fixed by hand, with the order, the commits and a key, and the history of the score;
- `lenses/`: planted-defect samples, each a change whose expected findings its README lists.

Which set says which of two Taster levels is better ([Claude 5.6](claude-5-6.md) has the measurement):
- `seeded/` shows that a level is worse, when it misses a planted defect, and says nothing between levels that find them all;
- `escaped/` tells good levels apart.

How the parts fit:

```mermaid
flowchart LR
  S["seeded/"] --> TC["scripts/tasting-compare.ts"]
  R["real/"] --> TC
  E["escaped/"] --> TC
  TC -->|"--escaped"| H["escaped/history.jsonl: a line per run"]
  TC -->|"seeded, --plan"| T["table.md and a printed table"]
  TC -->|"--real"| LI["lists/ and codes.md, blinded"]
  LI --> SC["the brew-tasting skill and tasting-score.ts: scored.md"]
  O["orders/"] --> FL["scripts/flight.ts"]
  FL -->|"results.jsonl"| FR["scripts/flight-report.ts: report.md"]
  O -->|"fail on base, pass with solution"| FP["the fairness proof, by hand"]
  L["lenses/"] --> BR["the brew-review skill, compared by hand"]
```

## What runs today

Every comparison is a script or a skill run by hand from a checkout, but the measuring of a change to text a model reads, which the recipe `split-batch` runs as a step (below).
A real run needs `claude`'s login and spends tokens, which no test may ([ADR 0057](../adr/0057-real-claude-tests-are-opt-in-and-claude-proofs-leave-the-suite.md)).
Each brews with `foedrum brew`'s own run in a scratch Brewery on the fake code host.
On a terminal each run it brews shows brew's live line, and the comparison's own lines print above it ([ADR 0424](../adr/0424-the-tasting-compare-harness-shows-the-live-line-of-the-runs-it-brews.md)).
It keeps its runs and records under `.foedrum/tmp/tasting-compare/`, a Flight's under `.foedrum/tmp/flight/`, and goes on where it stopped when run again.
`--dry-run` plays every model step scripted, so it shows what a run will do before any token is spent.
A dry run keeps its records in a `dry-run/` folder of their own, inside the folder a real run uses.
`--runs <n>` sets the runs per setup (3 when left out).

- **The seeded comparison:** do the default diff lenses find the planted defects better apart or together?

  ```
  node scripts/tasting-compare.ts
  node scripts/tasting-compare.ts --dry-run
  ```

  It tastes `seeded/`'s change in three setups: the seven default diff lenses apart, the seven together, and the three of Pint, then named `nip`, as measured together ([ADR 0224](../adr/0224-the-default-recipes-taste-apart-or-together-as-a-seeded-comparison-measured.md)).
  It prints a table of the planted defects each setup found, the other findings, tokens and time, and under it a line per planted defect: in how many of a setup's scored runs the defect was found by its own lens, found by other lenses only, or not found.
  It writes `results.jsonl` and `table.md` under `.foedrum/tmp/tasting-compare/`.
  The line per defect is one of the two measures of [lens cost](lens-cost.md), and nothing new runs for it.

  On another model and effort:

  ```
  node scripts/tasting-compare.ts --model strong --effort larger
  ```

  `--model <level or id> --effort <effort>` runs every Taster step on that model and effort ([ADR 0405](../adr/0405-the-seeded-comparison-tastes-on-a-given-model-and-effort.md)).
  Its records are kept apart, under `seeded/<model>-<effort>`.
- **The seeded plan:** do the default plan lenses find the planted mistakes better apart or together?

  ```
  node scripts/tasting-compare.ts --plan
  node scripts/tasting-compare.ts --plan --dry-run
  ```

  It tastes `seeded/plan/` with the five default plan lenses apart and together, and mash's two together; the plan itself is scripted ([ADR 0323](../adr/0323-a-seeded-plan-measures-the-plan-lenses-apart-and-together-after-the-merge.md)).
  It writes its records and table under `.foedrum/tmp/tasting-compare/plan/`.
- **Real heads:** what do fixed Taster setups find on the heads of three real orders?

  ```
  node scripts/tasting-compare.ts --real
  node scripts/tasting-compare.ts --real --setups opus,high --orders 867 --comparison my-check
  node scripts/tasting-compare.ts --real --dry-run
  ```

  It tastes the brewed heads of `real/`'s three orders in fixed Taster setups, #867 also with its maintainer's comment ([ADR 0332](../adr/0332-tasting-compare-real-re-tastes-brewed-heads-and-writes-blinded-lists.md), [ADR 0333](../adr/0333-a-brewer-s-order-holds-the-maintainers-comments.md)).
  `--setups` and `--orders` choose among them, and `--comparison <name>` keeps a comparison's runs apart.
  It writes one blinded list per order in `lists/`, with the setups named only in `codes.md`, under `.foedrum/tmp/tasting-compare/real/`, or `real/comparisons/<name>/` with `--comparison`.
  It scores nothing: the key is in #879, out of the repository, since a Taster reads the repository.
  Every setup but `today`, `nip`, `deep` and `apart7` starts from `real/taster-reads.md`, so each tastes as it did when it was measured ([ADR 0352](../adr/0352-nip-s-correctness-acceptance-and-security-tasters-run-at-high-effort-without-the-rules-read.md)).
- **A real brewer:** how well does a real Cellarman on a given model and effort build the three heads again?

  ```
  node scripts/tasting-compare.ts --real --brewer cellarman --model claude-sonnet-5-5 --effort larger
  node scripts/tasting-compare.ts --real --brewer cellarman --model claude-sonnet-5-5 --effort larger --dry-run
  ```

  It builds the three heads again with a real Cellarman from their own failing tests ([ADR 0394](../adr/0394-tasting-compare-real-runs-a-real-cellarman-on-a-model-and-effort-it-is-given.md)).
  It records whether the checks passed, attempts, tokens and time, for a person to score blind.
  It writes one blinded list per order under `.foedrum/tmp/tasting-compare/real/brewers/`, or `real/comparisons/<name>/brewers/` with `--comparison`, with the setups named only in `codes.md`.
  A dry run's Cellarman is scripted, so its count of passed checks measures nothing: a dry run shows the setup only.

  From the real Brewmaster's plan, and with the Maltster's map:

  ```
  node scripts/tasting-compare.ts --real --sub-orders
  node scripts/tasting-compare.ts --real --brewer cellarman --model claude-sonnet-5-5 --effort larger --order-text plan
  node scripts/tasting-compare.ts --real --brewer cellarman --model claude-sonnet-5-5 --effort larger --map
  ```

  `--real --sub-orders` keeps the real Brewmaster's plan of each order, in `.foedrum/tmp/tasting-compare/real/sub-orders/<order>.md`.
  `--order-text plan` then starts the Cellarman from it ([ADR 0396](../adr/0396-tasting-compare-real-starts-a-cellarman-run-from-the-brewmaster-s-kept-sub-order.md)).
  `--map` runs a real Maltster's map step first ([ADR 0398](../adr/0398-tasting-compare-real-measures-cellarman-with-and-without-the-maltster-s-map.md)).
  Every brewer run counts each step's `Grep`, `Glob` and `Read` calls.
  Each takes `--dry-run` too.
- **A Taster built from settings:** what does a Taster setup made from four settings find on the three heads?

  ```
  node scripts/tasting-compare.ts --real --brewer taster --model strong --effort larger --lenses apart --rules reads
  node scripts/tasting-compare.ts --real --brewer taster --model strong --effort larger --lenses apart --rules reads --dry-run
  ```

  `--model <level or id> --effort <effort> --lenses apart|together --rules reads|bare` make the setup ([ADR 0402](../adr/0402-tasting-compare-real-tastes-with-a-taster-setup-built-from-settings.md)).
  Its records and lists go beside the fixed setups', under `.foedrum/tmp/tasting-compare/real/`.
- **Escaped defects:** do the Tasters, as they ship or on a given model and effort, find the defects that shipped past them?

  ```
  node scripts/tasting-compare.ts --escaped
  node scripts/tasting-compare.ts --escaped --model claude-sonnet-5-6 --effort moderate
  node scripts/tasting-compare.ts --escaped --dry-run
  ```

  It tastes the head of each case in `escaped/`, as it was brewed before its fix, with `pint`'s Tasters as they ship, from the commit its change started from ([ADR 0672](../adr/0672-tasting-compare-escaped-tastes-the-defects-that-escaped-review-and-keeps-the-score-in-a-history.md)).
  A finding is on a defect when its file is the defect's, its line is in one of the defect's ranges and its severity is the defect's or higher, whatever lens it names: the Tasters are scored by what they found of all the defects, not lens by lens.
  `--model <level or id> --effort <effort>` runs every Taster step on that model and effort instead ([ADR 2284](../adr/2284-the-escaped-set-is-tasted-on-any-model-and-effort-and-tells-good-levels-apart.md)).
  A Taster on another model than the one asked stops the run; without `--model` the one asked is the family `pint` ships.
  By hand, the cases of one change (the same `start` and `head`) are tasted once per run, scored against the defects of all of them; a changed text's run, below, tastes each case by itself ([ADR 2284b](../adr/2284b-cases-of-the-escaped-set-that-share-a-change-are-tasted-once-per-run.md)).
  A run adds one line per run of the set to `tasting-room/escaped/history.jsonl`: the date, the last commit that changed a lens or the Taster's prompt, the model, the effort or `shipped`, the Claude Code version, the setup, the defects found of all with their ids, the findings on no known defect, tokens and wall time.
  It then prints a table that compares the settings of the history ([ADR 2284c](../adr/2284c-a-history-line-of-the-escaped-set-names-its-setting-and-what-it-found-and-a-table-compares-the-settings.md)).
  A dry run adds its lines to a file under `.foedrum/tmp/tasting-compare/` instead, so the history holds only runs that spent tokens.
  Its records are kept per commit of the lenses and the Taster's prompt, under `.foedrum/tmp/tasting-compare/escaped/<commit>/`, or `escaped/<model>-<effort>/<commit>/` with `--model` and `--effort`, so a changed lens is tasted again; it refuses to run while a lens or the prompt has a change not committed.
  A case is added as `escaped/README.md` says.
  A person or a session that changes a lens or the Taster's prompt runs it, and its pull request shows the score before and after, with the reason when it drops; no CI job or package script starts it, and the one recipe step that measures on these cases is `split-batch`'s, below, which writes no line of the history ([ADR 0057](../adr/0057-real-claude-tests-are-opt-in-and-claude-proofs-leave-the-suite.md), [ADR 1770](../adr/1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md)).
- **A change to text a model reads:** does the new text of a lens do better than the old on the cases it steers?

  An order whose whole change is such text (a lens, a brewer file, recipe guidance, a house-yeast rule, a model level) is brewed with the recipe `split-batch`, whose `measure` check step runs the comparison on the escaped cases that have a defect of a lens the change edits: 3 runs of the old text and of the new, the findings scored without the version they come from.
  With a changed lens it also measures each planted sample under `lenses/` that the change edits or a changed text names by its path, whatever lens the sample's key names; the change may add or edit such samples ([ADR 2046](../adr/2046-the-escaped-measure-tastes-through-the-changed-lens-and-also-measures-planted-samples.md)).
  A sample is measurable when it has, beside its `NNNN-*.patch` files, an `order.md` and a `key.json` in the form of `escaped/README.md`; the first patch is the base and the rest are the change, and one without them is only run by hand.
  Cases and samples are read from the batch's worktree (`--room`), so a sample the batch adds is measured in that batch.
  The run of a changed text tastes through `pint`'s Tasters and one of its own for every other diff lens the keys of its cases name, as long as Foedrum ships that lens or the text's folder holds its file.
  Whether a lens was read is asked per case: a case's defects of a lens that no run of the new text of that case tasted through, changed or only named by a key, are left out of both versions' scores, and the report names the lens as not measured, with those cases when it read another ([ADR 2144](../adr/2144-the-escaped-measure-asks-per-case-whether-a-lens-was-read.md)).
  When no changed lens ran, or no defect is left, nothing is measured and the batch does not go back to the brewer.
  A Taster attempt that ended with no review (it crashed, was cancelled or asked a question) read no lens.
  A name that is both an escaped case and a sample with a key is refused, in a run by hand too ([ADR 2091c](../adr/2091c-the-escaped-measure-blames-a-lens-only-when-a-taster-read-it.md)).
  A case with a defect that no run of the new text found goes back to the brewer once, and only those cases are measured again, with any the first measuring did not measure.
  The pull request shows each version's defects found per run, the lowest and the highest, the tokens, the lines of a key's `noFinding` a version put a finding on, and plainly when the new text is not better.
  Text with no case (a brewer file, a skill, a rule) is not measured, which the report says; the recipe's `audit` step, the Tallyman's, and the diff tasting still read it ([ADR 1921](../adr/1921-the-tallyman-audits-from-a-checklist-in-its-own-prompt-with-no-skill.md)).
  The comparison is `node scripts/tasting-compare.ts --escaped --cases <names> --runs 3 --texts <folder> --folder <name> --room <the worktree's tasting-room>`, started in the checkout Foedrum's own code runs from, once with the lens files of the batch's worktree (new) and once with those of the commit the batch started from (old).
  Each scratch Brewery holds the lens files of `<folder>` in place of the lenses Foedrum ships, and the records stay under `.foedrum/tmp/tasting-compare/escaped-text/<name>/`; such a run adds no line to the history.
  `<name>` is made from the batch, the version and the commit of the text, so a retry finds the runs already recorded; the scratch Breweries and the old text's folder are removed once the records are read, and the step has eight hours, since the largest lens takes 84 brews.
  A Foedrum that runs from no checkout has no script to start, so the step ends blocked on its environment.
  A batch whose change touches anything but that text and the planted samples ends at `measure` before its pull request ([ADR 1770](../adr/1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md)).
- **`/brew-tasting`:** how does that Taster setup score against #879's key?

  ```
  /brew-tasting --model strong --effort larger --lenses apart --rules reads
  /brew-tasting --model strong --effort larger --lenses apart --rules reads --dry-run
  ```

  In Claude Code, it runs the Taster built from the settings a person names ([ADR 0403](../adr/0403-a-skill-tastes-the-settings-a-person-names-and-a-script-unblinds-a-blind-scorer-s-marks.md)).
  A read-only `taster` agent that never sees the setups scores the lists against #879's key.
  `scripts/tasting-score.ts` unblinds its marks into one table, `scored.md`, in `.foedrum/tmp/tasting-compare/real/comparisons/<name>/`.
  With `--dry-run` it stops before the key and the scorer, and says where the lists are.
  The skill's unblinding step, which a person can also run alone:

  ```
  node scripts/tasting-score.ts --folder <folder> --key <folder>/key.md --marks <folder>/marks.json
  ```

  Given `--records <results.jsonl of the real comparison> --seeded <results.jsonl of the seeded comparison> --seeded-key tasting-room/seeded/key.json`, all three or none, it follows the table with how a Taster finding's `confidence` is spread over planted hits (the seeded comparison's findings on a planted defect), real others and noise (the real comparison's findings outside the key that the scorer marked `true` and `false`): the count, lowest, mean and highest of each.
  The scorer's lists are the real comparison's, so the seeded comparison's other findings are not marked, and the scorer never sees a confidence ([ADR 0817](../adr/0817-a-taster-finding-carries-a-confidence-measured-over-planted-hits-real-others-and-noise.md)).

- **The lens samples:** does the review skill or a lens still find what it should after its prompt changed?
  A change to the review skill or a lens is run by `/brew-review` against `lenses/planted-demo`.
  The acceptance lens is run against `lenses/planted-acceptance`.
  The test-design lens is also run against `planted-drifted-fake`, `planted-empty-passes`, `planted-number-edges`, `planted-snapshot-only` and `planted-duplicate-test`.
  The run is compared by hand with the sample's table of expected findings (CLAUDE.md, Tests).
  There is no command of its own and no dry run.
- **The Flight's fairness proof:** is an order fair?
  A person runs an order's hidden tests twice by hand when the order is added or changed, as the [tasting room's README](../../tasting-room/README.md) says ([ADR 0404](../adr/0404-the-flight-s-tasting-room-is-a-folder-of-orders-each-proved-by-its-hidden-tests.md)):
  on the starting repository, where they must fail, and with the reference solution, where they must pass.
  No test runs them, since no test starts an external tool, node included ([ADR 1529](../adr/1529-no-test-runs-the-flight-s-hidden-tests-and-the-fairness-proof-is-run-by-hand.md)).
  It proves an order fair, not that a brewer solves it.
- **A Flight:** how many orders does a recipe as it ships, or with one brewer moved, solve?

  ```
  node scripts/flight.ts --recipe pint
  node scripts/flight.ts --recipe pint --brewer cellarman --model claude-opus-5-5 --effort larger
  node scripts/flight.ts --recipe pint --dry-run
  ```

  It brews every order of `orders/` 3 times with a default recipe as it ships, or with only that brewer's steps moved ([ADR 0409](../adr/0409-a-flight-brews-every-tasting-room-order-on-a-recipe-as-it-ships-or-with-one-brewer-swapped.md)).
  `--recipe` takes a default recipe that opens a pull request; `--brewer` takes `--model <level or id> --effort <effort>` with it.
  Then it runs the order's hidden tests over the head a person gets, in the check sandbox as a check step runs (unsandboxed on native Windows).
  It records whether they passed, the changes outside its allowed paths and the tokens, turns and time.
  The table shows each order's hidden tests passed with how its runs ended beside them ("on tap 1 of 1", "stuck 1 of 1"), and its tokens in sum and by kind: output, cache read, cache write and fresh input ([ADR 0425](../adr/0425-the-flight-shows-tokens-by-kind-and-how-each-run-ended-beside-the-score.md)).
  It writes `results.jsonl` and `table.md` under `.foedrum/tmp/flight/<recipe>[-<brewer>-<model>-<effort>]/`.
  `--dry-run` scripts every brewer and skips the recipe's test-first steps.
- **A Flight report:** did the candidate Flight do better than the baseline, order by order, or is it too close to call?

  ```
  node scripts/flight-report.ts --baseline .foedrum/tmp/flight/pint --candidate .foedrum/tmp/flight/pint-cellarman-claude-opus-5-5-larger
  ```

  It reads both folders' `results.jsonl`, writes the report as `report.md` in the candidate's folder, and prints it, unless it writes a tasted entry (below) ([ADR 0411](../adr/0411-a-flight-report-calls-equal-passes-the-same-and-counts-a-run-that-measured-nothing-as-not-passed.md)).
  Each order both Flights measured gets a row: the hidden tests passed in each ("3 of 3 against 1 of 3"), and, over the runs that measured something, how the runs ended, those with changes outside its paths and the tokens (in sum and by kind) and the brewers' time per run, and a verdict (ADR 0425).
  A difference is called only when one Flight passes every run and the other at most one ([ADR 0404](../adr/0404-the-flight-s-tasting-room-is-a-folder-of-orders-each-proved-by-its-hidden-tests.md)); equal counts of equal runs are the same, two Flights that both passed every run are never a difference, and anything else is too close to call (ADR 0411).
  A run that measured nothing counts as one that did not pass, and an order only one Flight has, or that one measured no run of, is listed under the table and left out of the counts.
  One summary line gives each Flight's orders passed on every run with the runs that reached a pull request beside them (a run stuck on the commit green read still passes, ADR 0409), the orders too close to call and the candidate's tokens per order and brewers' time per order against the baseline's, never a cost in money.
  Each order's tokens in sum and its time show the lowest and highest run beside the mean ("200 (100–300)"); the summary adds up each order's lowest runs and, apart, its highest runs for each Flight, and says "within the spread of the runs" with both ranges when the two Flights' ranges overlap, or "one run per order: no spread to compare against" when a Flight has one run per order; the tasted entry keeps the means, and the verdict stays the hidden-test rule ([ADR 0445](../adr/0445-the-flight-report-shows-the-spread-of-the-runs-and-says-when-a-token-or-time-difference-is-within-it.md)).
  For a real Flight whose candidate swapped a brewer, the report keeps the latest result in a `tasted` list (#1141, [ADR 0416](../adr/0416-models-jsonc-keeps-a-tasted-list-the-latest-flight-of-each-brewer-recipe-level-and-effort.md)):
  - it adds that brewer's entry to the `tasted` list of `defaults/models.jsonc`'s `claude_sub` agent ([ADR 1597](../adr/1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md)), or replaces the one of its brewer, recipe, level and effort, with its tokens per order in sum and by kind (ADR 0425);
  - it writes `pull-request.md` beside `report.md`, and prints the pull request's title and description;
  - a person or a session opens the pull request and adds its link to the entry.

  Moving a level's model in `claude_sub`'s `models` is the person's choice, made by hand in that pull request.
  A dry run of either Flight writes no entry and ends with exit 0.
  None is written either, and the report ends with exit 1, for:
  - a candidate as it ships;
  - two Flights of different recipes;
  - a recipe that is no default recipe;
  - no order measured by both Flights;
  - a brewer whose steps named two model ids or none in either Flight.

  Each time the report says why in one line.
- **Tasting suggestions** (#1142): what is worth tasting next?
  `foedrum doctor` prints two kinds on one `Tasting:` line, from the models the Brewery's brewer attempts reported in the last 30 days and the merged `tasted` list of the agent each one's step names, else of `foedrum.jsonc`'s ([ADR 0419](../adr/0419-doctor-lists-the-untasted-models-in-use-and-the-cheaper-levels-a-tasting-could-try.md), [ADR 1599a](../adr/1599a-a-brewer-step-may-name-its-agent-which-wins-over-the-brewery-s.md)):
  - a model in use that no entry of its brewer names, never tasted;
  - a cheaper level that might be enough: a step whose entry on the model in use did no worse than its baseline, with the level below never tasted for that brewer, recipe and effort.

  `tastingSuggestions` in `src/engine/tasting-suggestions.ts` builds the list, which `foedrum taste` (#1143) is to show whole; until it comes, the line says that a Flight tastes a model as this page describes ([ADR 0438](../adr/0438-doctor-reports-the-brewery-files-the-brew-setup-refuses-and-reads-an-older-event-log-as-what-it-is.md)).
  Rack keeps a finished batch in the store until its group's newest attempt's deadline is 30 days old, so the 30 days hold after a rack run; an event log doctor cannot read is named on the line instead, and the rest of the report goes on.
An event log in an older format is named by its schema version: the next `foedrum brew` or `foedrum serve` upgrades it, and it is no problem.

## Not built yet

- **`foedrum taste`** (#1143): a command that is to list the tasting suggestions and run a picked one: swap one brewer's model, run the Flight several times, compare with the baseline, record the entry into the Brewery's own `models.jsonc` and open the pull request itself, in place of the model watcher (#1085, [ADR 0416](../adr/0416-models-jsonc-keeps-a-tasted-list-the-latest-flight-of-each-brewer-recipe-level-and-effort.md)).
  Until it comes, the comparisons above are its pieces.
- **More tasting suggestions** (#1148): the other three kinds, a lower effort that might be enough, a level that could switch model, and a result older than its recipe, wait for tasting results from real Flights.
- **The escaped set in a model-upgrade pull request** (M4's exit): the set exists, the run is by hand; the model watcher that was to run it was closed unbuilt (#1085).
- **Real batches as samples:** a batch that went Stuck is to be exported into the tasting room as an order; the defects fixed by hand after the review are the `escaped/` cases, added by hand.
- **Metrics per recipe, brewer and model:** hidden-test pass rate, first-attempt gravity pass rate, retries, Stuck rate, tokens, duration, diff size and planted-defect recall; today each comparison prints its own table, `foedrum lenses` splits each lens by model, and the seeded comparison shows which lens found each planted defect ([lens cost](lens-cost.md)).
- Planted bugs for Infection check and pull requests with planted defects for Guest tasting.
- The same Flight gating a change to Foedrum's own default brewers and recipes, as the lens samples do by hand today; `split-batch` measures a text change on the escaped cases, not on the Flight.
- **`split-batch` on an installed Foedrum:** the comparison is the script of the checkout Foedrum runs from, which a published package does not hold (`scripts/` is not shipped), so such a Foedrum stops a batch of that recipe at `measure` on its environment; a person tries the measuring on the real claude after the merge ([ADR 1770](../adr/1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md)).

**Code, tasting skill:** `.claude/skills/brew-tasting/`, `scripts/tasting-score.ts` over `scripts/tasting-compare/score.ts` ([ADR 0403](../adr/0403-a-skill-tastes-the-settings-a-person-names-and-a-script-unblinds-a-blind-scorer-s-marks.md))

**Code, tasting room:** `tasting-room/` (`orders/` for the Flight, `seeded/`, `real/` and `escaped/` for `scripts/tasting-compare.ts`, whose escaped mode's decisions are in `scripts/tasting-compare/escaped.ts`, `lenses/` for the planted lens samples), `scripts/flight-orders.ts` (`ORDERS`) ([ADR 0404](../adr/0404-the-flight-s-tasting-room-is-a-folder-of-orders-each-proved-by-its-hidden-tests.md), [ADR 0410](../adr/0410-the-tasting-room-holds-all-benchmark-material-a-folder-per-kind.md))

**Code, measuring a text change:** `src/checks/text-measure.ts` (`measureText`, and `runTextMeasure`, which the check runner calls through `textMeasureOf` in `src/checks/text-comparison.ts`, given by `serveShell`), the text mode of `--escaped` (`--cases`, `--texts`, `--folder`, `--room`) in `scripts/tasting-compare/options.ts` and `escaped.ts`, its recipe in `scripts/tasting-compare/real.ts`, the key of a case and the rule for a finding on a defect in `src/checks/escaped-defects.ts`, re-exported for the comparison's tests by `scripts/tasting-compare/text.ts`; the recipe is `defaults/recipes/split-batch.jsonc` ([ADR 1770](../adr/1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md))

**Code, flight:** `scripts/flight.ts` (by hand) and its decisions in `scripts/flight/core.ts`; brews `tasting-room/orders/` through the comparison's harness (`scripts/tasting-compare/harness.ts`) and runs the hidden tests over each head ([ADR 0409](../adr/0409-a-flight-brews-every-tasting-room-order-on-a-recipe-as-it-ships-or-with-one-brewer-swapped.md)); `scripts/flight-report.ts` compares two Flights order by order, its decisions in `scripts/flight/report.ts` ([ADR 0411](../adr/0411-a-flight-report-calls-equal-passes-the-same-and-counts-a-run-that-measured-nothing-as-not-passed.md)); for a real Flight with a swapped brewer the report adds that brewer's `tasted` entry to `defaults/models.jsonc`, or replaces the one of its brewer, recipe, level and effort, writes `pull-request.md` beside `report.md` and prints the pull request's title and description; it commits, pushes and opens nothing ([ADR 0416](../adr/0416-models-jsonc-keeps-a-tasted-list-the-latest-flight-of-each-brewer-recipe-level-and-effort.md))

**Code, tasting suggestions:** `tastingSuggestions`, `modelsUsed` and `TASTING_DAYS` in `src/engine/tasting-suggestions.ts`, doctor's `Tasting:` line (`tastingLine`, `src/cli/doctor.ts`), and rack keeping a finished group for `TASTING_DAYS` days (`finishedGroups`, `src/engine/rack.ts`) ([ADR 0419](../adr/0419-doctor-lists-the-untasted-models-in-use-and-the-cheaper-levels-a-tasting-could-try.md), [ADR 0438](../adr/0438-doctor-reports-the-brewery-files-the-brew-setup-refuses-and-reads-an-older-event-log-as-what-it-is.md))
