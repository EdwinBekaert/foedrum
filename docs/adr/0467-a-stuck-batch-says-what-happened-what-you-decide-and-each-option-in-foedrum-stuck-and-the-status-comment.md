# 0467. A Stuck batch says what happened, what you decide and each option in `foedrum stuck` and the status comment

Date: 2026-11-30 · Status: Accepted · Amends [0428](0428-a-failed-check-a-stuck-batch-and-the-watch-board-say-what-happened-and-what-follows-in-plain-words.md) (the line of each option, now in `foedrum stuck` and the comment's own section, and the reason's sentence) and [0434](0434-foedrum-serve-prints-a-lasting-line-for-what-a-person-must-know.md) (serve's Stuck line no longer lists the commands to type)

## Context
The line `foedrum status`, serve and the status comment showed for a Stuck batch named the reason in the engine's terms and listed the options by name. On 2026-11-27 every stop needed the consultant to read the batch's replay before anyone typed anything: the line did not say what changed, whether it was safe to go on, or what each option would do. The maintainer decided the shape of a stop, when a stop may recommend, and where its text lives on 2026-11-29 and 2026-11-30.

## Decision
- **Every Stuck reason says, in this order**: what happened, in one plain sentence with why; what the person decides; each option the stop offers, with its command and what it does; and that Foedrum cannot tell which option is right, with what to read. The options are those the lane records (`stuckOptions`), no more and no fewer.
- **Each option's line has the arguments Foedrum knows filled in**: the batch's number as `calledAs` names it, and `<step>`, `<recipe>`, `<owner/name>=<commit>`, `<answer n>` or `"..."` where a person chooses. `answer` has the line of its stop: one answer for each question, `continue` or `stop` for a changed order, `allow "..."` or `stop` for a refused push, and `fix <numbers> ignore <numbers>` for the open findings of a findings stop ([ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md)). What an option does reads as the status comment's `Next:` line says it, with the stop's own words where they differ: a routing stop's `retry` routes it again, a plan's review's `retry` plans it again, and the `retry` of exhausted attempts runs the step again on the same code.
- **The full text is in `foedrum stuck` and in the status comment**, in `src/engine/stuck-text.ts` (what the person decides, the option lines, the line that Foedrum cannot tell) around the sentence of what happened (`stuckOn`, `src/cli/status.ts`; `happenedText`, `src/engine/status-comment.ts`). The comment has it as a section after its first block, so a comment cut to length keeps it and the `Next:` line stays as it was. `foedrum stuck` keeps the numbered questions, the open findings and the plan's `next:` line it had, between what happened and what you decide, and still lists a batch whose text cannot be rendered with the options it offers ([ADR 0335](0335-a-batch-that-keeps-failing-is-marked-after-an-hour-and-stuck-when-a-reading-hides-its-deadline.md)).
- **One line elsewhere**: the `foedrum status` row, serve's lasting line and the `status --watch` board show the sentence of what happened, flattened to one line, cut at 120 characters with an ellipsis, then ` (foedrum stuck)`, with no reminder and no command. A findings stop keeps its numbered open findings and the line to type beside it ([ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md)).
- **Foedrum recommends no option yet.** It will recommend only from facts it recorded, by a fixed list of rules each with its own test, and never asks a model (#1283); until then every stop says it cannot tell and names what to read: the questions, the open findings, the plan, the issue, or the batch's replay.
- **The sentences say why**: a stop for needs input says how many questions the brewer asked, a deadline that the attempt did not finish in time, a stall what was not done and for how many turns, and an unrouted batch that no recipe was chosen in time.

## Consequences
- A person can act from `foedrum stuck` or the comment without reading the replay first, and the row, the board and serve stay one line each however many batches are Stuck.
- Serve's Stuck line no longer carries the commands: it points to `foedrum stuck`.
- The wording of an option's effect is in one table, which the comment's `Next:` line shares.
- Not done here: a full commit hash in a `rewind` line (a person still names the commit), and the recommendation rules of #1283.

## Alternatives considered
- **The full block on every surface.** The list and serve's output would grow with each Stuck batch, and the board would no longer fit.
- **The full text only on GitHub.** Every stop would mean leaving the terminal.
- **A model's recommendation on every stop.** A model call per stop, wrong in the same confident words as when right.
- **No recommendation at all.** The person would still not know whether Foedrum can tell.
