# 1818. A merged-tree check runs no coverage, and a draft pull request waits for ready before its whole-suite run

Date: 2026-12-12 · Status: Accepted · Amends [0203](0203-an-open-pull-request-s-checks-run-on-its-merged-tree-when-its-base-moves.md) (what the merged-tree run runs and when it is handed on), [0242](0242-a-repository-can-name-a-fast-local-test-and-its-pull-request-checks-are-the-full-gate.md) (the merged tree's checks run `test` unless the repository names `testMerged`) and [0350](0350-a-brewed-pull-request-is-a-draft-until-its-merge-brief-and-the-next-line-follows-the-brief.md) (a pull request a person holds as a draft stays one)

## Context
Each intake pass that sees a base move merge-trees every open pull request, and a clean merge gets a whole-suite check of the merged tree (ADR 0203).
That check runs the repository's `test` line, and for Foedrum's own repository that line measures coverage with an LCOV reporter.
Nothing reads that coverage: the merged-tree run (`checkTree`) reads the test report only, and the uncovered-line check runs in a check step's own attempt.
Measured on 12 December on the maintainer's laptop: the whole `test` line took 805 s with coverage and 239 s without (2,785 against 1,789 CPU-seconds).
A pull request held until a milestone closes got 6 whole-suite runs that day, 10 to 17 minutes each and about 75 minutes of a check slot, and one of them overlapped and slowed another batch's green.

## Decision
- **A repository may name `checks.testMerged`, the test line its merged-tree run runs in place of `test`**, as a command or one per platform; with none, the run runs `test` as written.
  A check step's own run keeps `test`, coverage included, so its uncovered-line check still reads it.
  A `testMerged` needs a `test` check, as `testChanged` and `testFiles` do.
- **A draft pull request gets the merge-tree conflict test on every move of its base and no whole-suite check until it is marked ready.**
  Only a draft a person holds waits: the pass reads the pull request's draft state for a clean merge of a batch with checks to run when the marks of its merge briefs say a person holds it, and a draft's clean merge is then neither handed on nor recorded, so the first pass that finds it ready hands on the run for the tip it then merges.
  A conflict of a draft is recorded and posted as before.
  A draft state that cannot be read hands nothing on and records nothing, and the pass says so; the next pass reads it again.
- **A draft Foedrum made is handed on.**
  A draft Foedrum opened, or turned back into a draft after it made it ready (while the latest check of its head found a conflict or a failed run, for one), is its own: only a new run can clear it, so its clean merge is handed on, and the pass does not read its draft state.
  The marks of the ledger say whose a draft is: it is a person's when a draft mark of any brief found it a draft already (`held`), or when the latest brief has more marks to ready than to a draft (`personsDraft`).
- **A pull request a person made a draft stays a draft.**
  When Foedrum is to turn a pull request back into a draft and finds it a draft already, with no mark of its own started, it records the mark as `held`, without turning it, and no later merge brief marks that pull request ready.
  Its merge brief still posts.
  A mark whose turn landed and was not recorded is found by the same value that started it, and is recorded as Foedrum's own.

## Consequences
- A held pull request that a person marks as a draft stops costing whole-suite runs, while a conflict with its base is still found and posted.
- Marking it ready runs one whole-suite check, for the tip of the base at that pass.
- A repository's own coverage still runs in its pull request's CI and in a check step's attempt; only the merged-tree run leaves it out.
- A draft a person holds costs one merge-tree and one read of the pull request on GitHub per pass, since the tip it held is never recorded.
- A serve process that ends between a turn into a draft and its record cannot tell it from a person's draft on its next start: the pull request is then held.
- Existing Brewery: nothing to change; a repository sets `testMerged` in `foedrum.jsonc` to drop the flags.
