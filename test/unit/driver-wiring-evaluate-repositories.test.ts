// The batch of an evaluation issue in a Brewery of several repositories: once a person says
// `evaluate` to the stop of a mixed change, the evaluation issue is a Brewery issue with no
// repository of its own, and its batch must write in the repository the text came from, or its first
// step, which writes, is refused. The driver wiring over a fake GitHub, fake worktrees and a fake
// git; the issue's batch is ordered and routed as the intake does for an issue of its label. No
// process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type Opened, wireDriver } from '../../src/cli/driver-wiring.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import type { Git } from '../../src/workspace/git.ts';
import { repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { decomposedCommand } from '../helpers/decomposed.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewer, config, local, recipe, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { CORRECTNESS } from '../helpers/text-comparison.ts';

const CODE = 'src/engine/route.ts';
const BREWERY = 'acme/brewery';
const WEB = 'acme/web';
const API = 'acme/api';
/** The batch whose change holds text and code: a sub-order of the Brewery, built in the last repository. */
const ORIGIN = '13-1';

/** The recipe split-batch as a Brewery of several repositories meets it: its first step writes. */
const splitBatch = recipeText(
  'split-batch',
  [
    brewerStep('write', 'cellarman', { model: 'light', effort: 'small' }),
    { action: 'openPullRequest' },
  ],
  { testFirst: false },
);

describe('wireDriver with the batch of an evaluation issue', () => {
  const f = serveFixture();

  /** The calls to git that restore the files, and how many of the next `update-ref` calls it refuses. */
  const gitCalls: string[][] = [];
  let refusals = 0;
  const git: Git = async (_cwd, args) => {
    gitCalls.push([...args]);
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    switch (args[0]) {
      case 'rev-parse':
        if (args.includes('--git-common-dir')) return ok('/clone/.git\n');
        return ok(`${(args.at(-1) ?? '').endsWith('^{tree}') ? '3' : '1'}`.repeat(40).concat('\n'));
      case 'write-tree':
        return ok(`${'4'.repeat(40)}\n`);
      case 'commit-tree':
        return ok(`${'5'.repeat(40)}\n`);
      case 'update-ref':
        if (refusals > 0) {
          refusals--;
          return { code: 1, stdout: '', stderr: 'the branch moved' };
        }
        return ok('');
      default:
        return ok('');
    }
  };

  /** The setup of a Brewery of `repositories`, each with a clone, with the recipes stout and split-batch. */
  const setupOf = (repositories: readonly string[]): ServeSetup => {
    const root = f.dir.path;
    const listed = repositoryConfig({
      checks: repositoryChecks({ test: 'npm test' }),
      tools: ['Bash(npm test*)'],
    });
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({
            repositories: Object.fromEntries(repositories.map((repo) => [repo, listed])),
          }),
          local: local({
            workRoot: root,
            clones: Object.fromEntries(
              repositories.map((repo) => [repo, join(root, 'clones', repo.replace('/', '.'))]),
            ),
          }),
          brewery: {
            recipes: [
              { path: 'recipes/stout.jsonc', text: recipe },
              { path: 'recipes/split-batch.jsonc', text: splitBatch },
            ],
            brewers: [{ path: 'brewers/cellarman.md', text: brewer }],
          },
        },
      }),
    );
    assert.equal(result.kind, 'ready', JSON.stringify(result));
    if (result.kind !== 'ready') throw new Error('unreachable');
    return { ...result.setup, workRoot: root, stateWorktree: stateWorktreePath(root) };
  };

  /**
   * A Brewery of `repositories` whose last repository is the one the sub-order 13 is built in, with
   * the batch 13-1 of it ready to brew, and the driver over it.
   */
  const wired = async (
    repositories: readonly string[],
    options: { refuseRestore?: boolean } = {},
  ) => {
    const setup = setupOf(repositories);
    f.setup = setup;
    gitCalls.length = 0;
    refusals = options.refuseRestore === true ? 1 : 0;
    const log = createCommandLog({ store: f.store, recipes: setup.recipes });
    const issued = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    issued({ kind: 'order', batchId: '11-1', order: { issue: 11 } });
    issued(decomposedCommand('11-1', [13], repositories.at(-1) ?? ''));
    issued({ kind: 'order', batchId: ORIGIN, order: { issue: 13 }, parentBatchId: '11-1' });
    issued({ kind: 'route', batchId: ORIGIN, recipe: 'stout', reason: 'label', source: 'label' });
    const opened: Opened = { lock: f.lock };
    const shell = f.shell({
      clock: () => t0,
      git,
      worktrees: async ({ repo }) =>
        fakeWorktrees({ root: join(f.dir.path, repo.replace('/', '.'), 'attempts') }),
      push: () =>
        fakeBranchPush({
          touchedFiles: async () => [CORRECTNESS, CODE],
          fileAt: async (at, path) => ({ text: `the text of ${path} at ${at.slice(0, 7)}` }),
        }),
    });
    const driver = await wireDriver(f.setup, shell, opened, {
      takes: () => true,
      say: () => {},
      report: () => {},
    });
    /** Ticks until `done` holds, at most twenty times. */
    const until = async (done: () => boolean) => {
      for (let tick = 0; tick < 20 && !done(); tick++) {
        await driver.driver.tick();
        await driver.driver.applyEffects();
      }
    };
    return { log, until, state: () => driver.driver.state() };
  };

  const evaluationIssues = () =>
    f.api.issues[BREWERY]?.filter(({ labels }) => labels.includes('recipe:split-batch')) ?? [];

  /** The attempts of `batchId` that started, with the worktree each was given, if any. */
  const startsOf = (batchId: string) =>
    f.store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.started' && event.batchId === batchId ? [event] : [],
      );
  /** The reasons the attempts of `batchId` failed for. */
  const refusalsOf = (batchId: string) =>
    f.store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.finished' &&
        event.batchId === batchId &&
        event.outcome.kind === 'failed'
          ? [event.outcome.reason]
          : [],
      );

  /** Stops the batch with its questions, answers `evaluate` and that the order waits, and hands the text over. */
  const evaluate = async (run: Awaited<ReturnType<typeof wired>>) => {
    const { log, until, state } = run;
    const lane = () => state().batches.get(ORIGIN)?.lane;
    await until(() => lane()?.kind === 'stuck');
    const stuck = lane();
    assert.ok(
      stuck?.kind === 'stuck' && stuck.reason.kind === 'needs_input',
      JSON.stringify(stuck),
    );
    const [question, wait] = stuck.reason.questions;
    const decision = log.issue(
      {
        kind: 'answer',
        batchId: ORIGIN,
        answers: [
          { q: question?.q ?? '', answer: 'evaluate' },
          { q: wait?.q ?? '', answer: 'yes' },
        ],
        by: 'ann',
        via: 'terminal',
      },
      t0,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    // The order is blocked by the issue once the files are put back: the hand-over is done.
    await until(() => (f.api.issue(BREWERY, 13)?.blockedBy ?? []).length > 0);
    const [issue] = evaluationIssues();
    assert.ok(issue !== undefined, f.api.requests.join('\n'));
    assert.equal(evaluationIssues().length, 1);
    return issue;
  };

  /** What the intake does for the evaluation issue: orders its batch and routes it by its label. */
  const brewIssue = async (run: Awaited<ReturnType<typeof wired>>, issue: number) => {
    const batchId = `${issue}-1`;
    const ordered = run.log.issue({ kind: 'order', batchId, order: { issue } }, t0);
    assert.equal(ordered.kind, 'accepted', JSON.stringify(ordered));
    const routed = run.log.issue(
      { kind: 'route', batchId, recipe: 'split-batch', reason: 'label', source: 'label' },
      t0,
    );
    assert.equal(routed.kind, 'accepted', JSON.stringify(routed));
    await run.until(() => startsOf(batchId).length > 0);
    return batchId;
  };

  describe('in a Brewery of two repositories', () => {
    it('starts the writing first step of the evaluation issue in the repository the text came from', async () => {
      const run = await wired([WEB, API]);
      const { number } = await evaluate(run);
      const batchId = await brewIssue(run, number);
      assert.deepEqual(
        refusalsOf(batchId).filter((reason) => /only plans/.test(reason)),
        [],
      );
      const [first] = startsOf(batchId);
      assert.equal(first?.stepId, 'write');
      assert.equal(first.worktree?.repo, API);
    });

    it('starts it in that repository too when the first hand-over stopped after it opened the issue', async () => {
      const run = await wired([WEB, API], { refuseRestore: true });
      const { number } = await evaluate(run);
      // The first run opened the issue and was refused when it put the files back; the repeat found
      // that issue by its marker, opened no other, and put the files back.
      assert.equal(gitCalls.filter(([name]) => name === 'update-ref').length, 2);
      const batchId = await brewIssue(run, number);
      assert.deepEqual(
        refusalsOf(batchId).filter((reason) => /only plans/.test(reason)),
        [],
      );
      const [first] = startsOf(batchId);
      assert.equal(first?.stepId, 'write');
      assert.equal(first.worktree?.repo, API);
    });

    it('still refuses the writing step of a Brewery issue that did not come from a batch (regression test)', async () => {
      const run = await wired([WEB, API]);
      const batchId = await brewIssue(run, 14);
      // It starts only to be refused: no worktree of any repository is made for it.
      assert.deepEqual(
        startsOf(batchId).map(({ worktree }) => worktree),
        [undefined],
      );
      assert.deepEqual(refusalsOf(batchId), [
        'step write writes, and a Brewery order in a Brewery of 2 repositories only plans: label it recipe:mash, or file it in its repository with the intake label',
      ]);
    });
  });

  describe('in a Brewery of one repository', () => {
    it('starts the writing first step of the evaluation issue in that repository (regression test)', async () => {
      const run = await wired([WEB]);
      const { number } = await evaluate(run);
      const batchId = await brewIssue(run, number);
      assert.deepEqual(refusalsOf(batchId), []);
      const [first] = startsOf(batchId);
      assert.equal(first?.stepId, 'write');
      assert.equal(first.worktree?.repo, WEB);
    });
  });
});
