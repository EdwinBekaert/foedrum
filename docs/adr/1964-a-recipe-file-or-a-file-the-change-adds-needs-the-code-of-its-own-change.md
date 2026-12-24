# 1964. A recipe file, or a text file the change adds, needs the code of its own change

Date: 2026-12-18 · Status: Accepted · Amends [1932](1932-text-that-needs-the-code-of-its-own-change-is-not-recommended-for-evaluation.md) (what needs the code, and the rule that other text is not checked) · Amended by [2004](2004-the-stop-before-a-pull-request-asks-about-lens-files-only-and-names-other-text-as-not-measured.md)

## Context
ADR 1932 marks only a brewer file whose input the base's schema refuses. Brewery batch #375 added `defaults/recipes/guest-tasting.jsonc` with the `guest` field of `schemas/recipe.json` it uses and the code that runs it. The stop recommended `evaluate` and `yes`; its `evaluate` answer took the recipe out of the branch, the pull request first opened without the recipe it exists to add, and the evaluation issue for it could never brew from main, where neither the file nor the field exists.

## Decision
- **Which files.** A changed brewer file (`defaults/brewers/<name>.md`) or recipe file (`defaults/recipes/<name>.jsonc`) needs the code of this change when either holds:
  - the base, where the change starts, lacks it: the change adds it, and its code or tests read it;
  - the base's schema refuses it as the tip has it: for a brewer file an input `from` that `schemas/brewer.json` refuses, as before; for a recipe file a top-level field that `schemas/recipe.json` does not list under `properties`.
- **What is not said.** A file that cannot be read or parsed at the tip is never marked. A schema of the base that cannot be read or parsed marks nothing by refusal; a file the base lacks needs no schema, so it is marked all the same. A person who answers `evaluate` anyway is still obeyed.
- **The questions** keep their rule: the first names the files and says an issue for them could not merge before the order, and both recommend `no`. The text stays in the order's own pull request and can be evaluated from main once the order has merged.
- Other text (a lens, a skill) is still not checked.
- **The origin batch stays.** Rack archives a batch together with the batch of the evaluation issue it handed its text to, so that the handover's `evaluate` effect, through which the evaluation batch's repository is found, is kept while that evaluation batch's issue is open.

## Consequences
- A change that adds a recipe or a brewer is no longer recommended for the deadlock; the person answers `no`.
- A change that adds a text file alone, with no code, asks nothing: the stop is only for a change of text and code.
- Only top-level recipe fields are compared: a field inside a step the base's schema lacks is not found.
- An origin batch is archived later than before, when its evaluation issue is closed and its batch is finished.

## Alternatives considered
- **Starting the evaluation batch from the origin branch's tip**, with its pull request stacked on the order's: a second kind of batch base for the whole split-batch recipe, for a case the person can answer `no` to.
