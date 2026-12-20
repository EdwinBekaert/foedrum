// The deadline of an open-pull-request step that waits for its evaluation issue, through runServe on
// a virtual clock: the evaluation batch brews for three hours, past the step's two, and then ends.
// A fake GitHub, fake worktrees and a fake git; no process starts.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { AttemptEnd, AttemptStart } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Git } from '../../src/workspace/git.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewer, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { CORRECTNESS } from '../helpers/text-comparison.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

const CODE = 'src/engine/route.ts';
const BREWERY = 'acme/brewery';
const HOUR = 3_600_000;

/** git as it answers for the commit that puts files back: a tip, a new tree and a new commit. */
const git: Git = async (_cwd, args) => {
  const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
  switch (args[0]) {
    case 'rev-parse':
      if (args.includes('--git-common-dir')) return ok('/clone/.git\n');
      return ok(`${(args.at(-1) ?? '').endsWith('^{tree}') ? '3' : '1'}`.repeat(40).concat('\n'));
    case 'write-tree':
      return ok(`${'4'.repeat(40)}\n`);
    case 'commit-tree':
      return ok(`${'5'.repeat(40)}\n`);
    default:
      return ok('');
  }
};

/** The evaluation's recipe: its brew may run for eight hours, as a measurement does. */
const splitBatch = JSON.stringify({
  name: 'split-batch',
  type: 'brew',
  description: 'Evaluates the text of a mixed change.',
  guidance: testGuidance,
  steps: [
    brewerStep('brew', 'evaluator', { model: 'light', effort: 'small' }),
    { action: 'openPullRequest' },
  ],
  testFirst: false,
});
const evaluator = brewer
  .replace('"name": "cellarman"', '"name": "evaluator"')
  .replace('"deadline": "10m"', '"deadline": "8h"');

/** How the evaluation ends, three hours in. */
type End = 'cancelled' | 'closed without merging' | 'merged';

