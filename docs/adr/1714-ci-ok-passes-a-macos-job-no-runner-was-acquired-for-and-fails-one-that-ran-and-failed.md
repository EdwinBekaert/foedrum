# 1714. `ci-ok` passes a macOS job no runner was acquired for and fails one that ran and failed

Date: 2026-12-09 · Status: Accepted · Amends [0119](0119-npm-audit-runs-once-per-ci-run-with-one-retry-on-an-outage.md), [0377](0377-the-package-ships-the-javascript-tsc-emits-and-ci-starts-the-installed-tarball.md) and [0391](0391-contributors-sign-a-cla-licence-grant-in-a-signatures-file-and-ci-checks-the-pull-request-s-author.md) (the jobs `ci-ok` needs and when each must succeed), and [0407](0407-a-pull-request-asks-for-one-macos-job.md) and [0510](0510-a-pull-request-asks-for-no-macos-job.md) (`ci-ok` does not change)

## Context
On 2026-12-09, 9 of 13 red CI runs on `main` were macOS runners that never started ("job was not acquired by Runner … capacity constraints"): `check (macos-latest)` or `package (macos-latest)` was cancelled with no step run and `ci-ok` failed, while every leg that ran passed.
[ADR 0510](0510-a-pull-request-asks-for-no-macos-job.md) took macOS off the pull request; a push to `main`, the nightly run and a run by hand still ask for it, and the tag's guard waits for a green `ci-ok` there.
`ci-ok` sees one `result` for the whole matrix of `check` and one for `package`, so it cannot tell a leg no runner took from a leg that ran and failed.

## Decision
- **A macOS leg that no runner took does not block `ci-ok`.** It is a leg of `check` or of `package` whose name has `(macos-…)`, whose conclusion is `cancelled` in the run's job list and whose check-run annotations hold a message that starts with "The job was not acquired by Runner". The annotations are the evidence because they say why a job was cancelled: no runner was acquired, a person cancelled it while it waited, or it ran into its timeout. `ci-ok` prints a `::warning::` line for each leg it let through, so the run's summary shows it.
- **Everything else still fails `ci-ok`:** a macOS leg that ran and failed; a macOS leg a runner took and that was then cancelled (a timeout); a Linux or Windows leg that got no runner; any leg of the same job that failed beside a lost macOS leg; a failed or cancelled `audit`; a missing or skipped CLA check on a pull request. A `check` or `package` result that is not `success` and that no leg of the run explains fails too.
- **A script decides, not the workflow's shell.** `scripts/ci-ok.ts` reads the results of the needed jobs and the event from the environment, and the run's job list from the code host's jobs endpoint only when `check` or `package` is not `success`, and the annotations of each cancelled macOS leg from the check-runs endpoint, so a green run asks for nothing; the decision is `scripts/ci-ok/core.ts`, on plain data. A job list or an annotations answer that cannot be read fails `ci-ok`.
- **The `ci-ok` job fetches `scripts/` and runs it with Node 24** from the runner's tool cache. Its token reads the run (`actions: read`), the check runs' annotations (`checks: read`) and the contents (`contents: read`), nothing more.
- **No retry.** The order allowed one; the rule above needs no rerun and no second ask of the pool [ADR 0407](0407-a-pull-request-asks-for-one-macos-job.md) found limited.

## Consequences
- A run in which only macOS runners were never acquired ends with `ci-ok` green; a run in which a macOS leg fails a test ends red.
- A macOS leg that never started has not tested the commit: a macOS-only break in a change whose macOS legs were all lost reaches `main` and the tag's guard unseen until a later run. The output names the leg that was let through.
- The job list and the annotations are read with the job's own token, so `ci-ok` needs both endpoints to answer; a failed read turns a run with a lost macOS leg red, as it was before.
- The sentence is the host's wording, which this ADR did not see recorded; if the host changes it, a lost macOS leg fails `ci-ok` again (the safe side) until the sentence in `scripts/ci-ok/core.ts` is changed.
- **Brewery migration:** none: this is CI only.

## Alternatives considered
- **Retry the macOS job once:** a retry asks the same limited pool again and a job that is retried is no longer the job `needs` reports; [ADR 0407](0407-a-pull-request-asks-for-one-macos-job.md) rejected it.
- **Treat any cancelled macOS job as not blocking:** a macOS leg a runner took and that timed out is a real failure.
- **The job's own `runner_id` as the evidence:** it does not say why a job that has no runner was cancelled, so a job cancelled by hand while it waited would pass as well.
- **Shell in the workflow:** the legs' states live in the job list, and a script has the tests the workflow's YAML cannot.
