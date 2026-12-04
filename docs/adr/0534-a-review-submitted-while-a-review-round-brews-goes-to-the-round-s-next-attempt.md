# 0534. A review submitted while a review round brews goes to the round's next attempt

Date: 2026-12-04 · Status: Accepted · Amends [0432](0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md) ("A review submitted while a round runs goes in the next round") and [0382](0382-a-review-that-asks-for-changes-sends-a-batch-back-along-its-pull-request-route.md) (the intake reads the reviews of the pull request `openOf` gives for each batch on tap)

## Context
The intake read the reviews of a batch only while it was On tap, and ADR 0432 decided that a review submitted while a round runs goes in the next round. A review posted at the start of a round waited for the whole round, its steps, its push and its checks, and a second round then ran for it. On Brewery #76, PR #1321, a "Comment" review submitted at 13:03 UTC during a round was acted on only in a later round, about 9 hours and one extra round later.

The maintainer decided on 2026-12-03 that a review that arrives while a round runs is acted on by that round, not after a full round.

## Decision
- **The intake reads the reviews of a pull request while a round for it brews.** A batch that is brewing and has opened a pull request that has not ended, whose branch nobody else pushed to and whose latest push pushed something, is read as a batch On tap is (`brewingOf`, beside `openOf`, `src/engine/pull-request.ts`). Admission records `pull_request.reviews_read` for the pull request the batch's ledger opened while the batch brews as well as On tap. Each review is still recorded once and acted on once, by its id.
- **A retry, or an attempt that answers a question, of a review round's step takes on the reviews recorded and not acted on.** When the fold schedules one, it keeps on the step the ids of the latest record that no round has acted on (`Step.joined`), and `actedOn` counts them with the reviews a route names, so the batch On tap again goes back for nothing. Its route input, when it starts a fresh session, lists them after the reviews the route names, in the same words. A retry or an answer that resumes its session reads no route input again, so it is given the reviews it took on as an input of its own (`joinedRouteOf`). Its findings, which settle a `done` with no commit, and Foedrum's reply, one comment through the ledger under the attempt that judged them, name their remarks after those of the route's reviews, and the merge brief's "Changed since" line names them with the round's.
- **Only the Cellarman's retry or answer takes a review on.** It alone gives a disposition at a remark's place. A Taster, or a findings round, answers with findings of its own, and its route, `findings`, names no review. A review read when no attempt of the Cellarman is left in the round, because the round pushed already or only its Tasters run, goes in the next round, once, as before, with the head it was of: the route input says on which commit each review was written.

### The other path, and the side paths
- **Not chosen: the review ends the round where it is and a new round starts at once.** It throws away the steps, the checks and the push a round already did, spends one of the route's rounds for a review a retry reads anyway, and needs a round to be cut where its attempts run. It would also leave a pause or a wind-down, which hold a round from starting (`fixHeld`), the question of what a cut round does.
- **The round already pushed:** the review is recorded and waits; the round ends On tap and the next round takes it, with the head it replaced named in its route input.
- **A review of a head the round has since replaced:** its commit is as GitHub gave it; the Cellarman reads it with that commit and judges the remark against its worktree.
- **A failing-check round:** checks come first (ADR 0382). A review read during one is recorded, no retry takes it on, and it waits for the next round, after the checks of the next head.
- **The round count:** a retry or an answer starts no round, so it spends none of the route's rounds, and a review it takes on costs nothing against the limit.
- **A retry or an answer of an attempt in that round:** each takes on the reviews recorded and not acted on when it is scheduled, and a later one reads the earlier ones' too in a fresh session, as part of the round.
- **A pause or a wind-down:** the intake still records the review, since recording starts nothing; a round is held from starting as before, and a retry or an answer scheduled after the pause takes it on.

## Consequences
- A review that arrives while a round's Cellarman runs is judged in that round when the Cellarman then retries or is answered; a review that arrives while it runs and finds it succeeding goes in the next round, as before. The round's Cellarman reads only what its retry or answer was scheduled with: a review recorded after the attempt was scheduled waits for the next one.
- A batch brewing for another cause, such as a rewind, reads the reviews of its open pull request too; they are recorded and send the batch back once it is On tap again.
- The intake reads a brewing batch's reviews on each pass, as it does an On tap batch's, so a batch with a pull request open costs the same requests while it brews.
- No review of before this decision is read again: a round already run keeps its events.
