# 0541. The Cellarman writes a failing test before code the Gauger's tests do not reach, and runs testChanged before it ends

Date: 2026-12-04 · Status: Accepted · Amends [0482](0482-the-default-brewers-never-run-the-whole-test-suite-or-write-a-key-as-a-literal.md) (the Cellarman's rules: a test of its own first, and a run of `testChanged` before its end) and [0513](0513-foedrum-s-own-testchanged-is-a-script-that-writes-a-tap-report-and-lcov-in-the-checkout-tmp.md) (`scripts/test-changed.ts` prints the changed lines no test ran) · Amended by [0544](0544-an-empty-tap-plan-and-an-empty-lcov-are-a-run-no-test-reached-and-green-and-the-printout-name-its-lines.md)

## Context
Green sends a change back to implement when changed lines run under no test ([ADR 0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md)). Each such gap costs a whole round: implement, fine, green and what follows, and the wait for a check slot.

In Brewery #84 (#1315), 5 of the 11 rounds green sent back were for untested lines. The lines were mostly in code the Cellarman added beyond the Gauger's tests: fallbacks, extra branches, and code from fix rounds. The prompt asked that every changed line run under a test and that the Cellarman run `testChanged`, but not that he write his own test first. In six of #84's implement sessions he ran his test files every time, `testChanged` in two, and read coverage in none. `scripts/test-changed.ts` wrote LCOV and printed no untested line, so even a run of it showed him no gap.

An engine check before his end (a `testChanged` run with coverage, in [ADR 0381](0381-a-brewer-that-writes-code-runs-the-quick-checks-before-its-end-and-is-sent-back-once.md)'s checks) was weighed and left for later: in the 45 green test runs since 2026-12-03 18:25 `testChanged` took 0.6 to 12.7 minutes, median 3.9, which on every implement attempt costs about what the rounds it would save cost.

## Decision
- **A test of his own first.** The Cellarman's prompt asks for a failing test of his own, in a test file the batch added, before any line or branch the Gauger's tests do not reach (a fallback, an extra branch, a fix round's new code), then the code; otherwise he leaves the line out. A test that belongs in an older test file stays a finding for the Gauger.
- **A run of `testChanged` before he ends.** The prompt says to run the `{testChanged}` input after the last code commit and to fix each untested line it names before ending.
- **`scripts/test-changed.ts` prints the changed lines no test ran.** After its run, it reads the LCOV it wrote and `git diff --unified=0` of the working tree against `--base`, and prints each line the change added that no test ran, a branch not taken included, in green's words (`uncoveredReason`, `src/checks/uncovered.ts`): `3 changed lines no test runs: src/a.ts: lines 2–3; src/b.ts: line 5`. Like green, it judges only the lines the LCOV lists as executable, and a changed file the LCOV does not list prints nothing. When nothing is untested it prints nothing more. The exit code is the run's, as before, and green stays the gate. The choice of lines is `untestedChangedLines` in `scripts/test-changed/core.ts`.

The Cellarman's version rises, as its prompt changed.

## Consequences
- A Cellarman that follows the rules adds a test for each line of his own and sees a gap before green does. The rules are words in a prompt, so green still catches a line he leaves.
- The printout takes no test map: it judges every file the LCOV lists, where green judges the code areas of the map's modules. A changed file under a test area that the LCOV lists could be named by the printout and not by green; node's coverage leaves out the test files it runs, so none is expected.
- The printout words the lines as green does, with the same function, so it names the same ranges. It reads the change with the `git diff` options green pins (the prefixes, no external diff or textconv, `--text`) and looks a file up in the LCOV in either case where the file system folds case, as green does, so the clone's git configuration and a test's import case do not leave it silent where green fails.
- The prompt is a default for every Brewery, and only this repository's `testChanged` script prints the untested lines: a Cellarman whose `testChanged` line prints none has nothing to fix from it.
- When the printout cannot read the change or the LCOV (a failed `git diff`, an LCOV that cannot be read for a reason other than that it is missing, or that is there and is not LCOV, such as one cut off partway; an empty LCOV, a run no test reached, prints nothing), it prints one line that says so and keeps the exit code of the run.
- **Existing Brewery:** nothing must change by hand. The prompt is a default, and a Brewery that overrides `cellarman.md` copies the two rules in. `scripts/test-changed.ts` is read from the batch's worktree.
- The measurement the order asks for (green failures on "changed lines no test runs" per batch, before and after, and the time `test-changed.ts` takes with the printout) goes in the pull request.

## Alternatives considered
- **An engine coverage check before the Cellarman's end.** Waits for the measurement: its cost on every implement attempt matches what it saves.
- **Reuse `judgeCoverage`.** It takes the test map's modules, which the script does not read, so a stand-in module would be written to call it; the loop it would reuse is eight lines, and `uncoveredReason` is reused for the wording.
