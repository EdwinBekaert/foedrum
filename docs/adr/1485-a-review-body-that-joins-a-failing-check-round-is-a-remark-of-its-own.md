# 1485. A review body that joins a failing-check round is a remark of its own

Date: 2026-12-06 · Status: Accepted · Amends [0534](0534-a-review-submitted-while-a-review-round-brews-goes-to-the-round-s-next-attempt.md) ("A failing-check round: checks come first (ADR 0382). A review read during one is recorded, no retry takes it on, and it waits for the next round")

## Context
On Brewery #132, PR #1467, a review with a body and no line comments asked for three changes while a round sent back for a failing check brewed. That round's Cellarman fixed the check and gave one disposition, `fixed`, with no file. None of the review's three points was done, yet the review counted as answered and no later round took it on.

ADR 0534 says a review read during a failing-check round waits for the next round. I did not establish from the replay how the review of #132 was counted as acted on. What the code does for a round sent back for a failing check, once the intake has recorded a review while it brews, is this: the failed check's one finding and a review's body are both findings about the change as a whole, with no file, and a disposition with no file goes to the first such finding it meets. A review a round's retry or answer took on counts as acted on (`actedOn`), so it is not read again, and the reply on the pull request is all that tells its reviewer what became of it.

## Decision
- **A retry or an answer of a failing-check round takes on the reviews recorded and not acted on**, as a retry or an answer of a review round does (`reviewRoundOf`, `src/engine/fold.ts`). A findings round that follows a failing-check round takes none on, and neither does that findings round's retry, as before. This replaces ADR 0534's side-path line for the failing-check round.
- **A body that joins a failing-check round is a remark of its own.** The round's findings are the failed check's one finding first, then each remark of the reviews it took on, a body with no file and a comment at its file and line (`pullRequestFindingsOf`, `src/brewers/attempt-plan.ts`). Its brewer is told so, with the review, in an input of its own beside the check (`joinedRouteOf`).
- **The first no-file disposition of the round answers the check, never a body.** A body gets a disposition only when the brewer gave another one with no file, after the check's; a comment gets the one at its file and line. A remark with no disposition of its own stays open (`reviewAnswers`, `src/engine/review-remarks.ts`).
- **Foedrum replies for such a round.** A failing-check round that took reviews on is answered like a review round: its reply names those reviews, each remark with its disposition or `open`. A failing-check round that took none on gives no reply, as before.
- **A done with no commit answers the check and the body.** The check's finding is answered with `not-this-changes`, when a rerun follows (ADR 0508), and the body's and each comment with `dismissed` or `pre-existing` (`noCommitAnswersOf`). The runner reads one list for all the findings of a round, so the check's finding is also accepted as `dismissed` or `pre-existing` in such a round; its reply still shows what the brewer gave.

## Consequences
- The Cellarman of a failing-check round that took a review on gives the check's disposition first, then the body's. A lone no-file disposition is the check's.
- A review body left `open` in the reply still counts as acted on: the review is not read again, so the reply is what tells the reviewer and the person it was not answered.
- When the record cut a joined review's comments, the round has no findings route, as a review round has none then: a `done` with no commit is blocked, and the Cellarman fixes the check or asks.
- Existing Brewery: nothing by hand. The change is in the engine and in the prompt of a round; no recipe, brewer file or setting changes, and rounds already run keep their events.
