// The out doc a panel attempt of pilot-batch is read against (#1982), as its attempt plan limits it:
// each point of the approved scope in one outcome at most. A refused out doc resumes the session.
// Fake runner and git: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { readOutDoc } from '../../src/schemas/out-doc.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';
import { type PanelAnswer, panelDoc, scaledUp } from '../helpers/pilot-panel.ts';
import { scopeDoc } from '../helpers/pilot-scope.ts';
import { defaultInputs, outDocOfStep, readySetup } from '../helpers/turned-off.ts';

const BATCH = '13-1';
const now = new Date('2026-10-17T12:00:00.000Z');

const loaded = () => {
  const result = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

/** A batch whose approved scope has five points, at its running first panel attempt. */
const atPanel = (): Event[] => {
  const context: Context = {
    now,
    reminderMs: 48 * 3_600_000,
    routingMs: 3_600_000,
    recipes: loaded().recipes,
  };
  const started = (stepId: string) =>
    eventBuilders['step.started']({ at: now.toISOString(), batchId: BATCH, stepId, attempt: 1 });
  const events: Event[] = [
    eventBuilders['batch.ordered']({
      batchId: BATCH,
      order: { issue: 13 },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: BATCH, recipe: 'pilot-batch', reason: 'label' }),
    eventBuilders['step.scheduled']({
      batchId: BATCH,
      stepId: 'formulate',
      attempt: 1,
      deadlineAt: '2026-10-17T12:30:00.000Z',
    }),
    started('formulate'),
  ];
  const run = (command: Command): void => {
    const decision = decide(fold([...events]), command, context);
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    events.push(...decision.events);
  };
  const finish = (stepId: string, output: unknown) =>
    run({
      kind: 'finish',
      batchId: BATCH,
      stepId,
      attempt: 1,
      ending: { kind: 'succeeded', output: output as null },
    });
  finish(
    'formulate',
    scopeDoc(...[1, 2, 3, 4, 5].map((n) => [`Measure route ${n}`, 'about 5k'] as const)),
  );
  run({ kind: 'approve', batchId: BATCH, by: 'ann', via: 'comment' });
  events.push(started('trial'));
  finish('trial', findingsDoc([{ point: 1, text: 'The cache helps' }]));
  assert.ok(fold(events).batches.get(BATCH)?.steps.has('panel'), 'no panel follows the trial');
  events.push(started('panel'));
  return events;
};

/** `answer` read as the out doc of the panel attempt is. */
const read = (answer: PanelAnswer) => {
  const { brewers } = loaded();
  assert.ok(brewers.find('pilot-batch', 'panel') !== undefined, 'pilot-batch has no panel brewer');
  const events = atPanel();
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers,
    models: claudeModels({
      light: 'claude-haiku-5-5',
      standard: 'claude-sonnet-5-5',
      strong: 'claude-opus-5-5',
      extreme: 'claude-fable-5-1',
    }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Try a cache.\n',
    orderComments: async () => [],
    git: async () => ({ code: 0, stdout: '', stderr: '' }),
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
  });
  const { outDoc } = plans.limits({ batchId: BATCH, stepId: 'panel', attempt: 1 });
  return readOutDoc(`---\n${JSON.stringify(panelDoc(answer))}\n---\n# Panel\n`, outDoc.schema);
};

/**
 * `answer` is refused with `reason`, a rule's words and the path of its field, while `righted`, the
 * same answer with its wrong value put right, is accepted.
 */
const refuses = (answer: PanelAnswer, righted: PanelAnswer, reason: RegExp): void => {
  const accepted = read(righted);
  assert.equal(accepted.valid, true, accepted.valid ? '' : accepted.reason);
  const result = read(answer);
  assert.equal(result.valid, false, 'the answer was accepted');
  assert.match(result.valid ? '' : result.reason, reason);
};

const better = 'read the lock files too';

