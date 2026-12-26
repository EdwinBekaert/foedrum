// A batch in flight whose recipe lost a plan lens step: the file changed under it, because Foedrum's
// default dropped the lens or because the Brewery took it out of its own recipe and turned it off.
// The recipes are loaded ones, the command log the real one on a store in memory.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { runningAttempt } from '../../src/engine/fold.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { alternatives, subOrder } from '../helpers/mash-plan.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { defaultInputs, readySetup } from '../helpers/turned-off.ts';

const now = new Date('2026-11-10T09:00:00.000Z');
const batchId = 'web-7';
const by = { by: 'ann', via: 'terminal' } as const;

/** The Brewery's own mash, whose plan the plan lenses `lenses` review side by side. */
const mashOf = (...lenses: string[]) => ({
  path: 'recipes/mash.jsonc',
  text: recipeText(
    'mash',
    [
      brewerStep('plan', 'brewmaster'),
      {
        id: 'taste',
        parallel: lenses.map((lens) => brewerStep(lens, 'taster', { lens: `plan/${lens}` })),
        onFindings: { goto: 'plan', maxRounds: 1 },
      },
    ],
    { testFirst: false, type: 'mash' },
  ),
});
const before = readySetup(
  defaultInputs({}, { recipes: [mashOf('sizing', 'coverage', 'testability')] }),
).recipes;
/** The same Brewery once it took sizing out of its mash and turned the lens off. */
const after = readySetup(
  defaultInputs(
    { turnedOff: { recipes: ['deep-mash'], lenses: ['plan/sizing'] } },
    { recipes: [mashOf('coverage', 'testability')] },
  ),
).recipes;

/** A recipe that builds after its plan review: `prepare` and `code` run once the group has ended. */
const kettleOf = (prepare: string, code: string, lenses = ['sizing', 'coverage']) => ({
  path: 'recipes/kettle.jsonc',
  text: recipeText(
    'kettle',
    [
      brewerStep('plan', 'brewmaster'),
      {
        id: 'taste',
        parallel: lenses.map((lens) => brewerStep(lens, 'taster', { lens: `plan/${lens}` })),
        onFindings: { goto: 'plan', maxRounds: 1 },
      },
      brewerStep(prepare, 'cellarman'),
      brewerStep(code, 'cellarman'),
      { id: 'pour', action: 'openPullRequest' },
    ],
    { testFirst: false },
  ),
});
const kettle = (...names: Parameters<typeof kettleOf>): Recipes =>
  readySetup(defaultInputs({}, { recipes: [kettleOf(...names)] })).recipes;

const planned: Ending = {
  kind: 'succeeded',
  output: {
    status: 'done',
    summary: 'Planned',
    assumptions: [],
    subOrders: [subOrder('schema')],
    alternatives,
  },
};
const approves: Ending = {
  kind: 'succeeded',
  output: {
    status: 'done',
    summary: 'Nothing here',
    assumptions: [],
    verdict: 'approve',
    findings: [],
  },
};
const asksChanges: Ending = {
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'Changes asked for',
  findings: [
    {
      severity: 'major',
      why: 'schema: it holds nearly everything',
      introduced: true,
      confidence: 0.9,
    },
  ],
};
const noCheckout: Ending = {
  kind: 'blocked',
  blockerKind: 'environment',
  summary: 'No checkout',
};

