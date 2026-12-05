# 1380. `npm run check` fails while the session rule files are not current

Date: 2026-12-05 · Status: Accepted · Amends [0271](0271-foedrum-s-own-sessions-load-the-house-yeast-rules-as-generated-path-scoped-rule-files.md) (what notices a stale session rule file) and [0249](0249-the-push-gate-runs-no-tests.md) (what the push gate still runs)

## Context
The session rule files under `.claude/rules/house-yeast/` are generated from the rules in `.foedrum/house-yeast/` by `npm run house-yeast:rules` (ADR 0271).
Only a unit test checked that the committed files were current, and the push gate runs no tests (ADR 0249).
A rule changed without regenerating its file passed the gate and failed in CI: on 2026-12-03, pull request #1352 needed a third commit that only regenerated the files.

## Decision
- `scripts/check-house-yeast-rules.ts` is a step of `npm run check`, the last one, so it runs in the push gate's `--no-tests` run too.
  It fails with `the session rule files are not current: run npm run house-yeast:rules and commit .claude/rules/house-yeast/`, and writes nothing.
  While a rule file is invalid it fails with the generator's own line, since running the command would refuse.
- `checkSessionRules` and `regenerateSessionRules` in `scripts/house-yeast.ts` both start from one function that reads the rules and computes the files, their folder and the names now in it, so the step and the command cannot drift.
  The step is current when the committed folder holds exactly the files the rules make, each with the same text.
- The step runs on every check, not only when a change touches the rules: it reads the rule files and the committed folder, and the unit test that does the same compare (`matches the committed files in .claude/rules/house-yeast/`) ran in about 0.2 seconds on this checkout, under the half second the order set.
- The unit test stays as the CI net, and the new test files pin the step.

## Consequences
- A stale session rule file fails the gate before the push, naming the command.
- Every `npm run check` reads about 70 rule files and 30 generated ones more.
- ADR 0271's sentence that a test fails until the files are regenerated is still true, and the step now fails first.

## Alternatives considered
- **Run the step only when the change touches `.foedrum/house-yeast/` or `.claude/rules/house-yeast/`:** needs the change's file list in the step for a compare that costs a fifth of a second.
- **Replace the CI test with the step:** the test also runs where `npm run check -- --all` does not, and costs nothing to keep.
