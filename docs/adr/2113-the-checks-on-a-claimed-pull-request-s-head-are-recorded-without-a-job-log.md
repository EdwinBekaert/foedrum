# 2113. The checks on a claimed pull request's head are recorded, without a job log

Date: 2026-12-22 · Status: Accepted · Amends [0213](0213-an-open-pull-request-s-checks-on-its-head-are-recorded-once-they-finish.md) (the pass also reads a claimed pull request, and reads none of its job logs)

## Context
[0213](0213-an-open-pull-request-s-checks-on-its-head-are-recorded-once-they-finish.md) reads the checks of the pull request a batch's ledger opened. A batch that claimed a pull request (`foedrum pr`, or a later round serve orders) opens none, so the CI of a pull request a guest tasting was of is never recorded.

## Decision
- Each pass also reads the head a claimed pull request has now, and every check on it, for a batch on tap, while the pull request has no recorded end.
- Several rounds of one pull request on tap are read once, and the record is the latest one's.
- The record is the one of 0213, with no job log and no job step: the pull request's author wrote its workflow, so the log is text of theirs.
- Admission takes `pull_request.checks_pending` and `pull_request.checks_finished` of a claimed pull request, and no other record of it.

## Consequences
- A claimed pull request's record sends no batch back, runs no check again, and makes no status line or merge brief: each of those reads only the pull request the batch opened.
- Each claimed pull request on tap costs the reads of its head and checks at every pass until it ends.
- An existing Brewery need change nothing.
