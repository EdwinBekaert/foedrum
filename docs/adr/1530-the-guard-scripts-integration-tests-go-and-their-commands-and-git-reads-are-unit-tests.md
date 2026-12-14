# 1530. The guard scripts' integration tests go, and their commands and git reads are unit tests

Date: 2026-12-06 · Status: Accepted · Amends [0086](0086-the-test-layer-guard-refuses-integration-tests-that-can-start-the-real-gh.md) (`test/integration/check-test-layers.test.ts` as the test of the guard's command) and [0513](0513-foedrum-s-own-testchanged-is-a-script-that-writes-a-tap-report-and-lcov-in-the-checkout-tmp.md) (`affectedInCheckout` as the reader of the change) · Amended by [1848](1848-the-secret-scan-looks-its-commits-up-through-the-process-runner.md)

## Context
Seven files started the development scripts as node child processes: `check-deps`, `check-adr-numbers`, `check-test-layers`, `secret-scan`, `affected-tests` and `instruction-sizes` in `test/integration/`, and `check-house-yeast-rules`.
`check-test-layers.ts` kept its command in a main block that only a started script reached, and `checkTestsIn` and `changedTestsIn` read the change through `affectedInCheckout`, which bound the real git.
#1419 aims at no test starting an external tool, node as a tool included.

## Decision
- **`runLayerGuard` (`scripts/check-test-layers.ts`) is the guard's command without the process**: it takes the test folder, the two exception lists and a writer, and returns the exit code; the script passes it its own folder, lists and `process.stdout`.
- **`checkTestsFrom` and `changedTestsFrom` take the checkout reader** and replace `affectedInCheckout`; `checkTestsIn(cwd)` (`scripts/check.ts`) and `changedTestsIn(cwd)` (`scripts/test-changed.ts`), which the scripts pass to npm run check's mode and to `planTestChanged`, are `checkTestsFrom` and `changedTestsFrom` on `realCheckout` unless a checkout is given.
- **Three more reads take what they ran through**: `isCommitThrough` (`scripts/secret-scan.ts`) takes the exec, `readIfPresent` (`scripts/instruction-sizes.ts`) is the file read of its command, and `checkCheckoutSessionRules` (`scripts/house-yeast.ts`) is `check-house-yeast-rules`'s command for the scripts folder it is given.
- **The assertions are unit tests**, in process:
  - `check-deps` and `check-adr-numbers`: held by `test/unit/check-deps.test.ts` and `test/unit/check-adr-numbers.test.ts` already;
  - `check-test-layers`: `test/unit/check-test-layers-run.test.ts`;
  - `secret-scan`: `test/unit/secret-scan-commit.test.ts`;
  - `instruction-sizes`: `test/unit/instruction-sizes-shell.test.ts` and `test/unit/instruction-sizes-read.test.ts`;
  - `check-house-yeast-rules`: `test/unit/house-yeast-checkout-rules.test.ts`;
  - `affected-tests`: `test/unit/affected-tests-recorded-git.test.ts`, on git's answers recorded once in `test/fixtures/git/affected-tests/`, which its README says how to record again.
- The seven integration files are deleted.

## Consequences
- No test starts a node for these scripts; `npm run check` still runs the four guards against the real checkout.
- That git drops an ignored file from `ls-files --exclude-standard` is git's behaviour, no longer shown by a test; `readdirSync` of `docs/adr/` in `check-adr-numbers.ts`'s entry is one line no test reaches.
- A change under `test/fixtures/git/affected-tests/` runs every test file (`scripts/affected-tests/core.ts`).
- ADR 0086 and ADR 0513 are not edited; where they name `test/integration/check-test-layers.test.ts` or `affectedInCheckout`, the test is `test/unit/check-test-layers-run.test.ts` and the reader is `checkTestsFrom` and `changedTestsFrom`.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the integration tests and add the unit tests:** the node children would stay for lines of wiring that the unit tests hold.
