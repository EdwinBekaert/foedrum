# 1932. Text that needs the code of its own change is not recommended for evaluation

Date: 2026-12-18 · Status: Accepted · Amends [1896](1896-a-change-of-text-and-code-stops-before-its-pull-request-and-may-hand-its-text-to-split-batch.md) (the recommendations of the stop's two questions) · Amended by [1964](1964-a-recipe-file-or-a-file-the-change-adds-needs-the-code-of-its-own-change.md) and [2004](2004-the-stop-before-a-pull-request-asks-about-lens-files-only-and-names-other-text-as-not-measured.md)

## Context
ADR 1896 stops a change of text a model reads and code, and recommends `evaluate` and then `yes` (the order waits for the evaluation issue). It never asks whether the text can merge without the code of the same change. A brewer file that declares an input only this change's brewer schema accepts cannot: the base's schema refuses the file, and the loading of every shipped brewer fails. Following both recommendations makes the order wait for an issue that can merge only after the order: a deadlock (Brewery batch #384 stopped this way).

## Decision
- **What needs the code.** While it reads the files the change touches, the action reads each changed brewer file (`defaults/brewers/<name>.md`) at the tip of the task tree and the brewer schema (`schemas/brewer.json`) at where the change starts. A brewer file that declares an input whose `from` the base's schema refuses needs the code of this change. The files are recorded with the scan (`needing`, left out when there are none), so every later pass asks the same questions.
- **The questions.** The stop still asks both questions, with the same options. When some text needs the code, the first question names those files and says that an evaluation issue for them could not merge before the order, and both questions recommend `no`: the order is never recommended to wait for an issue that could not merge before it.
- **What is not said.** When the base's schema cannot be read, or a brewer file cannot be read or parsed, nothing is known of what the base refuses, so the file is not marked and the recommendations are as they were. A person who answers `evaluate` anyway is still obeyed.
- Other text (a lens, a recipe, a skill) is not checked: only the brewer's inputs are known to need the code.

## Consequences
- A change of the brewer's input names, with the brewer files that use them, is no longer recommended for the deadlock; the person answers `no` and the text goes in the order's own pull request.
- The action reads two more kinds of file once per task tree, and only when the change touches a brewer file.
- The pattern is the one the generated schema holds, so a source the schema's regular expression accepts is accepted here, and a change that renames the pattern's place in `schemas/brewer.json` leaves the check blind until it is updated: its tests fail then.

## Alternatives considered
- **Not offering `evaluate`.** The text may still be evaluated by a person who knows the issue can wait for another change; only the recommendation is wrong.
- **Reading the schema from `src/schemas/brewer.ts`.** It is source, not data: the generated JSON schema holds the same pattern and reads as JSON.
