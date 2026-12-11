# 1756. A Taster's report gives no numbers, a fix under .claude/ is refused, and Next gives the forms its Options give

Date: 2026-12-11 · Status: Accepted · Amends [0542](0542-the-status-comment-lists-the-innkeep-step-first-links-a-failed-step-s-report-and-a-taster-s-report-lists-its-findings.md) (how a Taster's report lists its findings, and which recipe command keeps the innkeep step first) and [1266](1266-a-change-under-claude-is-a-person-s-never-a-brewer-s.md) (what a person may answer at a finding under `.claude/`)

## Context
A re-review of three pull requests found four places where the text the engine gives a person and the answer it takes disagree (#1756):
- A Taster's report numbered its findings from 1, while `foedrum answer` numbers the open findings of a whole parallel group in one list. The second Taster's first finding is 4 for `foedrum answer` and "1." in its report, so `fix 1` typed from the report fixes another finding.
- `fix` on a finding under `.claude/` was taken, the fix round passed it to a brewer whose edit Claude Code refuses, and the Taster raised it again: the loop ADR 1266 set out to end. The `Next:` line offered it.
- The `Next:` line of a needs_input stop always said `<answer 1> <answer 2> ...`, while the Options list gave `1,3` or `none` for proposals and `"<recipe>"` for a recipe choice.
- After a person typed `foedrum recipe` at a stopped innkeep, the recipe carried no `askedBy`, and the step list put innkeep after `open-pull-request`.

## Decision
- **A Taster's report lists its findings as bullets, with no number**, under the line "The numbers to answer with: see foedrum stuck." The engine writes one out doc at a time and cannot know the group's numbering; `foedrum stuck`, `foedrum status` and the status comment number the findings as `foedrum answer` does.
- **`foedrum answer` refuses `fix` on a finding under `.claude/`**, whether it is named by number or by `fix all`, with "no brewer can change a file under .claude/: ignore it" and the line to type. A stop that lists only such findings offers `ignore <numbers>` alone in its `Next:` line, its Options list, `foedrum stuck`, the `answer:` line of the terminal and the hint of a missing answer. A stop that lists a finding about code too keeps `fix` for that finding.
- **The `Next:` line of a needs_input stop gives the forms of its Options list** for a list of proposals and for a recipe choice. A stop of plain questions keeps `<answer n>`.
- **The step whose recipe-choice stop `foedrum recipe` is typed at is `recipe.askedBy`** of the recipe it makes, so the status comment lists it first. A `foedrum recipe` typed elsewhere keeps the step of an earlier choice, as ADR 0542 decided.

## Consequences
- A person who reads a Taster's report in a group no longer meets a number that names another finding.
- A finding under `.claude/` ends in `ignore`, as ADR 1266 intended.
- `recipe.askedBy` is no longer set only at a question: a `foedrum recipe` at a recipe-choice stop sets it.

## Alternatives considered
- **Numbering the report by the group's offset.** The engine writes each out doc alone and the offset moves as findings are answered; a pointer to `foedrum stuck` cannot go stale.