describe('a batch in flight whose recipe lost a step after its plan lenses', () => {
  const pushed: Ending = {
    kind: 'succeeded',
    output: { status: 'done', summary: 'Built', assumptions: [] },
  };
  let store: EventStore;
  let log: CommandLog;
  let current: Recipes;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    current = kettle('prepare', 'code');
    log = createCommandLog({ store, recipes: { find: (name) => current.find(name) } });
    accept({ kind: 'order', batchId, order: { issue: 7 } });
    accept({ kind: 'route', batchId, recipe: 'kettle', reason: 'label', source: 'label' });
    run('plan', planned);
    run('sizing', approves);
    run('coverage', approves);
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const batch = (id = batchId) => log.state().batches.get(id) ?? assert.fail('no batch');
  /** The attempt of `stepId` that is scheduled, started and ended with `ending`. */
  const run = (stepId: string, ending: Ending, id = batchId): void => {
    const step = batch(id).steps.get(stepId);
    const attempt = step && runningAttempt(step);
    assert.equal(attempt?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId: id, stepId, attempt: attempt.attempt };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    accept({ kind: 'finish', ...ref, ending });
  };
  const stopsFor = (stepId: string): void => {
    const { lane } = batch();
    assert.deepStrictEqual(lane.kind === 'stuck' ? lane.reason : lane, {
      kind: 'blocked',
      stepId,
      blockerKind: 'divergence',
      summary: `recipe kettle has no step ${stepId} any more: its file changed under the batch`,
    });
  };

  for (const [how, ending] of [
    ['succeeds', pushed],
    ['is blocked by findings', asksChanges],
  ] as const) {
    it(`stops when a renamed step after the group ${how}`, () => {
      run('prepare', pushed);
      current = kettle('prepare', 'build');
      run('code', ending);
      stopsFor('code');
    });

    it(`stops when the renamed first step after the group ${how}`, () => {
      current = kettle('ready', 'code');
      run('prepare', ending);
      stopsFor('prepare');
    });
  }

  for (const [answers, findings] of [
    ['a fix', { fix: 'all', ignore: [] }],
    ['an ignore', { fix: [], ignore: 'all' }],
  ] as const) {
    it(`names retry when ${answers} answers a findings stop at a lens the recipe lost`, () => {
      current = kettle('prepare', 'code', ['sizing', 'coverage', 'testability']);
      accept({ kind: 'order', batchId: 'web-8', order: { issue: 8 } });
      accept({ kind: 'route', batchId: 'web-8', recipe: 'kettle', reason: 'l', source: 'label' });
      for (const plan of ['the first', 'the corrected']) {
        run('plan', planned, 'web-8');
        run('sizing', asksChanges, 'web-8');
        if (plan === 'the corrected') continue;
        run('coverage', approves, 'web-8');
        run('testability', approves, 'web-8');
      }
      assert.equal(batch('web-8').lane.kind, 'stuck');
      current = kettle('prepare', 'code', ['coverage', 'testability']);
      const decision = log.issue(
        { kind: 'answer', batchId: 'web-8', ...by, answers: [], findings },
        now,
      );
      assert.equal(decision.kind, 'refused', JSON.stringify(decision));
      assert.match(JSON.stringify(decision), /plan lens sizing.*foedrum retry 8 /);
      // The way it names does go on.
      accept({ kind: 'retry', batchId: 'web-8', ...by });
      const prepare = batch('web-8').steps.get('prepare') ?? assert.fail('prepare not scheduled');
      assert.equal(runningAttempt(prepare)?.phase, 'scheduled');
    });
  }

  for (const kind of ['retry', 'skip'] as const) {
    for (const lost of ['prepare', 'code'] as const) {
      it(`refuses a person's ${kind} of the stop of the renamed step ${lost}`, () => {
        if (lost === 'code') run('prepare', pushed);
        run(lost, noCheckout);
        const { lane } = batch();
        assert.equal(lane.kind, 'stuck');
        current = lost === 'code' ? kettle('prepare', 'build') : kettle('ready', 'code');
        const decision = log.issue({ kind, batchId, ...by }, now);
        assert.equal(decision.kind, 'refused', JSON.stringify(decision));
        assert.match(JSON.stringify(decision), new RegExp(`recipe kettle has no step ${lost}`));
        assert.deepStrictEqual(batch().lane, lane);
      });
    }
  }
});

