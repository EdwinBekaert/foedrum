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

const refusal = (answer: PanelAnswer): string => {
  const result = read(answer);
  assert.equal(result.valid, false, 'the answer was accepted');
  return result.valid ? '' : result.reason;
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
    const reason = refusal({ rebrew: [{ point: 5, better: better.padEnd(501, '.') }] });
    assert.match(reason, /better/);
  });

  it('refuses a point both scaled up and sent to more trials', () => {
    const reason = refusal({ scaleUp: [scaledUp(1)], moreTrials: [1, 2] });
    assert.match(reason, /scaleUp|moreTrials|point/i);
  });

  it('refuses a point both sent to more trials and to a rebrew', () => {
    const reason = refusal({ moreTrials: [2], rebrew: [{ point: 2, better }] });
    assert.match(reason, /moreTrials|rebrew|point/i);
  });

  it('refuses a point both scaled up and sent to a rebrew', () => {
    const reason = refusal({ scaleUp: [scaledUp(2)], rebrew: [{ point: 2, better }] });
    assert.match(reason, /scaleUp|rebrew|point/i);
  });

  for (const [how, answer] of [
    // Two ids, so only the point they share is wrong.
    ['scaled up', { scaleUp: [scaledUp(2, 'first'), scaledUp(2, 'second')] }],
    ['sent to more trials', { moreTrials: [2, 2] }],
    [
      'sent to a rebrew',
      {
        rebrew: [
          { point: 2, better },
          { point: 2, better: 'count the rows' },
        ],
      },
    ],
  ] as const) {
    it(`refuses a point ${how} twice`, () => {
      assert.match(refusal(answer), /scaleUp|moreTrials|rebrew|point/i);
    });
  }

  for (const [outcome, answer] of [
    ['scale up', { scaleUp: [scaledUp(6)] }],
    ['more trials', { moreTrials: [6] }],
    ['rebrew', { rebrew: [{ point: 6, better }] }],
  ] as const) {
    it(`refuses a point of ${outcome} that the scope does not list`, () => {
      assert.match(refusal(answer), /scaleUp|moreTrials|rebrew|point/i);
    });
  }

  it('refuses two orders of one answer under the same id, which would file one of them', () => {
    const reason = refusal({ scaleUp: [scaledUp(1, 'cache'), scaledUp(3, 'cache')] });
    assert.match(reason, /\bid\b|unique/i);
  });

  // The orders are filed as a walk-through's plan files them, so they meet a plan's rules.
  it('refuses an order that waits for an id the answer does not have', () => {
    const waiting = scaledUp(3, 'later', { dependencies: [{ on: 'absent', kind: 'code' }] });
    assert.match(refusal({ scaleUp: [scaledUp(1), waiting] }), /dependenc/i);
  });

  it('refuses orders that wait for each other', () => {
    const first = scaledUp(1, 'first', { dependencies: [{ on: 'later', kind: 'code' }] });
    const later = scaledUp(3, 'later', { dependencies: [{ on: 'first', kind: 'code' }] });
    assert.match(refusal({ scaleUp: [first, later] }), /cycle/i);
  });

  it('refuses an order whose recipe is not of type brew', () => {
    const mashed = scaledUp(1, 'cache', { recipe: 'mash' });
    assert.match(refusal({ scaleUp: [mashed] }), /recipe/i);
  });
});