describe('the out doc of a panel attempt (#1982)', () => {
  it('accepts an answer that scales points up, sends others to more trials and one to a rebrew', () => {
    const waiting = scaledUp(3, 'point-3', { dependencies: [{ on: 'point-1', kind: 'code' }] });
    const result = read({
      scaleUp: [scaledUp(1), waiting],
      moreTrials: [2, 4],
      // The longest note a rebrew takes.
      rebrew: [{ point: 5, better: better.padEnd(500, '.') }],
    });
    assert.equal(result.valid, true, result.valid ? '' : result.reason);
  });

  it('refuses a rebrew note past 500 characters', () => {
    const noted = (length: number) => ({
      rebrew: [{ point: 5, better: better.padEnd(length, '.') }],
    });
    refuses(noted(501), noted(500), /^✖ Too big.*500 characters\n {2}→ at rebrew\[0\]\.better$/m);
  });

  it('refuses a point both scaled up and sent to more trials', () => {
    refuses(
      { scaleUp: [scaledUp(1)], moreTrials: [1, 2] },
      { scaleUp: [scaledUp(1)], moreTrials: [2] },
      /^✖ Point 1 is named twice.*\n {2}→ at moreTrials\[0\]$/m,
    );
  });

  it('refuses a point both sent to more trials and to a rebrew', () => {
    refuses(
      { moreTrials: [2], rebrew: [{ point: 2, better }] },
      { moreTrials: [2], rebrew: [{ point: 3, better }] },
      /^✖ Point 2 is named twice.*\n {2}→ at rebrew\[0\]\.point$/m,
    );
  });

  it('refuses a point both scaled up and sent to a rebrew', () => {
    refuses(
      { scaleUp: [scaledUp(2)], rebrew: [{ point: 2, better }] },
      { scaleUp: [scaledUp(2)], rebrew: [{ point: 3, better }] },
      /^✖ Point 2 is named twice.*\n {2}→ at rebrew\[0\]\.point$/m,
    );
  });

  const rebrewed = (...points: number[]) => ({
    rebrew: points.map((point) => ({ point, better })),
  });
  for (const [how, answer, righted, reason] of [
    // Two ids, so only the point they share is wrong.
    [
      'scaled up',
      { scaleUp: [scaledUp(2, 'first'), scaledUp(2, 'second')] },
      { scaleUp: [scaledUp(2, 'first'), scaledUp(3, 'second')] },
      /^✖ Point 2 is named twice.*\n {2}→ at scaleUp\[1\]\.point$/m,
    ],
    [
      'sent to more trials',
      { moreTrials: [2, 2] },
      { moreTrials: [2, 3] },
      /^✖ Point 2 is named twice.*\n {2}→ at moreTrials\[1\]$/m,
    ],
    [
      'sent to a rebrew',
      rebrewed(2, 2),
      rebrewed(2, 3),
      /^✖ Point 2 is named twice.*\n {2}→ at rebrew\[1\]\.point$/m,
    ],
  ] as const) {
    it(`refuses a point ${how} twice`, () => {
      refuses(answer, righted, reason);
    });
  }

  for (const [outcome, answer, righted, reason] of [
    [
      'scale up',
      { scaleUp: [scaledUp(6)] },
      { scaleUp: [scaledUp(5)] },
      /^✖ Point 6 is not in the scope\n {2}→ at scaleUp\[0\]\.point$/m,
    ],
    [
      'more trials',
      { moreTrials: [6] },
      { moreTrials: [5] },
      /^✖ Point 6 is not in the scope\n {2}→ at moreTrials\[0\]$/m,
    ],
    [
      'rebrew',
      rebrewed(6),
      rebrewed(5),
      /^✖ Point 6 is not in the scope\n {2}→ at rebrew\[0\]\.point$/m,
    ],
  ] as const) {
    it(`refuses a point of ${outcome} that the scope does not list`, () => {
      refuses(answer, righted, reason);
    });
  }

  it('refuses two orders of one answer under the same id, which would file one of them', () => {
    refuses(
      { scaleUp: [scaledUp(1, 'cache'), scaledUp(3, 'cache')] },
      { scaleUp: [scaledUp(1, 'cache'), scaledUp(3, 'index')] },
      /^✖ Must be unique\n {2}→ at scaleUp\[1\]\.order\.id$/m,
    );
  });

  // The orders are filed as a walk-through's plan files them, so they meet a plan's rules.
  it('refuses an order that waits for an id the answer does not have', () => {
    const waiting = (on: string) => ({
      scaleUp: [scaledUp(1), scaledUp(3, 'later', { dependencies: [{ on, kind: 'code' }] })],
    });
    refuses(
      waiting('absent'),
      waiting('point-1'),
      /^✖ Must be the id of a sub-order.*\n {2}→ at scaleUp\[1\]\.order\.dependencies\[0\]\.on$/m,
    );
  });

  it('refuses orders that wait for each other', () => {
    const first = scaledUp(1, 'first', { dependencies: [{ on: 'later', kind: 'code' }] });
    const later = scaledUp(3, 'later', { dependencies: [{ on: 'first', kind: 'code' }] });
    refuses(
      { scaleUp: [first, later] },
      { scaleUp: [first, scaledUp(3, 'later')] },
      /^✖ Must not form a cycle.*\n {2}→ at scaleUp$/m,
    );
  });

  it('refuses an order whose recipe the Brewery turned off', () => {
    const setup = readySetup(defaultInputs({ turnedOff: { recipes: ['dry-hop'] } }));
    const schema = outDocOfStep(setup, 'pilot-batch', 'panel', {
      panel: { points: [1], room: 5 },
    });
    const answered = (recipe: string) => {
      const doc = panelDoc({ scaleUp: [scaledUp(1, 'cache', { recipe })] });
      return readOutDoc(`---\n${JSON.stringify(doc)}\n---\n# Panel\n`, schema);
    };
    const accepted = answered('pint');
    assert.equal(accepted.valid, true, accepted.valid ? '' : accepted.reason);
    const result = answered('dry-hop');
    assert.match(
      result.valid ? '' : result.reason,
      /\bdry-hop\b[\s\S]*→ at scaleUp\[0\]\.order\.recipe$/m,
    );
  });

  it('refuses an order whose recipe is not of type brew', () => {
    refuses(
      { scaleUp: [scaledUp(1, 'cache', { recipe: 'mash' })] },
      { scaleUp: [scaledUp(1, 'cache')] },
      /^✖ A sub-order builds.*: not mash\n {2}→ at scaleUp\[0\]\.order\.recipe$/m,
    );
  });
});
