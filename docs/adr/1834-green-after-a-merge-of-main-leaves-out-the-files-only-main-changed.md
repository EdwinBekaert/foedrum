# 1834. Green after a merge of main leaves out the files only main changed

Date: 2026-12-13 · Status: Accepted · Amends [1477](1477-a-later-green-reads-its-change-from-the-tree-an-earlier-green-passed.md) (a later green's change since the passing green's tree no longer holds the files a merge of main alone changed, when `testChanged` names `{merged}`).

## Context
A green that runs after one that passed reads its change from the tree that green checked (ADR 1477).
When main was merged in after that green, the diff from that tree also holds every file main changed, so green ran the tests main's changes reach, not only the batch's.
On 13 December Brewery batch 325-1's green #6 ran all 998 test files because main's #1824 changed `scripts/affected-tests/core.ts`, which reaches every test (#1834).
It never dropped a test; it cost a whole-suite run after each merge of main that followed a passing green.

## Decision
- **`testChanged` may hold `{merged}`, which a check step replaces with the base of main the checked tip holds**: the base the batch merged last on the line to the step's branch, else where the batch started (`planChecks`, `testChangedLine`, `src/checks/gravity.ts`; the check runner's `run`, `src/checks/check-runner.ts`). Where nothing names it, as in the Gauger's and the Cellarman's `test-changed` input, it is `{base}` itself.
- **Foedrum's own `testChanged` takes it as `--merged <commit>`** (`scripts/test-changed.ts`, `planTestChanged`): from the files changed since `--base` it leaves out each file main changed between the base `--base` holds and `--merged` (`git diff --name-only <base>...<merged>`) that the batch never changed: not by `--base`, against the base of main it holds (absent from `git diff --name-only <merged>...<base>`), and not since, as the working tree holds it as `--merged` has it (absent from `git diff --name-only <merged>`) (`onlyMainChanged`, `affectedByChange`, `scripts/affected-tests.ts`).
- **A file both main and the batch changed stays in**: the tip holds it apart from main's text. So does a file the batch changed or deleted before the passing tree that main changed too, even when the merge resolved it as main's text: the tests that read it last ran the batch's text, so main's is new to them. So does every untracked file.
- **With no merge after the passing tree, or after a green that failed, nothing changes**: `<base>...<merged>` is then empty, since `--merged` is `--base` or a commit `--base` already holds.
- **A change main brought that cannot be read runs every test file, saying why**, as any unread change does.

## Consequences
- Brewery 325-1's shape, a passing green, then a merge of main that changes a file reaching every test, then a batch change to one src file, runs that file's closest tests, not the whole suite.
- A file is left out only when main changed it and the batch's commits never did: it differs from the passing tree only by main's change, and its tip text is main's, which main's own checks ran beside the rest of main.
- A repository whose `testChanged` does not name `{merged}` runs as before.
- The lines the script prints as untested after its run are still read from `--base`, so after a merge they may name lines main added; green's own uncovered-line check reads only the lines the batch added (ADR 1477).
- Foedrum's Brewery adds `--merged {merged}` to its `testChanged` line by hand, in this order: merge this change, update the engine and restart serve, wait until every running batch's branch holds the new `scripts/test-changed/core.ts` (a merge of main into it), then edit `foedrum.jsonc`.
  An engine that does not replace `{merged}` passes it on as text, and a worktree whose branch holds the old script refuses `--merged` as an unknown option; that hits the Gauger's and the Cellarman's `test-changed` runs as well as green, since their line carries `--merged <base>`.

## Alternatives considered
- **The check runner lists the batch's own changed files and passes them.** It needs a third placeholder that carries a file list, which a long change would push past a command line's length on Windows, and every repository's `testChanged` would have to read such a list.
- **The script finds the merges of main on the first-parent line itself.** A merge a brewer made of anything but main would be taken for main's, and its second parent's changes, the batch's own, would drop out.
- **Read the change from the merge commit.** The batch's commits between the passing tree and the merge would drop out, and a green that merges main at its own start has no single commit before which only the batch changed things.
