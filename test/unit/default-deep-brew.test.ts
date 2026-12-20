// Deep-brew, the build stage of the full recipe: Pint's steps from the survey to the pull
// request, a blocking Brett step whose survivors go back to the Gauger, and one Taster on the
// strong level through all seven diff lenses together. No test can show a Taster finds anything:
// these pin the recipe's shape, and walk a survivor round through the driver.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { settleAttempt } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { fold } from '../../src/engine/fold.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Recipe, RouteWhy } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { createBrewing, defaultLimits } from '../helpers/brewing.ts';
import { type Behaviour, behave, fakeBrewerRunner, outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

// A Brewery with no files of its own: only Foedrum's defaults load.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const loaded = (): Extract<LoadedRecipes, { valid: true }> => {
  const result = loadRecipes(noFiles);
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

const found = (name: string): Recipe => loaded().recipes.find(name) ?? assert.fail(`no ${name}`);

const WHYS: readonly RouteWhy[] = ['failed', 'findings', 'pull_request'];

/**
 * An order brewed with the default deep-brew whose Cellarman finds an older test wrong `blocks`
 * times before it would pass: each block sends the batch back through the Gauger, and the scripts
 * hold a round more than the route may use, so a route that goes on has a behaviour to play.
 */
const brewCellarmanBlocks = async (blocks: number) => {
  const done = behave.succeed();
  const wrong = behave.blocked('findings', 'An older test expects the wrong slug');
  const rounds = (): Behaviour[] => Array.from({ length: blocks + 1 }, () => done);
  const store = openSqliteEventStore(':memory:');
  try {
    const brewing = createBrewing({
      store,
      runner: fakeBrewerRunner({
        survey: [done],
        'survey-check': [done],
        map: [done],
        gauge: rounds(),
        red: rounds(),
        'taste-tests': rounds(),
        implement: [...Array.from({ length: blocks }, () => wrong), done],
        fine: [done],
        green: [done],
        mutants: [done],
        taste: [done],
        'open-pull-request': [done],
      }),
      recipes: loaded().recipes,
      clock: () => new Date('2026-11-10T12:00:00.000Z'),
    });
    assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
    const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
    assert.ok(brewing.command({ ...route, source: 'label' }));
    await brewing.drive();
    return [...brewing.events()];
  } finally {
    store.close();
  }
};

/** The steps `events` started, in order. */
const startedIn = (events: readonly Event[]): string[] =>
  events.flatMap((event) => (event.type === 'step.started' ? [event.stepId] : []));

/** The Gauger's round with the steps that follow it up to the Cellarman. */
const TO_CELLARMAN = ['gauge', 'red', 'taste-tests', 'implement'];
const FROM_FINER = ['fine', 'green', 'mutants', 'taste', 'open-pull-request'];

describe('the default deep-brew', () => {
  it("deep-brew loads with type brew and pint's steps from survey to the pull request", () => {
    const { brewers, checks } = loaded();
    const deep = found('deep-brew');
    const pint = found('pint');
    assert.equal(deep.type, 'brew');
    assert.deepEqual(deep.steps, [
      'survey',
      'survey-check',
      'map',
      'gauge',
      'red',
      'taste-tests',
      'implement',
      'fine',
      'blend',
      'green',
      'mutants',
      'taste',
      'open-pull-request',
    ]);
    // Every step but the final tasting and Brett's is Pint's: its brewer, its checks and its routes,
    // the test-design Taster of the Gauger's tests among them.
    assert.ok(pint.steps.includes('taste-tests'), pint.steps.join(', '));
    const tasting = new Set(['taste', ...(pint.children('taste') ?? [])]);
    const shared = pint.steps.filter((id) => !tasting.has(id));
    assert.deepEqual(
      deep.steps.filter((id) => id !== 'mutants' && id !== 'taste'),
      shared,
    );
    const shape = (recipe: string, of: Recipe, id: string) => ({
      brewer: brewers.find(recipe, id)?.brewer.name,
      checks: checks.find(recipe, id),
      proves: checks.proves(recipe, id),
      action: of.action(id),
      proven: of.proven(id),
      routes: WHYS.map((why) => [why, of.routesTo(id, why), of.maxRounds(id, why)]),
    });
    for (const id of shared) {
      assert.deepEqual(shape('deep-brew', deep, id), shape('pint', pint, id), id);
    }
    assert.deepEqual(checks.redProof('deep-brew'), checks.redProof('pint'));
  });

  it('deep-brew tastes through all seven diff lenses in one Taster step on the strong level', () => {
    const { brewers } = loaded();
    const deep = found('deep-brew');
    assert.equal(deep.children('taste'), undefined, 'one step, not a parallel group');
    const taste = brewers.find('deep-brew', 'taste') ?? assert.fail('no taste step');
    assert.equal(taste.brewer.name, 'taster');
    assert.equal(taste.brewer.model, 'strong');
    // The Taster's own effort, as three lenses together were measured.
    assert.equal(taste.brewer.effort, 'moderate');
    const diffLenses = readdirSync(join(FOEDRUM_DEFAULTS, 'lenses', 'diff'))
      .filter((file) => file.endsWith('.md'))
      .map((file) => `diff/${file.replace(/\.md$/, '')}`);
    assert.equal(diffLenses.length, 7);
    assert.deepEqual([...(taste.together ?? [])].sort(), diffLenses.sort());
  });

  it("deep-brew's Taster findings go back to the Cellarman, three rounds", () => {
    const { brewers } = loaded();
    const deep = found('deep-brew');
    assert.equal(brewers.find('deep-brew', 'taste')?.blocking, true);
    assert.equal(deep.routesTo('taste', 'findings'), 'implement');
    assert.equal(deep.maxRounds('taste', 'findings'), 3);
  });

  it("deep-brew's Cellarman findings about an older test go back to the Gauger, three rounds", () => {
    const deep = found('deep-brew');
    assert.equal(deep.routesTo('implement', 'findings'), 'gauge');
    assert.equal(deep.maxRounds('implement', 'findings'), 3);
  });

  it('deep-brew sends a Cellarman that finds an older test wrong a second time back to the Gauger again', async () => {
    const started = startedIn(await brewCellarmanBlocks(2));
    assert.deepEqual(started, [
      'survey',
      'survey-check',
      'map',
      ...TO_CELLARMAN,
      ...TO_CELLARMAN,
      ...TO_CELLARMAN,
      ...FROM_FINER,
    ]);
  });

  it('deep-brew sends a Cellarman that finds an older test wrong a third time back to the Gauger once more', async () => {
    const started = startedIn(await brewCellarmanBlocks(3));
    assert.deepEqual(started, [
      'survey',
      'survey-check',
      'map',
      ...TO_CELLARMAN,
      ...TO_CELLARMAN,
      ...TO_CELLARMAN,
      ...TO_CELLARMAN,
      ...FROM_FINER,
    ]);
  });

  it('deep-brew is Stuck with three rounds when the Cellarman finds an older test wrong a fourth time', async () => {
    const events = await brewCellarmanBlocks(4);
    assert.deepEqual(startedIn(events), [
      'survey',
      'survey-check',
      'map',
      ...TO_CELLARMAN,
      ...TO_CELLARMAN,
      ...TO_CELLARMAN,
      ...TO_CELLARMAN,
    ]);
    const lane = fold(events).batches.get('b1')?.lane;
    assert.equal(lane?.kind, 'stuck');
    const reason = lane?.kind === 'stuck' ? lane.reason : undefined;
    assert.deepEqual(
      reason?.kind === 'blocked'
        ? {
            stepId: reason.stepId,
            blockerKind: reason.blockerKind,
            rounds: reason.roundsOut?.rounds,
          }
        : reason,
      { stepId: 'implement', blockerKind: 'findings', rounds: 3 },
    );
  });

  it("deep-brew's failed green check goes back to the Cellarman, two rounds", () => {
    const deep = found('deep-brew');
    assert.equal(deep.routesTo('green', 'failed'), 'implement');
    assert.equal(deep.maxRounds('green', 'failed'), 2);
  });

  it("deep-brew keeps the pull request's two rounds back to the Cellarman: regression test", () => {
    const deep = found('deep-brew');
    assert.equal(deep.routesTo('open-pull-request', 'pull_request'), 'implement');
    assert.equal(deep.maxRounds('open-pull-request', 'pull_request'), 2);
  });

  it('deep-brew goes no further when the green checks still fail after two rounds back to the Cellarman', async () => {
    const done = behave.succeed();
    const store = openSqliteEventStore(':memory:');
    try {
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner({
          survey: [done],
          'survey-check': [done],
          map: [done],
          gauge: [done],
          red: [done],
          'taste-tests': [done],
          implement: [done, done, done, done],
          fine: [done, done, done, done],
          green: [behave.fail(false), behave.fail(false), behave.fail(false), done],
          mutants: [done],
          taste: [done],
          'open-pull-request': [done],
        }),
        recipes: loaded().recipes,
        clock: () => new Date('2026-11-10T12:00:00.000Z'),
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
      assert.ok(brewing.command({ ...route, source: 'label' }));
      await brewing.drive();
      const events = [...brewing.events()];
      const started = events.flatMap((event) =>
        event.type === 'step.started' ? [event.stepId] : [],
      );
      assert.equal(started.filter((step) => step === 'green').length, 3, started.join(', '));
      assert.equal(started.filter((step) => step === 'implement').length, 3, started.join(', '));
      assert.ok(!started.includes('mutants'), started.join(', '));
      assert.equal(fold(events).batches.get('b1')?.lane.kind, 'stuck');
    } finally {
      store.close();
    }
  });

  it('sends a failed green check back to the Cellarman a second time before the batch goes Stuck', async () => {
    const done = behave.succeed();
    const store = openSqliteEventStore(':memory:');
    try {
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner({
          survey: [done],
          'survey-check': [done],
          map: [done],
          gauge: [done],
          red: [done],
          'taste-tests': [done],
          implement: [done, done, done],
          fine: [done, done, done],
          green: [behave.fail(false), behave.fail(false), done],
          mutants: [done],
          taste: [done],
          'open-pull-request': [done],
        }),
        recipes: loaded().recipes,
        clock: () => new Date('2026-11-10T12:00:00.000Z'),
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
      assert.ok(brewing.command({ ...route, source: 'label' }));
      await brewing.drive();
      const started = [...brewing.events()].flatMap((event) =>
        event.type === 'step.started' ? [event.stepId] : [],
      );
      assert.equal(started.filter((step) => step === 'implement').length, 3, started.join(', '));
      assert.equal(started.at(-1), 'open-pull-request', started.join(', '));
    } finally {
      store.close();
    }
  });

  it('deep-brew goes no further when the Taster still has findings after three rounds back to the Cellarman', async () => {
    const done = behave.succeed();
    const changes = behave.blocked('findings', 'An Ordered sub-order holds nothing');
    const store = openSqliteEventStore(':memory:');
    try {
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner({
          survey: [done],
          'survey-check': [done],
          map: [done],
          gauge: [done],
          red: [done],
          'taste-tests': [done],
          implement: [done, done, done, done, done],
          fine: [done, done, done, done, done],
          green: [done, done, done, done, done],
          mutants: [done, done, done, done, done],
          taste: [changes, changes, changes, changes, done],
          'open-pull-request': [done],
        }),
        recipes: loaded().recipes,
        clock: () => new Date('2026-11-10T12:00:00.000Z'),
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
      assert.ok(brewing.command({ ...route, source: 'label' }));
      await brewing.drive();
      const events = [...brewing.events()];
      const started = events.flatMap((event) =>
        event.type === 'step.started' ? [event.stepId] : [],
      );
      assert.equal(started.filter((step) => step === 'taste').length, 4, started.join(', '));
      assert.equal(started.filter((step) => step === 'implement').length, 4, started.join(', '));
      assert.ok(!started.includes('open-pull-request'), started.join(', '));
      assert.equal(fold(events).batches.get('b1')?.lane.kind, 'stuck');
    } finally {
      store.close();
    }
  });

  it("deep-brew's Taster reads the Gauger's tests through the test-design lens after the red proof and before Cellarman (ADR 0463)", () => {
    const { brewers } = loaded();
    const deep = found('deep-brew');
    const steps = deep.steps;
    assert.equal(steps.indexOf('taste-tests'), steps.indexOf('red') + 1, steps.join(', '));
    assert.equal(steps.indexOf('implement'), steps.indexOf('taste-tests') + 1, steps.join(', '));
    const tests = brewers.find('deep-brew', 'taste-tests') ?? assert.fail('no taste-tests step');
    assert.equal(tests.brewer.name, 'taster');
    assert.deepEqual([...(tests.lenses?.keys() ?? [])], ['diff/test-design']);
    assert.equal(tests.blocking, true);
    assert.equal(deep.children('taste-tests'), undefined, 'one step, not a parallel group');
  });

  it("deep-brew's test-design findings go back to the Gauger, two rounds (ADR 0463)", () => {
    const deep = found('deep-brew');
    assert.ok(deep.steps.includes('taste-tests'), deep.steps.join(', '));
    assert.equal(deep.routesTo('taste-tests', 'findings'), 'gauge');
    assert.equal(deep.maxRounds('taste-tests', 'findings'), 2);
  });

  it('the final taste step still runs the test-design lens, for the tests Cellarman adds: regression test', () => {
    const taste = loaded().brewers.find('deep-brew', 'taste') ?? assert.fail('no taste step');
    assert.ok(taste.together?.includes('diff/test-design'), [...(taste.together ?? [])].join(', '));
    assert.equal(taste.together?.length, 7);
  });

  it("deep-brew's test-design Taster skips with the Gauger when the recipe is not test-first (ADR 0463)", async () => {
    const text = readFileSync(join(FOEDRUM_DEFAULTS, 'recipes', 'deep-brew.jsonc'), 'utf8').replace(
      '"name": "deep-brew",',
      '"name": "deep-brew", "testFirst": false,',
    );
    const result = loadRecipes({
      ...noFiles,
      recipes: [{ path: 'recipes/deep-brew.jsonc', text }],
    });
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const done = behave.succeed();
    const store = openSqliteEventStore(':memory:');
    try {
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner({
          map: [done],
          implement: [done],
          fine: [done],
          green: [done],
          mutants: [done],
          taste: [done],
          'open-pull-request': [done],
        }),
        recipes: result.recipes,
        clock: () => new Date('2026-11-10T12:00:00.000Z'),
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
      assert.ok(brewing.command({ ...route, source: 'label' }));
      await brewing.drive();
      const events = [...brewing.events()];
      assert.deepEqual(
        events.flatMap((event) => (event.type === 'step.skipped' ? [event.stepId] : [])),
        // The Blender is passed over after the Finer, as no conflict sent the batch to it.
        ['survey', 'survey-check', 'gauge', 'red', 'taste-tests', 'blend'],
      );
    } finally {
      store.close();
    }
  });

  it("sends the test-design Taster's findings back to the Gauger, and starts Cellarman only on tests it approves (ADR 0463)", async () => {
    const done = behave.succeed();
    const wrong = behave.blocked('findings', 'The test passes against a stub that returns false');
    const twice = (): Behaviour[] => [done, done];
    const store = openSqliteEventStore(':memory:');
    try {
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner({
          survey: [done],
          'survey-check': [done],
          map: [done],
          gauge: twice(),
          red: twice(),
          'taste-tests': [wrong, done],
          implement: [done],
          fine: [done],
          green: [done],
          mutants: [done],
          taste: [done],
          'open-pull-request': [done],
        }),
        recipes: loaded().recipes,
        clock: () => new Date('2026-11-10T12:00:00.000Z'),
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
      assert.ok(brewing.command({ ...route, source: 'label' }));
      await brewing.drive();
      const events = [...brewing.events()];
      assert.deepEqual(
        events.flatMap((event) => (event.type === 'step.started' ? [event.stepId] : [])),
        [
          'survey',
          'survey-check',
          'map',
          'gauge',
          'red',
          'taste-tests',
          'gauge',
          'red',
          'taste-tests',
          'implement',
          'fine',
          'green',
          'mutants',
          'taste',
          'open-pull-request',
        ],
      );
      assert.deepEqual(
        events.flatMap((event) =>
          event.type === 'step.scheduled' && event.route !== undefined
            ? [`${event.stepId}#${event.attempt} from ${event.route.from}`]
            : [],
        ),
        ['gauge#2 from taste-tests'],
      );
    } finally {
      store.close();
    }
  });

  it('deep-brew goes no further when the test-design Taster still has findings after two rounds back to the Gauger (ADR 0463)', async () => {
    const done = behave.succeed();
    const wrong = behave.blocked('findings', 'The test passes against a stub that returns false');
    const store = openSqliteEventStore(':memory:');
    try {
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner({
          survey: [done],
          'survey-check': [done],
          map: [done],
          gauge: [done, done, done],
          red: [done, done, done],
          'taste-tests': [wrong, wrong, wrong, done],
          // What a run that went on to the code would play, so it ends in the assertions below.
          implement: [done],
          fine: [done],
          green: [done],
          mutants: [done],
          taste: [done],
          'open-pull-request': [done],
        }),
        recipes: loaded().recipes,
        clock: () => new Date('2026-11-10T12:00:00.000Z'),
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
      assert.ok(brewing.command({ ...route, source: 'label' }));
      await brewing.drive();
      const events = [...brewing.events()];
      const started = events.flatMap((event) =>
        event.type === 'step.started' ? [event.stepId] : [],
      );
      assert.equal(started.filter((step) => step === 'taste-tests').length, 3, started.join(', '));
      assert.equal(started.filter((step) => step === 'gauge').length, 3, started.join(', '));
      assert.ok(!started.includes('implement'), started.join(', '));
      assert.equal(fold(events).batches.get('b1')?.lane.kind, 'stuck');
    } finally {
      store.close();
    }
  });

  it("deep-brew's Brett step blocks and its survivors go back to the Gauger, one round", () => {
    const { brewers } = loaded();
    const deep = found('deep-brew');
    const mutants = brewers.find('deep-brew', 'mutants') ?? assert.fail('no mutants step');
    assert.equal(mutants.brewer.name, 'brett');
    assert.equal(mutants.blocking, true);
    assert.equal(deep.routesTo('mutants', 'findings'), 'gauge');
    assert.equal(deep.maxRounds('mutants', 'findings'), 1);
    // Brett before the Taster: a survivor round writes the code again, never past a Taster's fixes.
    assert.ok(deep.steps.indexOf('mutants') < deep.steps.indexOf('taste'));
  });

  it("starts the Gauger a survivor sent back on the code, and Cellarman's again at the red proof's tip (ADR 1798d)", async () => {
    const { recipes } = loaded();
    const store = openSqliteEventStore(':memory:');
    // The second round's Gauger, Cellarman and Finer each leave a commit of their own, as real ones
    // do: a Cellarman round that commits nothing goes back to the Tasters, and a Finer that commits
    // nothing on a tree green passed on skips green. A Gauger round runs its red proof
    // whatever its tip. This test is about the round after a survivor, where red and green run again.
    const manager = fakeWorktrees({
      tips: {
        'foedrum/b1/gauge/2': 'd'.repeat(40),
        'foedrum/b1/implement/2': 'b'.repeat(40),
        'foedrum/b1/fine/2': 'c'.repeat(40),
      },
    });
    const done = behave.succeed();
    const survived = behave.writes(
      outDoc({
        status: 'blocked',
        summary:
          'the tests let a mutant survive: src/a.ts:3: - if (n >= 1) / + if (n > 1): off by one',
        assumptions: [],
        blockerKind: 'findings',
      }),
    );
    const twice = (): Behaviour[] => [done, done];
    const scripts: Record<string, Behaviour[]> = {
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: twice(),
      red: twice(),
      'taste-tests': twice(),
      implement: twice(),
      fine: twice(),
      green: twice(),
      mutants: [survived, done],
      taste: [done],
      'open-pull-request': [done],
    };
    const clock = () => new Date('2026-11-10T12:00:00.000Z');
    const driver = await openDriver({
      store,
      runner: fakeBrewerRunner(({ ref }) => scripts[ref.stepId]?.shift()),
      worktrees: [{ repo: 'acme/api', base: 'origin/main', manager }],
      recipes,
      limits: () => defaultLimits,
      clock,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
    });
    try {
      const intake = createCommandLog({ store, recipes });
      intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, clock());
      const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
      assert.equal(intake.issue({ ...route, source: 'label' }, clock()).kind, 'accepted');
      await driver.drive();
    } finally {
      driver.close();
    }
    const creates = manager.calls.flatMap((call) =>
      call.kind === 'create' ? [`${call.ref.stepId}#${call.ref.attempt} ${call.base}`] : [],
    );
    // On the code Brett tested, never at the Gauger's own success before it: the tests that catch
    // the survivor are written on the tree the survivor is in: Brett's own branch, whose blocked end
    // recorded a tip, and not the task tree (green/1) a start without that rule would take.
    assert.equal(creates[10], 'gauge#2 refs/heads/foedrum/b1/mutants/1', creates.join('\n'));
    assert.deepEqual(
      [...creates.slice(9, 10), ...creates.slice(11)],
      [
        'mutants#1 refs/heads/foedrum/b1/green/1',
        'red#2 refs/heads/foedrum/b1/gauge/2',
        // The Taster of the new tests reads them again before the code is written.
        'taste-tests#2 refs/heads/foedrum/b1/red/2',
        'implement#2 refs/heads/foedrum/b1/taste-tests/2',
        'fine#2 refs/heads/foedrum/b1/implement/2',
        'green#2 refs/heads/foedrum/b1/fine/2',
        'mutants#2 refs/heads/foedrum/b1/green/2',
        'taste#1 refs/heads/foedrum/b1/mutants/2',
      ],
    );
    const events = store.eventsAfter(0).map(({ event }) => event);
    const started = events.flatMap((event) =>
      event.type === 'step.started' ? [event.stepId] : [],
    );
    assert.equal(started.at(-1), 'open-pull-request');
    assert.equal(fold(events).batches.get('b1')?.steps.get('mutants')?.attempts.size, 2);
    store.close();
  });

  it('reads the number of mutants send-backs from the recipe, default 1', async () => {
    const { recipes } = loaded();
    const store = openSqliteEventStore(':memory:');
    const manager = fakeWorktrees({
      tips: {
        'foedrum/b1/gauge/2': 'd'.repeat(40),
        'foedrum/b1/implement/2': 'b'.repeat(40),
        'foedrum/b1/fine/2': 'c'.repeat(40),
        'foedrum/b1/gauge/3': 'e'.repeat(40),
        'foedrum/b1/implement/3': 'f'.repeat(40),
        'foedrum/b1/fine/3': '9'.repeat(40),
      },
    });
    const done = behave.succeed();
    const survived = () =>
      behave.writes(
        outDoc({
          status: 'blocked',
          summary:
            'the tests let a mutant survive: src/a.ts:3: - if (n >= 1) / + if (n > 1): off by one',
          assumptions: [],
          blockerKind: 'findings',
        }),
      );
    // Every script holds a round more than one send-back uses, so a recipe that allows more has a
    // behaviour to play.
    const rounds = (): Behaviour[] => [done, done, done];
    const scripts: Record<string, Behaviour[]> = {
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: rounds(),
      red: rounds(),
      'taste-tests': rounds(),
      implement: rounds(),
      fine: rounds(),
      green: rounds(),
      mutants: [survived(), survived(), survived()],
      taste: [done],
      'open-pull-request': [done],
    };
    const clock = () => new Date('2026-11-10T12:00:00.000Z');
    const driver = await openDriver({
      store,
      runner: fakeBrewerRunner(({ ref }) => scripts[ref.stepId]?.shift()),
      worktrees: [{ repo: 'acme/api', base: 'origin/main', manager }],
      recipes,
      limits: () => defaultLimits,
      clock,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
    });
    try {
      const intake = createCommandLog({ store, recipes });
      intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, clock());
      const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
      assert.equal(intake.issue({ ...route, source: 'label' }, clock()).kind, 'accepted');
      await driver.drive();
    } finally {
      driver.close();
    }
    const events = store.eventsAfter(0).map(({ event }) => event);
    const started = events.flatMap((event) =>
      event.type === 'step.started' ? [event.stepId] : [],
    );
    // The shipped recipe allows the one send-back: the Gauger ran twice, Brett twice, and the
    // survivors left at the cap did not send the batch back again.
    assert.equal(started.filter((id) => id === 'mutants').length, 2, started.join(', '));
    assert.equal(started.filter((id) => id === 'gauge').length, 2, started.join(', '));
    store.close();
  });

  it('a sub-order may name deep-brew', () => {
    const { brewers } = loaded();
    const plan = brewers.find('mash', 'plan') ?? assert.fail('mash has no plan step');
    const choice = plan.choices?.find(({ name }) => name === 'deep-brew');
    assert.equal(choice?.type, 'brew');
    // Chosen by what a change can reach, never by its size.
    assert.match(choice.description, /reach/);
    const subOrder = {
      id: 'api',
      title: 'Build the API',
      repo: 'acme/api',
      size: { lines: 200, mechanism: 'one handler' },
      doneWhen: ['a test passes'],
      touches: [{ path: 'src/api.ts' }],
      recipe: 'deep-brew',
      why: 'it reaches every caller',
      ready: true,
    };
    const frontmatter = { status: 'done', summary: 'A plan', subOrders: [subOrder] };
    const ending = settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: `---\n${JSON.stringify(frontmatter)}\n---\nA plan\n`,
        denials: 0,
        deniedTools: [],
        turns: 3,
      },
      attemptLimits(
        plan.brewer,
        undefined,
        plan.blocking,
        undefined,
        plan.choices?.map(({ name }) => name),
      ),
    );
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });
});

