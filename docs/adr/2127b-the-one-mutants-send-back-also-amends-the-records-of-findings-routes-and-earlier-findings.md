# 2127b. The one mutants send-back also amends the records of findings routes and earlier findings

Date: 2026-12-22 · Status: Accepted · Amends [0191](0191-the-step-a-findings-route-goes-back-to-records-a-disposition-for-each-finding.md) (a Taster also reads another Taster's held round, in its first round too), [0192](0192-a-findings-route-that-runs-out-of-rounds-goes-stuck-with-the-open-findings.md) (held findings leave no batch Stuck when their route has no round left), [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) (held findings go back along no route), [0369](0369-a-recipe-s-routes-count-their-rounds-per-run-an-open-pull-request-s-over-the-batch-s-life.md) (a blocking Brett step's `onBlocked` route counts over the batch's life, not per run), [0463](0463-a-taster-reads-the-gauger-s-tests-before-the-code-is-written.md) (the Taster of the Gauger's tests sends nothing back in a survivor round) and [2127](2127-a-batch-gets-one-mutants-send-back-and-nothing-in-its-round-sends-it-back-again.md) (when the follow-up for a refused round's survivors is filed)

## Context

[ADR 2127](2127-a-batch-gets-one-mutants-send-back-and-nothing-in-its-round-sends-it-back-again.md) gives a batch one mutants send-back.
Its status line does not name every record whose rule that changes, and the list of records links back only from such names.

## Decision

A blocking Brett step's `onBlocked` route counts over the batch's life, while every other `onBlocked`, `onFindings` and `onFail` route still counts within the batch's latest run.

In the round the Brett step sent to the Gauger, the findings of a Taster on its own right after the red proof are held: they go back along no route, and the batch goes on whatever rounds that route has left.
When every one of them is under `.claude/`, the batch is Stuck as in any other round.

A later Taster of another step reads a held round in its `earlierFindings`, with its findings open, in its first round too.

The follow-up for a refused round's survivors is filed once a later run of the Brett step succeeded, or ended blocked by survivors with its send-backs used up.
A run that failed files none.

## Consequences

No behaviour changes with this record, so a Brewery changes nothing.