describe('a mash batch in flight whose recipe lost a plan lens step', () => {
  let store: EventStore;
  let log: CommandLog;
  let current: Recipes;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    current = before;
    log = createCommandLog({ store, recipes: { find: (name) => current.find(name) } });
    accept({ kind: 'order', batchId, order: { issue: 7 } });
    accept({ kind: 'route', batchId, recipe: 'mash', reason: 'label', source: 'label' });
    run('plan', planned);
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const batch = () => log.state().batches.get(batchId) ?? assert.fail('no batch');
  /** The steps with an attempt scheduled or started. */
  const underWay = (): string[] =>
    [...batch().steps.values()].filter(runningAttempt).map(({ id }) => id);
  /** The scheduled attempt of `stepId`, started and ended with `ending`. */
  const run = (stepId: string, ending: Ending): void => {
    const step = batch().steps.get(stepId);
    const attempt = step && runningAttempt(step);
    assert.equal(attempt?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId, stepId, attempt: attempt.attempt };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    accept({ kind: 'finish', ...ref, ending });
  };
  const waitsForReviewOf = (attempt: number): void => {
    const { lane } = batch();
    assert.deepStrictEqual(lane.kind === 'stuck' ? lane.reason : lane, {
      kind: 'plan_review',
      stepId: 'plan',
      attempt,
    });
  };

  it('a mash batch whose lens step was removed goes on with the lenses left', () => {
    run('coverage', approves);
    current = after;
    // The removed step's session was under way: what it found counts for nothing any more.
    run('sizing', asksChanges);
    assert.deepStrictEqual(underWay(), ['testability']);
    run('testability', approves);
    waitsForReviewOf(1);
  });

  it('goes to its review when the removed lens is the last to end', () => {
    run('coverage', approves);
    run('testability', approves);
    current = after;
    run('sizing', { kind: 'failed', retryable: true, reason: 'the session ended' });
    waitsForReviewOf(1);
  });

  it('goes to its review after a correction only the removed lens asked for', () => {
    run('coverage', approves);
    run('testability', approves);
    run('sizing', asksChanges);
    assert.deepStrictEqual(underWay(), ['plan']);
    current = after;
    run('plan', planned);
    waitsForReviewOf(2);
  });

  it('counts the round the removed lens asked for', () => {
    // The round is recorded under sizing, the first of the two that asked for changes.
    run('sizing', asksChanges);
    run('coverage', asksChanges);
    run('testability', approves);
    run('plan', planned);
    current = after;
    run('sizing', approves);
    run('coverage', asksChanges);
    waitsForReviewOf(2);
  });

  for (const kind of ['retry', 'skip'] as const) {
    it(`goes on without the removed lens at a person's ${kind} of its stop`, () => {
      run('coverage', approves);
      run('testability', approves);
      run('sizing', noCheckout);
      assert.equal(batch().lane.kind, 'stuck');
      current = after;
      accept({ kind, batchId, ...by });
      waitsForReviewOf(1);
    });
  }

  it('goes on without the removed lens when its deadline passed while no driver ran', () => {
    run('coverage', approves);
    run('testability', approves);
    current = after;
    const back = new Date('2026-11-12T09:00:00.000Z');
    assert.equal(log.issue({ kind: 'take', batchId }, back).kind, 'accepted');
    const late = log.issue({ kind: 'expire', batchId, stepId: 'sizing', attempt: 1 }, back);
    assert.equal(late.kind, 'refused', JSON.stringify(late));
    // It starts with no brewer, which ends it.
    run('sizing', { kind: 'failed', retryable: true, reason: 'recipe mash has no step sizing' });
    waitsForReviewOf(1);
  });

  it('runs the lenses that had not ended when a person retries the stop of the removed one', () => {
    run('coverage', approves);
    run('sizing', noCheckout);
    current = after;
    accept({ kind: 'retry', batchId, ...by });
    assert.deepStrictEqual(underWay(), ['testability']);
    run('testability', approves);
    waitsForReviewOf(1);
  });
});
