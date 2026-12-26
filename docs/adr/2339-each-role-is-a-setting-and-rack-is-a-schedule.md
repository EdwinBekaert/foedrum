# 2339. Each role is a setting, and rack is a schedule

Date: 2026-12-26 · Status: Accepted · Amends [0232](0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md) (`foedrum mash` starts the recipe `defaultRecipe` names), [0370](0370-foedrum-brew-runs-the-brewery-s-default-recipe-on-an-issue-with-no-recipe-label.md) (the same setting is what `foedrum mash` starts), [1208b](1208b-the-guest-tasting-recipe-tastes-a-claimed-pull-request-at-its-approved-head-and-skips-a-proven-dependabot-bump.md) (a claimed pull request is brewed by the recipe `pullRequestRecipe` names, and the Dependabot skip is a guest recipe's), [1208a](1208a-foedrum-pr-claims-an-open-pull-request-and-holds-its-batch-to-the-head-a-person-approved.md) (`foedrum pr` needs, and the intake routes to, the recipe `pullRequestRecipe` names), [1880](1880-serve-orders-a-dependabot-bump-github-proves-and-orders-it-again-at-a-moved-head.md) (a bump serve orders is routed to it too), [2058](2058-serve-starts-the-later-round-of-a-reviewed-pull-request-once-it-is-ready-green-and-quiet.md) and [2091b](2091b-later-round-after-is-refused-on-a-recipe-that-is-no-guest-s.md) (serve reads `laterRoundAfter` from that recipe), [0374](0374-foedrum-mash-override-asks-the-innkeeper-again-for-an-issue-with-a-recipe.md) (`foedrum mash --override` restarts on the recipe `defaultRecipe` names), [2131b](2131b-a-mash-override-gives-the-innkeeper-no-answer-from-before-it.md) (an override cuts the answers given to that recipe as well as those given to `mash-in`), [2226d](2226d-the-barkeeper-changes-the-counts-and-gives-the-nipper-small-work.md) (the recipe the Barkeeper orders is the one `barkeeperRecipe` names), [1896](1896-a-change-of-text-and-code-stops-before-its-pull-request-and-may-hand-its-text-to-split-batch.md) (the evaluation issue asks for the recipe `evaluationRecipe` names), [1729](1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md) (the sanitizer is the brewer `sanitizerBrewer` names), [2269a](2269a-a-brewery-can-turn-off-a-recipe-brewer-or-lens-in-foedrum-jsonc.md) (what cannot be turned off is what a setting or a schedule names, in place of a fixed list), [0387](0387-serve-opens-a-rack-issue-every-4-weeks.md) and [1191](1191-serve-opens-a-learning-issue-every-4-weeks-and-the-rack-issue-once-its-list-is-asked.md) (the rack issue is opened by a schedule, and the engine closes the issue of every cleanup recipe) and [1893](1893-foedrum-jsonc-schedules-are-run-by-serve.md) (an entry can run after another)

## Context

Foedrum started five recipes and one brewer by their names, and opened the rack issue by a rule of its own for a recipe named `rack` after one named `repitch`.
A Brewery could replace those files but not name others, could turn none of them off, and could not say when it was cleaned (#2339).

## Decision

### Each role is a setting

| Setting of `foedrum.jsonc` | Default | What fills it |
|---|---|---|
| `defaultRecipe` | `mash-in` | a recipe of type `mash`; a new order with no label and `foedrum mash` start it |
| `pullRequestRecipe` | `guest-tasting` | a recipe with `"guest": true`, for a claimed pull request |
| `barkeeperRecipe` | `nip` | a recipe of type `brew` that opens a pull request, no guest |
| `evaluationRecipe` | `split-batch` | a recipe of type `brew` with a `measureText` check, no guest |
| `sanitizerBrewer` | `sanitizer` | a brewer whose `output.schema` is `sanitized` |

- A setting written down that names nothing, or what cannot fill its role, is refused when the file is loaded, in one line with its fix, by `serve`, `brew`, `recipe`, `order` and `doctor`.
  What a setting left out names is not checked against its role, so a Brewery that replaced a default with something else is not stopped by a role it never uses.
  Such a replacement passes the load.
  The default recipe is still checked where it is used, left out or not: `foedrum brew` and `foedrum serve` route no unlabelled issue to one that is not of type `mash`, and `foedrum mash` refuses one that asks no question.
- `foedrum mash` needs a default recipe that asks which recipe brews, and refuses one that does not, naming the setting.
  A recipe that asks which recipe brews is never written on an issue as its label.
  `foedrum mash --override` cuts the answers given before it to the default recipe it restarts on, and to `mash-in`, so a store written before the settings folds to the same state.
- A changed setting counts for new work in a running serve.
  A batch goes on with its own recipe, and the Dependabot skip reads whether that recipe is a guest's.
  A person's answer to the evaluation question counts though `evaluationRecipe` changed since the question named its recipe.
- What `turnedOff` cannot turn off is what a setting names, the default included, and the line names the setting.
  The lenses the brewer of `sanitizerBrewer` reads count as needed.

### Rack is a schedule

- A `schedules` entry may say `"after"`: the recipe of another entry with the same repository.
  It opens once its own `every` days have passed, the other entry's last issue is newer than its own last, and that issue's batch has asked its list or ended, or the issue is closed or 28 days old.
  The 28 days are fixed, so a list nobody asks for never stops a cleanup for good.
  Only the issues an entry opened count, so a learning run a person starts by hand releases nothing.
- A cleanup recipe is one with an `archive` step, a learning recipe one with a step that `chooses` proposals, whatever their names.
- A cleanup entry has to run after a learning recipe's entry while a learning recipe that is not turned off exists, so a batch is learned from before it is archived.
  That, an `after` that names no entry or its own, and a circle are refused when the file is loaded.
- The engine closes the issue of every cleanup recipe that ran to its end.
- The rack issue has the title and the body of any scheduled issue.
  Serve's own rule for it, `src/engine/rack-schedule.ts` and `src/github/rack-issues.ts`, is gone.
- `foedrum init` writes both entries into a new `foedrum.jsonc`.

## Consequences

- **What an existing Brewery must do:** add `{ "recipe": "rack", "every": "28d", "after": "repitch" }` to `schedules` of its `foedrum.jsonc`, or it is not cleaned again.
  It loads without it: `foedrum doctor`, and `foedrum serve` once at its start, name the missing entry and stop nothing.
  A Brewery that does not want the learning removes the `repitch` entry, turns `repitch` off and leaves `after` out.
  One that changes nothing else needs no setting.
- A Brewery that already schedules a cleanup recipe itself, while it has a learning recipe, adds `"after"` to that entry: without it the file is refused.
- A Brewery whose `defaultRecipe` does not ask which recipe brews can no longer run `foedrum mash`, which started `mash-in` whatever the setting named.
- A `rack.jsonc` of a Brewery's own with no `archive` step is no cleanup recipe: the engine leaves its issue open, which holds its entry off until a person closes it.
- A rack issue opened before is brewed and closed as before.
  The new entry knows no issue of its own yet, since its issues have another title, so its first one opens as soon as the last scheduled learning issue allows it, which may be sooner than 28 days after the old one.
  It waits for a person's `foedrum approve`, as any rack issue does.

## Alternatives considered

- **Keeping the names and adding only `turnedOff` exceptions:** a Brewery still could not name a recipe of its own for a role.
- **Keeping the built-in rack rule with a setting for its period:** two ways to say when an issue opens.