describe('an order that waits for an evaluation that brews past the 2-hour deadline', () => {
  const f = serveFixture();

  beforeEach(() => {
    const inputs = serveInputs();
    const { recipes, brewers } = inputs.files.brewery;
    const result = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        local: local({ workRoot: f.dir.path }),
        brewery: {
          recipes: [...recipes, { path: 'recipes/split-batch.jsonc', text: splitBatch }],
          brewers: [...brewers, { path: 'brewers/evaluator.md', text: evaluator }],
        },
      },
    });
    assert.ok(result.kind === 'ready', JSON.stringify(result));
    f.setup = { ...f.setup, recipes: result.setup.recipes, brewers: result.setup.brewers };
  });

  /** What serve printed, without its line of each quiet tick. */
  const printed = () => f.lines.filter((line) => !line.includes('still running')).join('\n');
  const commandLog = () => createCommandLog({ store: f.store, recipes: f.setup.recipes });
  const laneOf = (batchId: string) => commandLog().state().batches.get(batchId)?.lane;

  /**
   * Serves for four hours of the virtual clock at most, a tick a quarter hour. A person answers that
   * batch 12-1 evaluates its text and waits; the evaluation batch is ordered once its issue is
   * there and brews for three hours, then ends as `end` says, or goes on brewing without one.
   */
  const served = async (end?: End) => {
    const log = commandLog();
    const timeline = virtualTimeline(t0, (end === undefined ? 3 : 4) * HOUR);
    let evaluation: { batchId: string; issue: number } | undefined;
    let done = false;
    const elapsed = () => timeline.clock().getTime() - t0.getTime();
    const issues = () => f.api.issues[BREWERY] ?? [];

    const accepted = (command: Parameters<typeof log.issue>[0]): void => {
      const decision = log.issue(command, timeline.clock());
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    /** Answers the two questions a batch is Stuck on, when it is. */
    const answer = (batchId: string, evaluate: 'evaluate' | 'no'): void => {
      const lane = laneOf(batchId);
      if (lane?.kind !== 'stuck' || lane.reason.kind !== 'needs_input') return;
      const [first, second] = lane.reason.questions;
      accepted({
        kind: 'answer',
        batchId,
        answers: [
          { q: first?.q ?? '', answer: evaluate },
          { q: second?.q ?? '', answer: 'yes' },
        ],
        by: 'ann',
        via: 'terminal',
      });
    };
    const orderEvaluation = (): void => {
      if (evaluation !== undefined) return;
      const found = issues().find(({ labels }) => labels.includes('recipe:split-batch'));
      if (found === undefined) return;
      evaluation = { batchId: `${found.number}-1`, issue: found.number };
      const { batchId, issue } = evaluation;
      accepted({ kind: 'order', batchId, order: { issue } });
      accepted({ kind: 'route', batchId, recipe: 'split-batch', reason: 'label', source: 'label' });
    };
    /** Ends the evaluation once it has brewed for three hours. */
    const endEvaluation = (): void => {
      if (done || evaluation === undefined || end === undefined || elapsed() < 3 * HOUR) return;
      const { batchId } = evaluation;
      if (end === 'cancelled') {
        accepted({ kind: 'cancel', batchId, by: 'ann', via: 'terminal' });
        done = true;
        return;
      }
      // Its brew ended: its own lens stays on its branch, and its pull request opens.
      answer(batchId, 'no');
      const lane = laneOf(batchId);
      const pullRequest = lane?.kind === 'on_tap' ? lane.pullRequests[0] : undefined;
      if (pullRequest === undefined) return;
      accepted({
        kind: 'record',
        event: eventBuilders['pull_request.ended']({
          batchId,
          pullRequest,
          state: end === 'merged' ? 'merged' : 'closed',
          at: timeline.clock().toISOString(),
        }),
      });
      done = true;
    };

    const shell = f.shell({
      clock: timeline.clock,
      wait: async (ms, signal) => {
        answer('12-1', 'evaluate');
        orderEvaluation();
        endEvaluation();
        if (done && laneOf('12-1')?.kind === 'on_tap') timeline.controller.abort();
        await timeline.wait(ms, signal);
      },
      signal: timeline.controller.signal,
      intervalMs: 15 * 60_000,
      git,
      push: () =>
        fakeBranchPush({
          touchedFiles: async () => [CORRECTNESS, CODE],
          fileAt: async (at, path) => ({ text: `the text of ${path} at ${at.slice(0, 7)}` }),
          push: async (commit, branch) => {
            f.pushes.push(`${commit} ${branch}`);
          },
        }),
      runner: (_claude, plan) => {
        // The evaluation's brew ends only at three hours, or never.
        const play = async (start: AttemptStart): Promise<AttemptEnd> => {
          if (start.ref.batchId === evaluation?.batchId) {
            await (end === undefined || end === 'cancelled'
              ? new Promise<never>(() => {})
              : timeline.later(3 * HOUR - elapsed()));
          }
          const output = { status: 'done', summary: 'Brewed', assumptions: [] };
          return { ending: { kind: 'succeeded', output } };
        };
        const runner = f.planningRunner(plan, play);
        return {
          start: (start) => runner.start(start),
          progress: () => ({ lastProgressAt: timeline.clock(), turnsWithoutProgress: 0 }),
        };
      },
    });
    assert.equal(await runServe(f.setup, shell), 0, printed());
    assert.ok(evaluation !== undefined, printed());
    assert.ok(elapsed() > 2 * HOUR, `serve stopped after ${elapsed()} ms`);
    return { evaluation };
  };

  /** The reasons batch 12-1 was Stuck for, in order. */
  const stuckFor = (): string[] =>
    f.store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'batch.stuck' && event.batchId === '12-1' ? [event.reason.kind] : [],
      );
  const pushedOfWaiter = () => f.pushes.filter((push) => /\b12-1\b/.test(push));

  it('does not fail on its deadline while the evaluation is still brewing past 2 hours', async () => {
    const { evaluation } = await served();
    assert.equal(laneOf(evaluation.batchId)?.kind, 'brewing', printed());
    // Only the question a person answered, never the deadline.
    assert.deepEqual(stuckFor(), ['needs_input'], printed());
    assert.equal(laneOf('12-1')?.kind, 'brewing');
    assert.deepEqual(pushedOfWaiter(), []);
  });

  for (const end of ['cancelled', 'closed without merging', 'merged'] as const) {
    it(`opens its pull request when the evaluation is ${end} after more than 2 hours`, async () => {
      await served(end);
      assert.deepEqual(stuckFor(), ['needs_input'], printed());
      assert.equal(laneOf('12-1')?.kind, 'on_tap', printed());
      assert.equal(pushedOfWaiter().length, 1, f.pushes.join('\n'));
    });
  }
});
