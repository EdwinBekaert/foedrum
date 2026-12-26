# Testing strategy

Stability is proven, not claimed.

| Page | What it covers |
|---|---|
| [Unit tests](unit.md) | No processes, the CPU-time budget |
| [Integration tests](integration.md) | The demo's two tests, the only ones that start a real tool, and where each tool boundary is tested instead |
| [Fake brewer runner](fake-runner.md) | Scripted brewer behaviours |
| [Property tests](property.md) | Invariants I1–I6 on generated scenarios |
| [Chaos tests](chaos.md) | The real driver, killed at random points |
| [End-to-end tests](end-to-end.md) | The demo, the one end-to-end proof; browser tests not yet |

No test of any layer holds the wall clock to a limit, since load from other sessions stretches it (only a lower bound may read it, [ADR 0075](../../adr/0075-only-a-lower-bound-reads-the-wall-clock-and-doctor-runs-against-stub-tools.md)).
Instead ([ADR 0070](../../adr/0070-tests-never-hold-the-wall-clock-to-a-limit.md)):
- deadlines and timers are injected and driven by the test;
- "at once" is proven by an order of events;
- a wait for an end is only guarded against a hang;
- a performance property is measured in CPU time.

## Which tests run when

Each test runs at the stage where it pays ([ADR 0241](../../adr/0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md)).

```mermaid
flowchart LR
  W["While writing: the files the change reaches"] -->|"git push"| G["The push gate: no tests"]
  G --> PR["A pull request: unit, property, chaos and integration tests, 3 systems"]
  PR -->|"merge"| M["A push to main"]
  M -->|"tag v*"| R["A release"]
  S["A schedule, 03:17 UTC"] --> N["The nightly run: 1,000 seeds"]
```

