# 0481. A rewind note passes a commit hash and follows a resume of its round

Date: 2026-11-29 · Status: Accepted · Amends [0470](0470-foedrum-rewind-note-gives-the-rewound-step-s-brewer-what-a-person-wants-from-it.md) (the note's secret filter passes a commit hash, its cut line names the note, and the round that gets it includes the attempt a resume schedules in its place) · Amended by [0491](0491-a-findings-answer-is-kept-past-a-recipe-choice-and-a-resume-and-a-stop-that-offers-none-says-why.md) and [1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md)

## Context
[ADR 0470](0470-foedrum-rewind-note-gives-the-rewound-step-s-brewer-what-a-person-wants-from-it.md) gives the brewer of a rewound step the person's note, filtered line by line for secrets and cut to the route input's limit. The consultant's read of its pull request found four places where the note does not reach the brewer as meant:

- **A line that names a full commit hash is left out.** The filter passed no commit check, so a 40-character hexadecimal word counted as a long hexadecimal string, and a note like "keep the fix from commit X, redo only the tests" reached the brewer as `[left out: a line that looks like a secret]`. A rewind is about commits, so such notes are likely. A review's text passes a commit hash ([ADR 0382](0382-a-review-that-asks-for-changes-sends-a-batch-back-along-its-pull-request-route.md)), as the state branch does ([ADR 0378](0378-out-doc-lines-that-look-like-secrets-stay-off-the-state-branch-and-a-push-refused-for-one-stops-the-engine.md)).
- **The note is lost when the issue changes before the rewound step starts.** After `order_changed` and `foedrum answer <n> continue`, the engine schedules the next attempt as the parked one was scheduled ([ADR 0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md)), with the flags of the parked attempt, which has none. The note is read through the attempt's round ([ADR 0325](0325-a-step-counts-its-attempts-per-round.md)), and an attempt with no flag starts a round of its own.
- **The note is lost for a parallel group's child when a sibling stops the batch and is retried or answered.** The retry or answer schedules every other child again with no flag ([ADR 0168](0168-a-parallel-group-runs-its-lens-steps-side-by-side.md)), the rewound child among them.
- **A note cut for length said it passed "the route input's limit".**

## Decision
- **The note's secret filter passes a commit hash.** Any 40-character hexadecimal word is a commit in a note, as in a review's text. A longer hexadecimal word is still a secret.
- **A resume's attempt carries the rewind's round.** `step.scheduled` gains the optional `rewound`, set by the decider on the attempt a continue, an allow, or the resume of a parallel group's children schedules in place of an attempt that is in the round the latest rewind scheduled. `inRewindRound` walks back from an attempt over its retries and answers and over `rewound` attempts, and the note goes to an attempt it reaches the rewind's attempt from.
- **The cut line names the note.** It says the rest is past the rewind note's limit.

## Consequences
- A note that names a commit reaches the brewer whole; a line that holds a secret is still left out.
- A continued attempt, and a rewound child a sibling's retry or answer schedules again, get the note; a later round of the step, a route to it, does not.
- `retry` and `answered` are not used for this, as they also decide whether a brewer resumes a session and how attempts are counted.
- **Migration: none.** The field is new on an event no earlier log has it on, and `schemas/event.json` gains it.

## Alternatives considered
- **Mark the resume's attempt `retry` or `answered`.** It would change session resumption ([ADR 0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md)) and attempt counts ([ADR 0302](0302-a-stopped-attempt-s-end-is-recorded-and-its-retry-resumes-its-session-and-spends-no-attempt.md)) for an attempt that retries or answers nothing.
- **Pass the commits the batch recorded to the filter.** A person's note may name a commit the batch never recorded, such as one they made by hand.
