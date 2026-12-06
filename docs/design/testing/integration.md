# Integration tests

Integration tests (`test/integration/`, `npm run test:integration`, CI and nightly) are a few per tool boundary.
They run the real git, npm or shell to prove the thin shells and the captured fixtures still match the real tools.
The base merge's shell (`src/workspace/base-merge-git.ts`) is the exception: no test runs it against a real git, and its fixtures, git's output recorded once in `test/fixtures/git/base-merge/`, are recorded again by hand when git's output changes ([ADR 0554](../../adr/0554-base-merge-test-ts-goes-and-the-merge-is-tested-on-the-fakes-and-recorded-git-output.md)).
The testsUnchanged guard (`src/checks/tests-guard.ts`) is another: no test of its own runs it against a real git (the demo runs it end to end, [end-to-end](end-to-end.md)), and git's answers to it, recorded once in `test/fixtures/git/tests-guard/`, are recorded again by hand the same way ([ADR 0556](../../adr/0556-the-tests-guard-s-real-git-tests-go-and-it-is-tested-on-recorded-git-output.md)).
The openPullRequest push's own tests against a real git (`src/workspace/branch-push-git.ts`) are the planted-clone ones in `test/integration/pull-request-push.test.ts`, past what a brewer could plant in the clone, beside the runs that push end to end; git's answers to it on a clean clone, recorded once in `test/fixtures/git/push/`, are recorded again by hand the same way ([ADR 0557](../../adr/0557-the-openpullrequest-push-s-real-git-tests-go-but-the-planted-clone-ones.md)).
The attempt worktree manager (`src/workspace/attempt-worktrees-git.ts`) and `changedPaths` (`src/workspace/attempt-commits-git.ts`) are others: no test runs them against a real git, and git's answers to them, with the worktree files git wrote and removed, recorded once in `test/fixtures/git/attempt-worktrees/`, are recorded again by hand the same way ([ADR 1456](../../adr/1456-the-attempt-worktree-clone-and-changed-path-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md)).
The cleanup scripts' shells (`scripts/worktrees-clean.ts`, `scripts/remove-scratch.ts`) are others: no test runs them against a real git, and git's answers to them, with the worktree files git wrote and removed, recorded once in `test/fixtures/git/cleanup/`, are recorded again by hand the same way ([ADR 1460](../../adr/1460-the-cleanup-scripts-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md)).
The state branch's shell (`src/engine/state-branch-git.ts`) is another: no test runs it against a real git, and git's answers to it on two machines sharing one origin, with the state worktree files git wrote and removed, recorded once in `test/fixtures/git/state-branch/`, are recorded again by hand the same way ([ADR 1470](../../adr/1470-the-state-branch-real-git-tests-go-and-two-machines-are-two-replays-of-recorded-git-output.md)).
The shells that read a commit in the clone without checking it out there (the merge tree, the merged and scratch trees and the branch commit in `src/workspace/merge-tree-git.ts`, `src/workspace/finding-files-git.ts`, `src/workspace/plan-paths-git.ts`, and the house-yeast reads of `src/brewers/attempt-plans.ts`) are others: no test runs them against a real git, and git's answers to them, with the files a scratch tree's checkout wrote, recorded once in `test/fixtures/git/commit-reads/`, are recorded again by hand the same way ([ADR 1472](../../adr/1472-the-commit-reading-shells-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md)).
The test preloads' priority lowering, compile cache and refusal of process starts, `scripts/with-checkout-tmp.ts` and the real spawner's start below normal priority are others: no test starts a node to check them, and what each sets is tested in process through the functions they export ([ADR 1486](../../adr/1486-the-test-preloads-and-wrappers-are-tested-in-process-without-a-node-child.md)).
npm test's budget, spec and outcomes reporters are others: no test runs them under the real runner, and the events `node --test` sent them, with the preload's CPU time, recorded once in `test/fixtures/node-test-events/`, are recorded again by hand the same way ([ADR 1528](../../adr/1528-npm-test-s-reporters-are-tested-on-recorded-node-test-events.md)).
`foedrum doctor`'s shell (`src/cli/doctor-facts.ts`) is another: no test runs it against stub tools or a real git, and what the tools printed for its calls, recorded once in `test/fixtures/doctor/answers.json`, which says how, answers its injected `exec` in `test/unit/doctor-facts.test.ts` ([ADR 1494](../../adr/1494-doctor-s-facts-are-tested-on-recorded-tool-answers-through-its-exec.md)).
The check sandbox (`src/platform/check-sandbox.ts`) is another: no test of its own starts bwrap, sandbox-exec, pasta or slirp4netns (the demo's checks run in the sandbox end to end, [end-to-end](end-to-end.md)), and `test/unit/check-sandbox.test.ts` asserts the arguments and the profile behind each property of the sandbox ([ADR 1499](../../adr/1499-the-check-sandbox-s-real-sandbox-test-goes-and-its-unit-test-asserts-the-argument-behind-each-property.md)).
The Flight's fairness proof is another: no test starts a node to run a tasting-room order's hidden tests, and a person runs them by hand when an order is added or changed, as `tasting-room/README.md` says ([ADR 1529](../../adr/1529-no-test-runs-the-flight-s-hidden-tests-and-the-fairness-proof-is-run-by-hand.md)).

They test Foedrum's code against a tool, never whether the tool itself works:
- the real `gh` runs only against a local fake GitHub, never github.com ([ADR 0073](../../adr/0073-github-only-through-gh-s-own-login.md));
- the tests against the real `claude` run only with `FOEDRUM_REAL_CLAUDE=1` ([ADR 0057](../../adr/0057-real-claude-tests-are-opt-in-and-claude-proofs-leave-the-suite.md)).

CI's `real-claude` job sets it with a `claude` pinned in `ci/claude/` ([ADR 0399](../../adr/0399-ci-runs-the-tests-against-the-installed-claude-with-a-claude-pinned-in-a-lockfile-of-its-own.md), [ADR 0407](../../adr/0407-a-pull-request-asks-for-one-macos-job.md)):
- in the nightly run, every such test on every leg;
- on a push to `main`, every such test on macOS only;
- on a pull request, the ones its change reaches, on Linux and Windows only (`scripts/affected-tests.ts --real-claude`).

`npm run check` refuses an integration test that can start the real `gh` ([ADR 0086](../../adr/0086-the-test-layer-guard-refuses-integration-tests-that-can-start-the-real-gh.md), [ADR 0362](../../adr/0362-the-canned-gh-answers-take-their-runner-and-the-cli-tests-that-start-nothing-are-unit-tests.md)):
- `cliFromCheckout`, `doctorFromCheckout` and `serveFromCheckout` take the runner they start gh through;
- in an integration test, that is `cannedGhLogin(execProcess)` from `test/helpers/canned-gh.ts`;
- the CLI tests that start no process are unit tests, with `cannedGhLogin` over a runner that starts nothing.

To run one file, as a change to the code it covers asks:

```
node scripts/with-checkout-tmp.ts --import ./scripts/lower-priority.ts --test test/integration/<file>.test.ts
```
