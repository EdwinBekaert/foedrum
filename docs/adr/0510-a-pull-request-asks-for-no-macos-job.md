# 0510. A pull request asks for no macOS job

Date: 2026-12-02 · Status: Accepted · Amends [0407](0407-a-pull-request-asks-for-one-macos-job.md) (`check` as a pull request's one macOS job) · Amended by [1714](1714-ci-ok-passes-a-macos-job-no-runner-was-acquired-for-and-fails-one-that-ran-and-failed.md)

## Context
[ADR 0407](0407-a-pull-request-asks-for-one-macos-job.md) kept `check` on macOS for every pull request.
On 2026-12-02 the macOS `check` job of #1313, #1314, #1318 (twice) and #1322 (twice) got no runner and was cancelled after 15 minutes with no step run, while every other leg of the same runs passed.
Each cancel fails `ci-ok`, and a brewed pull request whose checks fail goes back to the Cellarman: Brewery batches #77 and #78 spent their pull-request rounds on it and stopped, though no code was at fault.

## Decision
- **On a pull request, no job runs on macOS.** `check` takes the same matrix as `real-claude`: `ubuntu-latest` and `windows-latest` on a pull request, all three everywhere else.
- **A push to `main`, the nightly run and a run by hand keep macOS** for `check`, `real-claude` and `package`, as before.
- **`ci-ok` does not change.** A matrix leg left out of a run is never created, so a job's `needs` result covers the legs that ran ([ADR 0407](0407-a-pull-request-asks-for-one-macos-job.md)).

## Consequences
- A pull request asks for no macOS runner, so GitHub's limit on macOS runners no longer holds a pull request or sends a batch back.
- A change that breaks only on macOS passes its pull request and fails the run of its merge on `main`; the tag's guard holds a release back until that run is green.
- **Brewery migration:** none: this is CI only.
