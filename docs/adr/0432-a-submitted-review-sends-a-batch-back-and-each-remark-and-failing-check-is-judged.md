# 0432. A submitted review sends a batch back, and each remark and failing check is judged

Date: 2026-11-30 · Status: Accepted · Amends [0382](0382-a-review-that-asks-for-changes-sends-a-batch-back-along-its-pull-request-route.md) (the trigger, the Brewery's own login, and "Text, not findings") and [0219](0219-a-failing-check-on-an-open-pull-request-sends-its-batch-back-to-a-fix-step.md) (a failing-check round may end with no commit, and a check is run again once)

## Context
A review sent a batch back only with "Request changes" by a login in `users` other than the Brewery's own (ADR 0382). A Brewery that opens its pull requests as the person cannot request changes on them, since GitHub refuses it from a pull request's author, and that login is the Brewery's own anyway: a finding on #1168 had no way back but a hand commit. A review's comments also reached the Cellarman as text, with no disposition per comment and nothing told to the reviewer (#1177, frictions 11, 28, 29). A failing check that no change of the batch caused (#1282: a test over its CPU budget on the macOS runner) left the Cellarman only a no-commit `done`, which is a divergence.

The maintainer decided on 2026-11-26 and 2026-11-30.

## Decision
- **A submitted review sends the batch back.** A review submitted with "Comment", or the latest standing "Request changes", by a login in `users`, the Brewery's own included, goes back along the pull request route as ADR 0382 does. A pending review, a plain pull request comment, an approval and a dismissed review change nothing. A review submitted while a round runs goes in the next round, and each review is acted on once, by its id.
- **Each remark is a finding.** A review's body (the change as a whole, no file) and each line comment (its file and line) is one finding in the route input, which the Cellarman gives a disposition at its place: `fixed`, `dismissed` or `pre-existing` with a `why` that names the evidence, or a question for the person (`needs_input`). A round that dismisses every remark needs no commit, as ADR 0435 decides for a Taster's findings. A review may come from another AI agent posting under the person's login, so a remark is judged, never applied as written. The next round's Tasters read each remark with its disposition and why, or open, and check the dismissals as ADR 0191 decides. This reverses "Text, not findings" of ADR 0382.
- **Foedrum replies on the pull request** once the round is done: one comment through the ledger, `[batch, step, attempt, "reply"]`, with each remark's place, disposition and why, each as one inert line (no marker, mention or secret).
- **A failing check is judged the same way.** The failure is one finding about the change as a whole. `fixed` needs a commit. `not-this-changes`, with its evidence (a file the change does not touch, a runner limit) and no commit, is no divergence: the engine runs the failed Actions jobs again once (`pull_request.checks_rerun`, then an effect through the ledger, `[batch, "rerun.<head>"]`), and the batch stays On tap. The same checks failing again on that head stop the batch with `cause: { kind: 'rerun' }`, though rounds are left; a head's checks run again once.
- **The reviews are kept** per pull request in the fold, as recorded, so a round's remarks are still known after a pass drops the answered review from the latest record.

## Consequences
- A review with nothing to fix costs a dismiss-only round.
- A commit status, or a check that is no Actions job, has no run to run again: it goes back along the route as before.
- The code host keeps no mark of a rerun, so a rerun a killed driver asked for is asked again until the checks are recorded as running.
- No review or check of before this decision is read again: the rounds already run keep their events, and a pull request whose review round ended earlier gets a reply once, while it is On tap.
