# Fining

**The Finer** simplifies a batch's change and commits it, before the checks and the reviews read it ([ADR 0166](../../adr/0166-the-finer-simplifies-a-batch-s-change-before-green.md)); in brewing, fining clears the haze before the beer is served.
The default one is `defaults/brewers/finer-fine.md`, which Pint's and Deep-brew's `fine` steps run on `standard`, a brewer that produces commits with `git.commit` and the guards `requiresOutDoc`, `requiresCommits` and `testsUnchanged`.
Its `## What to look for` lists duplication (in the change, and against code the repository already has), dead code, needless indirection and over-general code; it applies the smaller form that does exactly what the code does now.
Its `## What you may change` keeps it to files the change already touches, away from the lines the red step added to test files and from the test files the batch's base holds (the `testsUnchanged` guard holds them, [ADR 0358](../../adr/0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md)), from `package.json`, the lockfile, `.npmrc`, CI, hooks and settings, and from error messages, output formats and public interfaces.
It runs the repository's format, lint, typecheck and the tests that cover what it changed before it commits.
A brewer whose out doc schema is `fining` gets the input `change`, as a Taster that reviews a diff does ([tasting](tasting.md)).
Its out doc adds `changes`, at most 50 of `{ file, line, why }` with `line` optional, or `unchanged`, one line of why there was nothing to simplify: a `done` has exactly one of them.
Beside either it may add `testFindings`, at most 50 of the same shape: the defects of tests it found and may not change, each filed as a Brewery issue once the pull request merges ([tasting](tasting.md), [ADR 2025a](../../adr/2025a-the-finer-reports-test-findings-and-the-tests-guard-hands-over-only-along-a-findings-route-to-the-gauger.md)).
A `done` with `unchanged` and no commit succeeds; with `unchanged` and commits it fails and is tried again; with `changes` and no commit it is the divergence every brewer that produces commits gets ([how a brewer runs](how-a-brewer-runs.md)).
The status comment lists the changes of each `fining` step whose latest attempt succeeded in a **Simplifications** section, ten per step and a count of the rest, or `nothing to simplify: <why>` ([GitHub](../humans/github.md)); the pull request's body lists none of them ([openPullRequest](open-pull-request.md)).
Pint runs it as `fine`, between `implement` and `green`; a failing green still goes back to `implement`, and the Finer then runs again on the fixed change.
A Finer that commits nothing skips the green after it when green already passed on that same commit (its latest attempt succeeded on the commit the Finer started at, or on the merge of the base it made at its start); a green that has not run on it, failed on it, or passed on another commit runs as before ([ADR 0514](../../adr/0514-a-round-that-commits-nothing-skips-the-steps-that-already-checked-its-tree.md)).
`/brew-review` stage 2 reads the same two sections and proposes patches instead of committing.

## The polish

The Finer has a second file, as the Maltster has: `defaults/brewers/finer-polish.md`, which Dry-hop's `polish` step runs on `strong` at `moderate` effort ([ADR 1510](../../adr/1510-dry-hop-polishes-an-order-that-keeps-what-the-code-does.md)).
It does the order itself, an order that keeps what the code does: it moves, rewrites, shares or deletes tests, their helpers and fixtures, older test files included, and rewrites comments and docs; it changes no behaviour, error message, output format or public interface.
It gets the input `change` as the fine does, the batch's whole change so far, so on a round back its out doc lists the changes and removed checks of every round, since the reviews read only its latest out doc.
It has the guards `requiresOutDoc` and `requiresCommits` and checks before it ends, as the fine does, but no `testsUnchanged` guard, and Dry-hop has no red proof whose tests it would keep.
An order with nothing to do is not done: it ends `blocked`.
A round back from the Tasters it answers as Cellarman does, with a disposition for each finding, and a round that dismisses every finding needs no commit ([how a brewer runs](how-a-brewer-runs.md)).
Its out doc schema is `polishing`: `changes`, at least one and at most 100 of `{ file, line, why, removed }`, `removed` marking a change that took away a check, by deleting a test or by rewriting one, and `removed`, at most 100 of `{ check, heldBy, why }`, each check it took away with the test that holds it now; a `done` with a change marked `removed` and no such row is refused.
Every Taster reads that out doc as the input `polish` (`step:polish`), which a recipe with no `polish` step leaves out; the test-design lens checks each removed check against its holder.
No engine guard compares the table with the files the attempt deleted: the test-design Taster reads both.
In a recipe without a Cellarman the polish also writes the pull request's sections, `howItWorks`, `seeIt` and `beforeAfter`, with the Cellarman's limits, and reads its earlier attempts' sections as the input `earlierSections`; the pull request shows them, and its `removed` rows under `## Removed checks` ([open pull request](open-pull-request.md), [ADR 1564](../../adr/1564-a-dry-hop-pull-request-shows-the-polish-s-sections-and-removed-checks.md)).