- **While writing** (`scripts/check.ts`, `scripts/affected-tests.ts`, `scripts/test-changed.ts`):
  - a red or green step runs the test files it changes with `node --test`, in Foedrum's own Brewery with `node scripts/test-changed.ts --base <commit>`, which runs the test files closest to the change since the commit (the batch's own, those whose own imports name a changed file, through helpers from a changed helper, and the whole chain of a changed code file no test imports itself) and writes a TAP report and LCOV to `.foedrum/tmp`, while the pull request's CI runs every test ([ADR 0540](../../adr/0540-green-runs-the-tests-closest-to-the-change-and-the-pull-request-s-ci-stays-the-full-gate.md));
  - the aim is that a unit, property or chaos test imports each `src/` file itself, so green's closest tests always include one; `node scripts/affected-tests.ts --untested` lists the `src/` files that none does, the files green runs the whole chain for, and `src/cli/main.ts` is the one exception, which the test-layer guard keeps out of the tests that import it, so only a fixture string names it ([ADR 1385a](../../adr/1385a-a-lister-prints-the-src-files-no-unit-property-or-chaos-test-imports.md));
  - `npm run check` runs the typecheck, the lint, the guards (one of them refuses two records in `docs/adr/` with one number, another a session rule file that is not current, another a line in `docs/design/` with more than one sentence, [ADR 1403](../../adr/1403-npm-run-check-refuses-a-line-in-docs-design-with-more-than-one-sentence.md), another a ring of modules in `src/` that load each other, [ADR 1861](../../adr/1861-npm-run-check-refuses-a-ring-of-imports-that-load-code-in-src.md), another an ADR name in a code comment or in the text of `src/` and `defaults/`, [ADR 1947](../../adr/1947-command-replies-and-status-name-only-the-agent-and-the-text-foedrum-outputs-names-no-adr.md); green runs the repository's configured checks, not `npm run check`, so it does not run the ADR number guard, [ADR 0546](../../adr/0546-npm-run-check-refuses-two-adr-records-with-one-number.md)) and the unit, property and chaos test files the change reaches, without coverage.
  - Two of those unit tests are reached by a change under `docs/adr/`, in green too: `test/unit/adr-folder.test.ts` fails on a record the ADR index refuses, and `test/unit/adr-folder-names.test.ts` on a Markdown file other than `README.md` whose name is no record's, which the index would skip, while the README table and back links may lag until a milestone closes ([ADR 2082](../../adr/2082-a-unit-test-reads-every-decision-record-through-the-adr-index.md)).
- **The push gate** (`.claude/settings.json`, `scripts/precheck.ts`): before a `git push` in a Claude Code session, `npm run check -- --no-tests`, every step but the tests ([ADR 0249](../../adr/0249-the-push-gate-runs-no-tests.md)), so also the guard that fails while `.claude/rules/house-yeast/` is not what `npm run house-yeast:rules` writes, naming that command ([ADR 1380](../../adr/1380-npm-run-check-fails-while-the-session-rule-files-are-not-current.md)).
- **A pull request** (`.github/workflows/ci.yml`, `package.yml`, `release.yml`):
  - on Linux and Windows ([ADR 0510](../../adr/0510-a-pull-request-asks-for-no-macos-job.md)): `npm run check -- --all` (every unit, property and chaos file, with coverage and its thresholds), `npm run test:integration` and `npm audit signatures`;
  - on Linux only: the dependency guard with publish dates, the property tests with 500 seeds and the chaos tests with 200 runs;
  - on Linux and Windows: the package built, installed and started;
  - once: `npm audit --omit=dev` and the CLA check;
  - a pull request that changes `release.yml` or `package.yml` also runs the release as a dry run.
- **A push to `main`** (`.github/workflows/ci.yml`, [ADR 0407](../../adr/0407-a-pull-request-asks-for-one-macos-job.md)):
  - the same platform checks, extra seeds, dependency guard and audit as a pull request, with no CLA check and no release dry run;
  - the package on all three systems;
  - once `ci-ok` passed, the job `keep-package` keeps the Linux package of that commit for 90 days ([ADR 2316a](../../adr/2316a-ci-keeps-the-package-of-a-commit-of-main-and-an-installed-package-says-how-far-it-is-behind.md), [delivery](../delivery.md#the-kept-package-of-a-commit-of-main)).
- **The nightly run, 03:17 UTC** (`.github/workflows/ci.yml`): as a push to `main`, but it keeps no package, with the property and chaos tests at 1,000 each on every leg, and every unit file in a process of its own under its [CPU-time budget](unit.md#the-cpu-time-budget).
- **A release** (`.github/workflows/release.yml`, [ADR 0388](../../adr/0388-a-tag-on-a-green-main-publishes-through-trusted-publishing-and-a-dry-run-proves-the-rest.md)): a tag `v*` on a merge commit of `main` whose CI run passed; the package built, installed and started on all three systems, then published.

`ci-ok`, the one required check, passes only when the platform checks, the package and the audit passed, and on a pull request the CLA check; a macOS leg that was cancelled because no runner was acquired does not block it, and a macOS leg that ran and failed does ([ADR 1714](../../adr/1714-ci-ok-passes-a-macos-job-no-runner-was-acquired-for-and-fails-one-that-ran-and-failed.md)).

To run the same steps by hand:

```
node --test test/unit/fold.test.ts
npm run check
npm run check -- --no-tests
npm run check -- --all
npm run test:integration
```

- **Cross-platform:** the unit, property, chaos and integration tests run on Windows, macOS and Linux on every push to `main`.
  A pull request leaves out macOS, which the push to `main` runs ([ADR 0407](../../adr/0407-a-pull-request-asks-for-one-macos-job.md), [ADR 0510](../../adr/0510-a-pull-request-asks-for-no-macos-job.md), [cross-platform rules](../platform/cross-platform.md)).
- **Coverage:** `npm test` fails below 90% of lines, 85% of branches and 90% of functions (its script in `package.json`).
  CI holds the merged coverage of `npm run check -- --all` to the same thresholds on every leg ([ADR 1715](../../adr/1715-the-check-runs-the-unit-tests-in-shards-and-the-nightly-run-holds-the-per-file-budget.md)).
- **Compile cache:** a test process that collects no coverage runs with Node's compile cache in the checkout's `.foedrum/compile-cache`, turned on by the preloads of `npm test` and `npm run test:integration` (`scripts/compile-cache.ts`, [ADR 0521](../../adr/0521-a-test-process-that-collects-no-coverage-runs-with-node-s-compile-cache.md)).
  A process that collects coverage keeps it off, since code read back from the cache gives V8 coverage with fewer branches.
- **Evaluations** ([evaluation](../evaluation.md)) measure agent quality, separately from correctness tests.
  Among them, the planted-defect samples in `tasting-room/lenses/` check the review skill and a lens after its prompt changes.
  No test runs them: a person compares the run with the sample's table of expected findings.

Foedrum's own code is written test-first, with the red commit before the implementation commit ([ADR 0017](../../adr/0017-test-first-recipes-and-tasting-lenses.md)).
Every pull request but one of plain documentation goes through a review skill that applies the same red proof, lenses and mutation check Foedrum ships.

Browser testing *in target repositories* is a recipe concern, not a Foedrum test:
- a gravity reading can run the repository's own end-to-end suite (`"check": ["test", "npx playwright test"]`);
- a verification brewer, the [Lab tech](../recipes/defaults.md), can use a browser tool to exercise a UI change; its screenshots and video go to the Brewery's `foedrum/proof` branch, which the merge brief links (M5), [ADR 1879](../../adr/1879-the-lab-tech-proves-a-change-with-screenshots-and-video-on-a-proof-branch.md).
