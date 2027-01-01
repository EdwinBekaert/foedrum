# 2411. The checks of a workflow run a newer run replaced are left out

Date: 2026-12-31 · Status: Accepted · Amends [0213](0213-an-open-pull-request-s-checks-on-its-head-are-recorded-once-they-finish.md) (not every check run GitHub lists on a head counts)

## Context

ADR 0213 took GitHub's check runs of a commit to be the latest run of each.
GitHub answers the latest of each name within one check suite, and every workflow run has a suite of its own.
A workflow that runs twice on one commit, as one does that listens for `edited` or `ready_for_review`, leaves the checks of both runs in the answer.
When the newer run cancels the older one, or the older one failed on a title that was since corrected, the pull request read as failed for good, and its batch went back to a fix step with nothing to fix.

## Decision

- The checks of a workflow run are left out once a newer run of the same workflow for the same event replaced them (`withoutReplaced`, `src/github/replaced-checks.ts`).
- Newer is the higher run number, which GitHub gives a workflow's runs in the order they were made.
- The runs of two events both stand: a push's and a pull request's run judge different trees.
- A pull request's run replaces only a run of the same pull request: two with one head commit and different bases judge different trees. When GitHub names none for a run, as for a fork's, or several, it cannot be told and both runs' checks stand.
- A newer run replaces nothing until a check of it is listed, so a head never reads as having no checks in between.
- A newer run that skipped a job replaces only the checks, by name, of the jobs it ran. One that skipped none replaces all, since a matrix job cancelled early has no matrix in its name.
- A newer run that skipped a job also replaces a cancelled check with the bare name of a job it ran expanded (`package` for `package (linux)` or `package / build`), unless it skipped one of those or lists a check with the bare name. A cancelled check whose own job the newer run skipped stands, since neither run judged it.
- The workflow runs of the head are read (`GET /repos/{repo}/actions/runs?head_sha=…`) only when its Actions checks are of more than one suite and not all of them passed.
- The checks of other apps, and commit statuses, count as before.

## Consequences

- One more conditional read a pass for a head whose workflow ran twice, while a check of it has not passed.
- When that read fails, the checks of that pull request are not recorded in that pass, and the next pass reads them again, as for the other reads.
- **Migration:** none. An existing Brewery changes nothing. A pull request recorded as failed for a replaced run is recorded again by the next pass, and a batch already sent back for one goes on with its fix round.

## Alternatives considered

- **The newest check of each name, by id or start time**: it needs no other read, but the cancelled run's names can differ from the newer run's, a skipped job would hide a failure of the same name, and a push's check would hide a pull request's.
- **Leave out every `cancelled` check**: a run a person cancelled, with no newer one, would read as passed, and a failure a newer run corrected would still count.
- **The status check rollup of the GraphQL API**: another API and another answer format for one fact.
