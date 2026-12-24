# 0486. An answer resumes the session that asked, for every brewer

Date: 2026-11-30 · Status: Accepted · Amends [0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md) (`retryMode` decides only what a retry after a failure does, and the fresh attempt that follows an answer's fallback is told it starts again) and [0118](0118-retrymode-resume-loads-and-an-answer-resumes-the-session-that-asked.md) (an answer resumes the session that asked whatever the brewer's `retryMode`, not only when it is `resume`) · Amended by [0505](0505-the-stop-text-cuts-by-code-points-names-the-failed-checks-and-fills-the-next-line-and-a-retry-after-a-resumed-answer-says-so.md) and [1977](1977-the-retry-of-an-interactive-session-whose-out-doc-was-refused-continues-that-session.md)

## Context
[ADR 0118](0118-retrymode-resume-loads-and-an-answer-resumes-the-session-that-asked.md) let an answer continue the session that asked only for a brewer with `retryMode: resume`, and only the Brewmaster says it: for every other brewer an answer started a new session in a new worktree from the task tree. The asking run's commits and changes were gone, and its prompt held the question and the answer, with nothing that said it starts again.

Brewery #52 (#1253) showed it: a Gauger committed its tests, asked a person to restore a test file it had overwritten, and was answered "restore it, then the batch is complete". The next Gauger started from main without those tests, read a question about commits it did not have, and wrote the tests again (about 6 minutes and 4.4M tokens).

A run that asks did not fail: it paused with its work in its worktree. A fresh start is meant for a failure, so that a bad run is thrown away ([ADR 0066](0066-the-task-tree-continues-from-the-latest-succeeded-attempt.md), [ADR 0187](0187-a-committing-brewer-s-attempt-is-scanned-for-secrets-when-it-ends-done.md)).

## Decision
- **An answer resumes the session that asked, for every brewer.** The attempt an `answer` schedules (`answered: true`) goes through `resumeOf` whatever its brewer's `retryMode`, as a turn overrun or a limit stop does ([ADR 0175](0175-a-turn-overrun-is-retried-by-resuming-its-session-and-keeps-its-out-doc.md), [ADR 0457](0457-the-limits-are-one-backstop-claude-s-max-turns-a-hung-process-and-a-wall-clock.md)). `retryMode` keeps deciding only what a retry after a failure does.
- **It finds the run that asked past attempts never started.** A `continue` or an `allow` after an order change schedules the answered attempt again while a Stuck batch has left an attempt scheduled and never started. For an answered attempt `resumeOf` goes back past those to the attempt that asked. A retry still takes only the attempt right before it.
- **When the session or its worktree cannot be got back** (ADR 0117's fallbacks), the attempt starts fresh as before, with the `fallback` on its session, and its prompt says first, before the answers, that it starts again from the task tree's commit and that the asking run's commits and changes are not there. So does a retry of that attempt that starts fresh, through the retries between, since it too starts without the asking run's work.
- **To start over instead,** a person rewinds the batch to the same step with a note (`foedrum rewind <n> <step> <owner/name>=<commit> --note "..."`, [ADR 0470](0470-foedrum-rewind-note-gives-the-rewound-step-s-brewer-what-a-person-wants-from-it.md)). `answer` has no form for it. The docs say so beside `answer`.
- **An interactive step is unchanged.** Its session opens anew with the whole prompt ([ADR 0222](0222-a-recipe-s-brewer-step-may-be-interactive.md)), with no `fallback` and no starts-again line; a person answers inside it.

## Consequences
- A Gauger, Cellarman or any other brewer that asks and is answered goes on with its commits and changes, as the Brewmaster does.
- A brewer with `retryMode: fresh` still starts a retry after a failure fresh, in a new worktree.
- A missing session costs an answered attempt one attempt of the step's `maxAttempts` before the fresh one, as ADR 0118 says; the fresh attempt now knows it lost the asking run's work.

## Alternatives considered
- **Make `retryMode: resume` the default.** It would also resume after a failure, which is meant to throw a bad run away (ADR 0066).
- **A new answer form that starts over.** A rewind with a note already does it and records why (ADR 0470).
- **Say nothing in a fresh answered attempt.** The Brewery #52 run read a question about commits it did not have; the line tells it why.
