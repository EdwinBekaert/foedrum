# node --test TAP, recorded once

What `node --test --test-reporter=tap --test-reporter-destination=report.tap` wrote, run by hand once with Node v24.20.0 in a folder holding `add.test.mjs` and `add.mjs` as `test/unit/test-first-driver.test.ts` commits them ([ADR 0550](../../../docs/adr/0550-the-test-first-run-through-opendriver-is-a-unit-test-on-the-fakes.md)).
The recording's folder is written as `/work/app/`; the test puts the worktree's folder in its place.

- `load-error.tap`: the one test, and an `add.mjs` that does not export `add` (exit code 1).
- `stub-one.tap`: the one test, and a stub that throws `not implemented` (exit code 1).
- `stub-two.tap`: both tests, and the stub (exit code 1).
- `green.tap`: both tests, and the implementation (exit code 0).

To record them again, write those files into a folder under `.foedrum/tmp/`, run the command there, and copy `report.tap` here with the folder replaced.