describe("the default Gauger on a Brett step's route (ADR 0366)", () => {
  it('adds a test per surviving mutant that fails for the missing behaviour and would catch it', () => {
    const gauge = shippedBrewer('gauger');
    const sentences = gauge.instructions.split(/(?<=\.)\s+/);
    const survivors = sentences.filter((sentence) => /surviv/i.test(sentence));
    assert.ok(
      survivors.some(
        (sentence) =>
          /\{route\}/.test(sentence) &&
          /a test (for|per) each|each surviv/i.test(sentence) &&
          /fails? for the missing behaviour/i.test(sentence) &&
          /catch/i.test(sentence),
      ),
      survivors.join('\n') || 'the Gauger says nothing of surviving mutants',
    );
  });
});

describe("the default Gauger on a test-design Taster's route (ADR 0463)", () => {
  it('says the findings in {route} of a Taster are about its own tests, which it changes', () => {
    const gauge = shippedBrewer('gauger');
    const sentences = gauge.instructions.split(/(?<=\.)\s+/);
    const tasters = sentences.filter((sentence) => /Taster/.test(sentence));
    assert.ok(
      tasters.some(
        (sentence) =>
          /\{route\}/.test(sentence) &&
          /your (own )?tests/i.test(sentence) &&
          /(change|fix|update|rewrite)/i.test(sentence),
      ),
      tasters.join('\n') || 'the Gauger says nothing of a Taster that reads its tests',
    );
  });
});
