// The default deep-brew played through the driver with the fake runner, whose attempts settle by the
// real `settleAttempt`: a Gauger round that Brett's surviving mutant sent back must answer each
// survivor or commit, so one that commits nothing and answers none is a divergence that stops the
// batch before the red proof. A round that commits goes on to Brett again.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { type Behaviour, behave, fakeBrewerRunner, outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { claudeModels } from '../helpers/models.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const survived = behave.writes(
  outDoc({
    status: 'blocked',
    summary: 'the tests let a mutant survive: src/a.ts:3: - if (n >= 1) / + if (n > 1): off by one',
    assumptions: [],
    blockerKind: 'findings',
  }),
);

/** An order brewed with deep-brew whose Brett's first run finds a survivor and whose second Gauger round `gauge2` plays. */
const brewSurvivor = async (gauge2: Behaviour) => {
  const store = openSqliteEventStore(':memory:');
  // The Cellarman's and the Finer's second rounds leave a commit of their own, as real ones do.
  const manager = fakeWorktrees({
    tips: {
      'foedrum/b1/implement/2': 'b'.repeat(40),
      'foedrum/b1/fine/2': 'c'.repeat(40),
    },
  });
  const done = behave.succeed();
  const scripts: Record<string, Behaviour[]> = {
    survey: [done],
    'survey-check': [done],
    map: [done],
    gauge: [done, gauge2],
    red: [done, done],
    'taste-tests': [done, done],
    implement: [done, done],
    fine: [done, done],
    green: [done, done],
    mutants: [survived, done],
    docs: [done, done],
    taste: [done, done],
    'open-pull-request': [done],
  };
  const clock = () => new Date('2026-11-10T12:00:00.000Z');
  // The limits of the Gauger's and the Cellarman's rounds are the plan's own, which hold each to a
  // commit unless a rule lets its done pass; the other steps' are the default ones.
  const plans = createAttemptPlans({
    state: () => fold(store.eventsAfter(0).map(({ event }) => event)),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5', strong: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => repo,
    sandbox: false,
    workRoot: '/root',
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'text', text: '' }), makeFolder: () => undefined },
    random: () => Buffer.alloc(32),
  });
  const driver = await openDriver({
    store,
    runner: fakeBrewerRunner(({ ref }) => scripts[ref.stepId]?.shift()),
    worktrees: [{ repo: 'acme/api', base: 'origin/main', manager }],
    recipes: loaded.recipes,
    limits: (ref) =>
      ref.stepId === 'gauge' || ref.stepId === 'implement' ? plans.limits(ref) : defaultLimits,
    clock,
    lock: () => fakeLock('cellar'),
    takes: () => true,
    stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
  });
  try {
    const intake = createCommandLog({ store, recipes: loaded.recipes });
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, clock());
    const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
    assert.equal(intake.issue({ ...route, source: 'label' }, clock()).kind, 'accepted');
    await driver.drive();
  } finally {
    driver.close();
  }
  const events = store.eventsAfter(0).map(({ event }) => event);
  store.close();
  return events;
};

/** The steps the batch started, in order. */
const startedIn = (events: Awaited<ReturnType<typeof brewSurvivor>>): string[] =>
  events.flatMap((event) => (event.type === 'step.started' ? [event.stepId] : []));

describe('a Gauger round that Brett sent back and that commits nothing', () => {
  it('stops the batch at that round, before the red proof, when it answers no survivor', async () => {
    const events = await brewSurvivor(behave.succeedWithoutCommit('The tests already kill it'));
    const started = startedIn(events);
    const first = started.indexOf('taste');
    assert.deepEqual(started.slice(first + 1), ['gauge']);
    const round = fold(events).batches.get('b1')?.steps.get('gauge')?.attempts.get(2);
    assert.ok(round?.phase === 'finished', JSON.stringify(round));
    assert.equal(round.outcome.kind, 'failed');
    const reason = round.outcome.kind === 'failed' ? round.outcome.reason : '';
    assert.match(
      reason,
      /^blocked \(divergence\): the out doc says done, but the brewer made no commit since [0-9a-f]{7}: The tests already kill it$/,
    );
  });

  it('regression test: goes on the same way when the round commits', async () => {
    const events = await brewSurvivor(behave.succeed());
    const started = startedIn(events);
    assert.equal(started.filter((step) => step === 'mutants').length, 2, started.join(', '));
    assert.equal(started.at(-1), 'open-pull-request');
  });
});
