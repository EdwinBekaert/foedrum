# Integration tests

`test/integration/` holds two tests, `demo.test.ts` and `demo-ladder.test.ts`, which `npm run test:integration` runs in CI and the nightly run.
They are the only tests that start a real tool ([ADR 1673](../../adr/1673-only-the-demo-s-two-tests-start-a-real-tool.md)).
They run `npm run demo` and `npm run demo -- ladder` as programs, with real git, node and the check steps' own commands (inside the check sandbox outside native Windows) and no gh or claude, the one end-to-end proof ([end-to-end](end-to-end.md)).
No tool boundary keeps an integration test of its own.

Each boundary but the Flight's fairness proof, which a person runs by hand, is tested without the tool, in a unit test:
- the commands a shell builds, as the calls a fake runner or a recording `Spawner` records;
- the tool's answers, recorded once from the real tool as fixtures, which the folder's README, or the fixture file itself (`doctor/answers.json`, `claude-stream/manifest.json`), says how to record again by hand when the tool's output changes.

These tests, and the demo's two, test Foedrum's code against a tool, never whether the tool itself works.
What a tool does with what Foedrum hands it (git honouring an option, claude applying a rule, Windows honouring a Job Object) runs in no test; each record below says which.

## Where each tool boundary is tested

| Boundary | Code | Tested in | Record |
|---|---|---|---|
| The base merge | `src/workspace/base-merge-git.ts` | `test/unit/base-merge-git.test.ts`, on git's output in `test/fixtures/git/base-merge/` | [ADR 0554](../../adr/0554-base-merge-test-ts-goes-and-the-merge-is-tested-on-the-fakes-and-recorded-git-output.md) |
| The testsUnchanged guard | `src/checks/tests-guard.ts` | `test/unit/tests-guard-recorded-git.test.ts` and `step-commits-first-worktree.test.ts`, on git's answers in `test/fixtures/git/tests-guard/` (`test/helpers/recorded-guard-git.ts`); the demo runs it end to end | [ADR 0556](../../adr/0556-the-tests-guard-s-real-git-tests-go-and-it-is-tested-on-recorded-git-output.md) |
| The openPullRequest push | `src/workspace/branch-push-git.ts` | `test/unit/branch-push-recorded-git.test.ts`, on git's answers in `test/fixtures/git/push/` (`test/helpers/recorded-push-git.ts`); what a brewer could plant is met by the options and environment `test/unit/branch-push-git.test.ts` and `brewer-env.test.ts` pin | [ADR 0557](../../adr/0557-the-openpullrequest-push-s-real-git-tests-go-but-the-planted-clone-ones.md), [ADR 1629](../../adr/1629-the-proofs-that-a-brewer-s-planted-git-settings-have-no-effect-run-on-the-options-foedrum-hands-git.md) |
| The attempt worktree manager and `changedPaths` | `src/workspace/attempt-worktrees-git.ts`, `src/workspace/attempt-commits-git.ts` | `test/unit/attempt-worktrees-recorded-git.test.ts`, on git's answers and the files it wrote in `test/fixtures/git/attempt-worktrees/` (`test/helpers/recorded-worktree-git.ts`) | [ADR 1456](../../adr/1456-the-attempt-worktree-clone-and-changed-path-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md) |
| The cleanup scripts | `scripts/worktrees-clean.ts`, `scripts/remove-scratch.ts` | `test/unit/cleanup-recorded-git.test.ts`, on git's answers in `test/fixtures/git/cleanup/` | [ADR 1460](../../adr/1460-the-cleanup-scripts-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md) |
| The state branch | `src/engine/state-branch-git.ts` | `test/unit/state-branch-git.test.ts`, two machines as two replays of git's answers in `test/fixtures/git/state-branch/` | [ADR 1470](../../adr/1470-the-state-branch-real-git-tests-go-and-two-machines-are-two-replays-of-recorded-git-output.md) |
| The shells that read a commit in the clone | `src/workspace/merge-tree-git.ts`, `finding-files-git.ts`, `plan-paths-git.ts`, the house-yeast reads of `src/brewers/attempt-plans.ts` | `test/unit/merge-tree-git.test.ts`, `finding-files-git.test.ts`, `plan-paths-git.test.ts` and `house-yeast-plans.test.ts`, on git's answers in `test/fixtures/git/commit-reads/` | [ADR 1472](../../adr/1472-the-commit-reading-shells-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md) |
| The claude runner's lockfile refresh | the claude runner's git dependencies | `test/unit/claude-runner-lockfile.test.ts`, on git's answers in `test/fixtures/git/lockfile-refresh/` | [ADR 1614](../../adr/1614-the-lockfile-refresh-runs-on-the-fakes-and-git-s-recorded-answers.md) |
| The development scripts' commands (`check-deps`, `check-adr-numbers`, `check-test-layers`, `secret-scan`, `affected-tests`, `instruction-sizes`, `check-house-yeast-rules`) | `scripts/` | in process through the function each script calls, in their unit tests; git's answers to `affected-tests` in `test/fixtures/git/affected-tests/`, read by `test/unit/affected-tests-recorded-git.test.ts` | [ADR 1530](../../adr/1530-the-guard-scripts-integration-tests-go-and-their-commands-and-git-reads-are-unit-tests.md) |
| The test preloads and wrappers (priority, compile cache, refused process starts, `scripts/with-checkout-tmp.ts`) | `scripts/test-preloads.ts` and the files it loads | `test/unit/test-preloads.test.ts`, `below-normal-priority.test.ts`, `compile-cache.test.ts`, `refuse-process-starts.test.ts` and `with-checkout-tmp.test.ts`, in process | [ADR 1486](../../adr/1486-the-test-preloads-and-wrappers-are-tested-in-process-without-a-node-child.md) |
| npm test's budget, spec and outcomes reporters | `scripts/test-budget-reporter.ts`, `spec-reporter.ts`, `test-outcomes-reporter.ts` | `test/unit/test-budget-reporter.test.ts` and `test-outcomes-reporter.test.ts`, on the events `node --test` sent, in `test/fixtures/node-test-events/` | [ADR 1528](../../adr/1528-npm-test-s-reporters-are-tested-on-recorded-node-test-events.md) |
| `node --test`'s TAP, which the check runner reads | `src/checks/` | `test/unit/test-first-driver.test.ts` and `nip-serve-run.test.ts`, on the TAP in `test/fixtures/node-test-tap/` (`test/helpers/node-test-tap.ts`) | [ADR 0550](../../adr/0550-the-test-first-run-through-opendriver-is-a-unit-test-on-the-fakes.md), [ADR 0551](../../adr/0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md) |
| `foedrum doctor`'s facts | `src/cli/doctor-facts.ts` | `test/unit/doctor-facts.test.ts`, on what the tools printed in `test/fixtures/doctor/answers.json` | [ADR 1494](../../adr/1494-doctor-s-facts-are-tested-on-recorded-tool-answers-through-its-exec.md) |
| npm audit, `deps:sync` and the push gate | `scripts/npm-audit.ts`, `scripts/deps-sync.ts`, `scripts/precheck.ts` | `test/unit/npm-audit-shell.test.ts`, `npm-audit-fixtures.test.ts`, `deps-sync-shell.test.ts` and `precheck.test.ts`, on npm's answers in `test/fixtures/npm-audit/` | [ADR 1555](../../adr/1555-the-npm-audit-deps-sync-and-push-gate-real-process-tests-go-and-they-are-tested-on-recorded-answers.md) |
| The check sandbox (bwrap, sandbox-exec, pasta, slirp4netns) | `src/platform/check-sandbox.ts` | `test/unit/check-sandbox.test.ts`, the argument and profile behind each property; the demo's checks run in it end to end | [ADR 1499](../../adr/1499-the-check-sandbox-s-real-sandbox-test-goes-and-its-unit-test-asserts-the-argument-behind-each-property.md) |
| The read guard | `scripts/read-guard.ts` | `test/unit/read-guard.test.ts`, each path through its injected resolver, beside the real links and junctions of `test/unit/real-path.test.ts` | [ADR 1595](../../adr/1595-the-read-guard-s-hook-command-links-and-short-names-are-tested-in-process.md) |
| The process runner | `src/platform/processes.ts`, `executables.ts`, `job-object.ts` | `test/unit/platform-processes.test.ts`, `platform-job-object.test.ts`, `platform-executables.test.ts` and `platform-shell.test.ts`, on a recording `Spawner` (`test/helpers/fake-spawner.ts`) and as plain data | [ADR 1631](../../adr/1631-the-process-runner-s-tree-kills-job-object-helper-and-executable-lookup-are-tested-on-the-spawner.md) |
| The claude runner | `src/brewers/claude-runner.ts` and the files it uses | `test/unit/claude-runner.test.ts`, `claude-runner-send-back.test.ts`, `claude-command.test.ts`, `claude-init.test.ts` and `attempt-settings.test.ts`, on claude's streams in `test/fixtures/claude-stream/` | [ADR 1618](../../adr/1618-the-claude-runner-s-real-claude-tests-run-on-the-fakes.md) |
| The GitHub client's gh transport | `src/github/client.ts` | `test/unit/github-client-recorded.test.ts`, on what gh printed in `test/fixtures/gh/client/` (`test/helpers/recorded-gh.ts`) | [ADR 1620](../../adr/1620-the-github-client-s-gh-transport-is-tested-on-recorded-gh-output.md) |
| A one-step brew through `openDriver` and the attempt plans | `src/brewers/attempt-plans.ts` | `test/unit/attempt-plans.test.ts`, on the fake brewer runner in `fakeWorktrees` | [ADR 1583](../../adr/1583-the-one-step-brew-through-the-attempt-plans-runs-on-the-fakes.md) |
| `foedrum serve` brewing one step end to end | `src/cli/serve.ts` | `test/unit/serve-one-step.test.ts`, through `runServe` on `fakeGitHubApi`, the fake brewer runner and `fakeWorktrees` | [ADR 1644](../../adr/1644-the-serve-end-to-end-test-runs-on-the-fakes-and-no-test-starts-the-real-gh.md) |
| The Flight's fairness proof | `tasting-room/` | no test: a person runs an order's hidden tests by hand when it is added or changed, as `tasting-room/README.md` says | [ADR 1529](../../adr/1529-no-test-runs-the-flight-s-hidden-tests-and-the-fairness-proof-is-run-by-hand.md) |

No test starts the real `gh` ([ADR 1644](../../adr/1644-the-serve-end-to-end-test-runs-on-the-fakes-and-no-test-starts-the-real-gh.md)), and none may reach github.com ([ADR 0073](../../adr/0073-github-only-through-gh-s-own-login.md)).
No test starts the real `claude`, and CI installs none ([ADR 1669](../../adr/1669-no-test-opts-in-to-the-real-claude-and-ci-installs-none.md)).

`npm run check` refuses a test under `test/integration/` or `test/helpers/` that can start the real `gh` ([ADR 0086](../../adr/0086-the-test-layer-guard-refuses-integration-tests-that-can-start-the-real-gh.md), [ADR 0362](../../adr/0362-the-canned-gh-answers-take-their-runner-and-the-cli-tests-that-start-nothing-are-unit-tests.md)):
- `cliFromCheckout`, `doctorFromCheckout` and `serveFromCheckout` take the runner they start gh through;
- the CLI tests are unit tests, with `cannedGhLogin` from `test/helpers/canned-gh.ts` over a runner that starts nothing.

To run one demo test, as a change to the code it covers asks:

```
node scripts/with-checkout-tmp.ts --import ./scripts/lower-priority.ts --test test/integration/demo.test.ts
```
