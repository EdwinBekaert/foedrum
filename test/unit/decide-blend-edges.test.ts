// The edges of a conflict that goes to the Blender (#1402, ADR 1402): a person's retry of a pull
// request Stuck on its conflict, a batch whose recipe has no pull request step, and a step of the
// batch that its recipe no longer has.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import {
  baseChecked,
  baseTip,
  firstHead,
  fixPullRequest,
  OPEN,
  orderedWith,
  pushed,
  scheduled as scheduledOf,
  step as stepOf,
} from '../helpers/open-pull-request.ts';

const hour = 3_600_000;
const now = new Date('2026-10-15T12:00:00.000Z');
const by = { by: 'octocat', via: 'comment' } as const;

const reader = (name: string) => ({
  path: `brewers/${name}.md`,
  text: brewerText(name, { deadline: '1h' }),
});

const contextOf = (steps: readonly unknown[]): Context => {
  const loaded = loadRecipes({
    recipes: [
      { path: 'recipes/pint.jsonc', text: recipeText('pint', steps, { testFirst: false }) },
    ],
    brewers: [reader('cellarman'), reader('blender'), reader('sniffer')],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return { now, reminderMs: 48 * hour, routingMs: hour, recipes: loaded.recipes };
};

const implement = { id: 'implement', brewer: 'cellarman' };
const blend = { id: 'blend', brewer: 'blender', model: 'strong', onlyWhenSent: true };
const toBlend = { goto: 'blend', maxRounds: 3 };

const accepted = (context: Context, events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...(decision.events as Event[])];
};

const lastScheduled = (events: readonly Event[]) => {
  const last = events.findLast((event) => event.type === 'step.scheduled');
  assert.ok(last?.type === 'step.scheduled', JSON.stringify(last));
  return last;
};

describe("decide: a person's retry of a pull request Stuck on its conflict (#1402)", () => {
  const withBlender = [
    implement,
    { id: 'green', check: 'test', onFail: { goto: 'implement', maxRounds: 2 } },
    blend,
    {
      action: 'openPullRequest',
      onPullRequestFail: { goto: 'implement', maxRounds: 2 },
      onConflict: toBlend,
    },
  ];
  /** The batch on tap, then Stuck on its pull request for `cause` after its rounds. */
  const stuckFor = (
    cause: Extract<StuckReason, { kind: 'pull_request_failed' }>['cause'],
  ): Event[] => [
    ...orderedWith('b1', 'pint'),
    scheduledOf('b1', 'implement', 1),
    ...stepOf('b1', 'implement', 1),
    scheduledOf('b1', 'green', 1),
    ...stepOf('b1', 'green', 1),
    { type: 'step.skipped', batchId: 'b1', stepId: 'blend', when: 'it runs only when sent' },
    scheduledOf('b1', OPEN, 1),
    pushed('b1', firstHead),
    { type: 'effect.applied', key: JSON.stringify(['b1', 'pull_request']), result: fixPullRequest },
    ...stepOf('b1', OPEN, 1, { pullRequest: fixPullRequest }),
    { type: 'batch.on_tap', batchId: 'b1', pullRequests: [fixPullRequest] },
    baseChecked('b1', firstHead, baseTip, { conflicts: ['src/a.ts'] }),
    {
      type: 'batch.stuck',
      at: '2026-10-15T12:00:00.000Z',
      batchId: 'b1',
      reason: {
        kind: 'pull_request_failed',
        stepId: OPEN,
        pullRequest: fixPullRequest,
        head: firstHead,
        rounds: 3,
        failed: [],
        more: 0,
        ...(cause === undefined ? {} : { cause }),
      },
      options: ['retry'],
      remindAt: '2026-10-17T12:00:00.000Z',
    } as Event,
  ];
  const retry: Command = { kind: 'retry', batchId: 'b1', ...by };

  it('sends a conflict to the Blender once more, with its tip', () => {
    const cause = {
      kind: 'conflict' as const,
      branch: 'main',
      tip: baseTip,
      files: ['src/a.ts'],
    };
    const sent = lastScheduled(accepted(contextOf(withBlender), stuckFor(cause), retry));
    assert.equal(sent.stepId, 'blend');
    assert.deepEqual(sent.route, {
      from: OPEN,
      why: 'pull_request',
      pullRequest: fixPullRequest,
      head: firstHead,
      cause: 'conflict',
      tip: baseTip,
    });
  });

  it('sends a failing check to the fix step once more, as before', () => {
    const sent = lastScheduled(accepted(contextOf(withBlender), stuckFor(undefined), retry));
    assert.equal(sent.stepId, 'implement');
    assert.deepEqual(sent.route, {
      from: OPEN,
      why: 'pull_request',
      pullRequest: fixPullRequest,
      head: firstHead,
    });
  });
});

describe('decide: the steps after green once the Blender merged, in the edges of a recipe (#1402)', () => {
  const started = (stepId: string, attempt: number): Event => ({
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    batchId: 'b1',
    stepId,
    attempt,
  });
  const sentFromGreen = {
    from: 'green',
    why: 'failed',
    cause: { kind: 'conflict', tip: baseTip },
  } as const;
  /** The batch whose green #2 runs right after `before`, a step that measured the merge as the same. */
  const greenAfter = (before: string): Event[] => [
    ...orderedWith('b1', 'pint'),
    scheduledOf('b1', 'implement', 1),
    ...stepOf('b1', 'implement', 1),
    scheduledOf('b1', before, 1, before === 'blend' ? sentFromGreen : undefined),
    ...stepOf('b1', before, 1, { ownChange: 'same' }),
    scheduledOf('b1', 'green', 2),
    started('green', 2),
  ];
  const finishGreen: Command = {
    kind: 'finish',
    batchId: 'b1',
    stepId: 'green',
    attempt: 2,
    ending: { kind: 'succeeded', output: null },
  };

  it('has no recipe with a conflict route and no pull request step to go to: the loader refuses it', () => {
    assert.throws(
      () =>
        contextOf([
          implement,
          blend,
          {
            id: 'green',
            check: 'test',
            onFail: { goto: 'implement', maxRounds: 2 },
            onConflict: toBlend,
          },
          { id: 'mutants', brewer: 'sniffer' },
        ]),
      /step "green" has "onConflict", which only the last passing check before the openPullRequest action follows/,
    );
  });

  it("does not take a step the recipe no longer has for the Blender's, and goes on to the next step", () => {
    const context = contextOf([
      implement,
      blend,
      {
        id: 'green',
        check: 'test',
        onFail: { goto: 'implement', maxRounds: 2 },
        onConflict: toBlend,
      },
      { id: 'mutants', brewer: 'sniffer' },
      { action: 'openPullRequest' },
    ]);
    const sent = lastScheduled(accepted(context, greenAfter('retired'), finishGreen));
    assert.equal(sent.stepId, 'mutants');
  });
});
