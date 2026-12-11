A learning-list proposal names where and how it is written, and the store keeps it whole

Sub-order `proposal-fields` of #276, from the plan of batch `foedrum-1190-2` (ADR 0285).

- Builds in EdwinBekaert/foedrum: The learningList out doc and stored Lesson: a rule gains repo (a Brewery repository's owner/name, or brewery), scope {globs, language, lens} and ruleKind (structural\|semantic); a guidance change its…, about 500 lines
- Done when: Unit tests in learning-list.test.ts, learning-list-curation.test.ts and learning-list-store.test.ts pass: a repo neither brewery nor a Brewery repository is refused, the option shows the scope, the s…
- Recipe `deep-brew`: It changes the cropper's out doc schema, which gets the repositories input, and the stored event schema that every later list and the writer read: a public interface, which deep-brew's guidance names.
- ADR id `1190a`: a new record of this sub-order is `docs/adr/1190a-<slug>.md`, titled `# 1190a. <title>` (ADR 1455)

<!-- foedrum:["foedrum-1190-2","plan.proposal-fields.issue"] -->

## 2. Plan entry `proposal-fields` (batch `foedrum-1190-2`, plan attempt 2)

- id: proposal-fields
- title: A learning-list proposal names where and how it is written, and the store keeps it whole
- repo: EdwinBekaert/foedrum
- size: about 500 lines; mechanism: The learningList out doc and stored Lesson: a rule gains repo (a Brewery repository's owner/name, or brewery), scope {globs, language, lens} and ruleKind (structural|semantic); a guidance change its field (chooseWhen|notWhen|bestUsed); a combine its scope; the store keeps it whole
- doneWhen: Unit tests in learning-list.test.ts, learning-list-curation.test.ts and learning-list-store.test.ts pass: a repo neither brewery nor a Brewery repository is refused, the option shows the scope, the stored question keeps every field
- touches:
  - src/schemas/learning-list.ts
  - src/schemas/lesson.ts
  - src/schemas/step-outcome.ts
  - src/engine/learning-list.ts
  - src/brewers/attempt-plan.ts
  - src/brewers/attempt-plans.ts
  - defaults/brewers/cropper.md
  - schemas/event.json
  - schemas/step-outcome.json
  - test/unit/learning-list.test.ts
  - test/unit/learning-list-curation.test.ts
  - test/unit/learning-list-store.test.ts
  - docs/design/house-yeast.md
  - docs/adr/1190a-a-learning-list-proposal-names-the-repository-scope-and-field-it-is-written-to.md (new)
- dependencies: []
- recipe: deep-brew (why: It changes the cropper's out doc schema, which gets the repositories input, and the stored event schema that every later list and the writer read: a public interface, which deep-brew's guidance names.)

## 3. Parent order EdwinBekaert/foedrum#1190: The changes a person accepts from the learning list arrive as pull requests where each rule lives
## Today

The engine opens pull requests only in target repositories (`src/github/pull-requests.ts`). Nothing opens one into the Brewery. House-yeast rules live where a repository keeps them: by default its own `.foedrum/house-yeast/` (ADR 0018; `houseYeast`, `src/schemas/brewery-config.ts:164-167`), as Foedrum's own rules do, or in the Brewery. `src/brewers/house-yeast.ts` only reads and selects rules; the writers are `formatRule` (`scripts/house-yeast/core.ts:151`) and `record` (`scripts/house-yeast.ts:179`), used by `/brew-review`. In Foedrum's repository a changed `.foedrum/house-yeast/` must come with a regenerated `.claude/rules/house-yeast/` (`npm run house-yeast:rules`, ADR 0271), or `test/unit/house-yeast-session-rules.test.ts` fails; a brewer cannot write under `.claude/`. A Brewery recipe file with a default's name replaces the default whole (docs/design/recipes/recipes.md:43). In a Brewery with two or more repositories, a Brewery issue can only plan, and a writing step fails (ADR 0301). The learning list (ADR 0442) ends with the person's answer by numbers, and nothing writes what they accepted.

## What to build

Decided with the maintainer on 2026-11-26 (comments on #908).

- [ ] **An engine action, as rack's actions are, takes the numbers the person accepted and writes each change through one writer:** `formatRule`, moved into `src/brewers/house-yeast.ts` (shared with #908's move of `proposeRule`), so `/brew-review` and the engine write a rule alike. No brewer writes these files.
  - rule files (new, merged, combined, retired);
  - recipe guidance edits.
- [ ] **Where each change lands:**
  - A rule about a repository goes where that repository's rules live, as one pull request per repository the accepted rules touch. For the Foedrum Brewery today, that is one pull request into Foedrum.
  - A Brewery-wide rule goes in one pull request into the Brewery. A guidance change to a recipe the Brewery has its own copy of goes there too.
  - A guidance change to a built-in recipe goes into `defaults/recipes/<name>.jsonc` when the target repository holds that file (a Brewery brewing Foedrum itself), in the same pull request as that repository's rules. Otherwise the list only shows it, and nothing is written. No Brewery gets a silent copy of a default.
- [ ] **A repository can name a command to run after its rules are written** (decided 2026-11-27): a new field in its entry of `foedrum.jsonc` beside `setup` and `checks`, run in the pull request's worktree as `setup` runs (with its Windows notice), and everything it changed is committed with the rules. The existing `houseYeast` field (`'repo' | 'brewery'`, `src/schemas/brewery-config.ts:164`) keeps its meaning; the new field gets a name of its own (for example `afterRules`). The Foedrum Brewery sets it to `npm run house-yeast:rules`, so `.claude/rules/house-yeast/` is regenerated by the repository's own script, never written by a brewer. A repository without it gets only the rule files.
- [ ] **A new ledger effect pushes a branch to the Brewery and opens a pull request there.** The batch's status comment links every pull request it opened.
- [ ] **Each pull request lists the accepted proposals with their evidence,** and carries no attribution.
- [ ] docs/design/house-yeast.md says it.
- [ ] A new ADR, number 1190 (ADR 1455: the issue's number).

**Compatibility:** none before the first publish (M7): change a format, field or name everywhere at once, with no optional field, alias or fallback kept for data written before it.


Size: about 400 lines of src, 800 of tests and 80 of docs, about 1,900 with review rounds (the code read on 2026-11-26, checked again on 2026-11-27: the writer's move takes a little less, the after-rules command about 40 lines more).

Was blocked by #908 (the learning list, ADR 0442), delivered and closed on 2026-12-09.



