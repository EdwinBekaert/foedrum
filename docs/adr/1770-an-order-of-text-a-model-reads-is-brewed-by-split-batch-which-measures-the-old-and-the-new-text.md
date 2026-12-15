# 1770. An order of text a model reads is brewed by split-batch, which measures the old and the new text

Date: 2026-12-15 · Status: Accepted · Amends [0057](0057-real-claude-tests-are-opt-in-and-claude-proofs-leave-the-suite.md) (that no recipe step starts the escaped run)

## Context
A change to text a model reads (a lens, a brewer file, recipe guidance, a house-yeast rule, a skill or rule under `.claude/`, a model level in `models.jsonc`) went through a normal brew: Tasters judged the wording like code, and nothing checked that a model did better with it.
The measuring existed, run by a person: `node scripts/tasting-compare.ts --escaped --runs <n>` brews the escaped-defect cases ([ADR 0672](0672-tasting-compare-escaped-tastes-the-defects-that-escaped-review-and-keeps-the-score-in-a-history.md)), and on 11 December a hand measurement of four rewritten lenses found the new text no better.
A first plan of this (Brewery #360, a new engine step kind) was cancelled for a simpler shape.

## Decision
- **A recipe `split-batch`, of type `brew`,** for an order whose whole change is text a model reads, or a model level, written as "change file X from this into that, evaluate it and make it better". Its guidance says it is not for an order with code, whatever its size.
- **Its steps:** `write` (the Scribe, `defaults/brewers/scribe.md`), `measure`, `audit` (the prompt auditor, `defaults/brewers/prompt-auditor.md`, which runs the `claude-api` skill's `prompt-audit` on each file the Scribe names), `taste` (a Taster through `diff/correctness` and `diff/acceptance` together) and the pull request.
- **`measure` is a check step that names `measureText`,** a check of the recipe schema that runs no command of the repository's and merges no base. It measures the old and the new text with the tasting comparison on the escaped cases the change steers: the cases whose key has a defect of a lens the change edits, 3 runs of each version, the findings scored without the version they come from.
- **The cases the new text still misses** (a case with a defect no run of it found) end the step failed, and its `onFail` route sends the batch to `write` once. The Scribe tightens the wording, and only those cases are measured again, with the new text; the pull request opens with the result whatever it is. The first measuring is kept in the check runner's memory, an exception to the engine rule of no state outside the event store that CLAUDE.md lists, until an attempt of the step reads a result: an attempt that fails retryably (the comparison threw) leaves it for the retry. The second round measures the cases of a lens the Scribe newly edited with both versions.
- **Text with no cases** (a brewer file, a skill, a rule, a lens no escaped defect names) is skipped: the step succeeds, saying so, and the audit and the diff tasting still run.
- **A path check:** the step ends blocked, on `divergence`, with no route, naming the first files and how many, when the batch changed anything but text a model reads: `defaults/lenses/`, `defaults/brewers/` and `defaults/recipes/` files of their kind (a recipe counts whole: the check reads the paths git names, not what changed in a file, so a recipe's steps pass it, and the diff tasting is what reads them), `defaults/models.jsonc`, `.foedrum/house-yeast/`, and Markdown under `.claude/skills/` and `.claude/rules/`. A path that is not already normal (`a/../b`) is outside. The batch stays stuck before its pull request.
- **The report** (the defects found per version in each run, the lowest and the highest, the tokens, the cases still missed, and a plain "not better" when the new text found no more in all the runs together) is the measuring step's out doc's `measurement`. The pull request shows it under its own heading before "How this was brewed", through the filter for secrets and for what GitHub acts on, cut at 4,000 characters.
- **The measuring is in `src/checks/text-measure.ts`, not in `scripts/`:** the build compiles only `src/`, and `scripts/` is not shipped. The key of a case and the rule for a finding on a defect moved to `src/checks/escaped-defects.ts`, which the comparison's scripts import. `scripts/tasting-compare/text.ts` re-exports the measuring for the comparison's tests.
- **The comparison is injected:** the check runner takes the step's attempt as a function, and a driver that gives none blocks the step on its environment. The real comparison (a text version of `--escaped` that puts the old or the new text in the scratch Brewery's files) is not built here, and `serveShell` gives none yet.

## Consequences
- `docs/design/evaluation.md` no longer says that no recipe step starts the escaped run: this one does, once the comparison is wired, and the history file is still a person's.
- Until the comparison is wired, a batch of `split-batch` stops at `measure` on the environment, never silently: the pull request does not open with a report that was not measured.
- A restart between the two rounds forgets the first measuring: the second attempt then measures both versions again, and a miss leaves the batch stuck with the route's one round used.
- The step spends tokens: 3 runs of each steered case with each version, then the missed cases again once. The report names them.

## Alternatives considered
- **A new engine step kind for the measuring** (Brewery #360, about 5,400 lines): cancelled for a check name of the recipe schema and a function the check runner is given.
- **A literal command as the check.** A default recipe names its checks only, and a command cannot return the cases still missed to the brewer or a report to the pull request.
- **A new default lens for the prompt audit.** The default diff lenses are seven, a count the tests and the pages pin; the audit is its own brewer instead.
