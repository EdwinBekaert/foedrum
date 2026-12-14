// Nip and the Gauger, Foedrum's default test-first recipe and brewer: a Brewery without files of
// its own plans Nip's steps from the defaults, and the Gauger's prompt holds the test-design lens's
// checklist, passed in as an input.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { earlierFindingsInput, earlierRoundsOf } from '../../src/brewers/attempt-rounds.ts';
import { groupOfStep, routeInput, routeOf } from '../../src/brewers/attempt-routes.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import type { PromptInput } from '../../src/brewers/prompt.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { AttemptLimits } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type Command, decide } from '../../src/engine/decide.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { freeCapacity } from '../../src/engine/intake.ts';
import { lensRounds } from '../../src/engine/lens-rounds.ts';
import { pullRequestText, stepReports } from '../../src/engine/pull-request.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event, GravityReading } from '../../src/schemas/events.ts';
import { Disposition, OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { z } from '../../src/schemas/zod.ts';
import { createBrewing, defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { type Behaviour, behave, fakeBrewerRunner, outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { claudeModels } from '../helpers/models.ts';
import { stored } from '../helpers/stored-finding.ts';

// A Brewery with no recipes/, brewers/ or lenses/ of its own: a folder that does not exist has
// none, so only Foedrum's defaults load.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const valid = (result: LoadedRecipes) => {
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

/**
 * The Maltster's map step of batch `batchId` finished, its out doc in its worktree: the
 * Gauger, Cellarman and the Finer read it as an input.
 */
const mapped = (batchId: string): Event[] => {
  const ref = { batchId, stepId: 'map', attempt: 1 };
  const path = join('/work', 'map-1');
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-10-21T13:00:00.000Z' }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      session: { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', agent: 'claude_sub', worktree: path },
      worktree: {
        repo: 'acme/api',
        path,
        branch: `foedrum/${batchId}/map/1`,
        commit: 'c'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Mapped', assumptions: [] },
      },
    }),
  ];
};

/** The out doc `mapped` leaves in the map step's worktree; no other file is there. */
const MAP_DOC =
  '---\n{ "status": "done", "summary": "Mapped", "assumptions": [] }\n---\n## Code\n- src/cli/status.ts:40-72 \u2014 prints each batch\n';
const readMap = (file: string): OutDocRead =>
  file === join('/work', 'map-1', 'map.md') ? { kind: 'text', text: MAP_DOC } : { kind: 'missing' };

/** The events of an order brewed with the default Nip, as the fake runner plays its steps. */
const brewNipEvents = async (
  scripts: Record<string, readonly Behaviour[]>,
  limits?: (stepId: string) => AttemptLimits,
): Promise<Event[]> => {
  const store = openSqliteEventStore(':memory:');
  try {
    const brewing = createBrewing({
      store,
      runner: fakeBrewerRunner({ map: [behave.succeed()], ...scripts }),
      recipes: valid(loadRecipes(noFiles)).recipes,
      clock: () => new Date('2026-10-21T12:00:00.000Z'),
      ...(limits === undefined ? {} : { limits }),
    });
    assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
    assert.ok(
      brewing.command({
        kind: 'route',
        batchId: 'b1',
        recipe: 'nip',
        reason: 'label',
        source: 'label',
      }),
    );
    await brewing.drive();
    return [...brewing.events()];
  } finally {
    store.close();
  }
};

/** The steps an order brewed with the default Nip started, in order, as the fake runner plays them. */
const brewNip = async (scripts: Record<string, readonly Behaviour[]>): Promise<string[]> =>
  (await brewNipEvents(scripts)).flatMap((event) =>
    event.type === 'step.started' ? [event.stepId] : [],
  );

/**
 * An order brewed with the default Nip whose Cellarman finds an older test wrong `blocks` times
 * before it would pass: each block sends the batch back through the Gauger, and the scripts hold
 * a round more than the route may use, so a route that goes on has a behaviour to play.
 */
const brewCellarmanBlocks = (blocks: number): Promise<Event[]> => {
  const done = behave.succeed();
  const wrong = behave.blocked('findings', 'An older test expects the wrong slug');
  const rounds = (): Behaviour[] => Array.from({ length: blocks + 1 }, () => done);
  return brewNipEvents({
    survey: [done],
    'survey-check': [done],
    map: [done],
    gauge: rounds(),
    red: rounds(),
    'taste-tests': rounds(),
    implement: [...Array.from({ length: blocks }, () => wrong), done],
    fine: [done],
    green: [done],
    correctness: [done],
    acceptance: [done],
    security: [done],
    'design-conformance': [done],
    'open-pull-request': [done],
  });
};

/** The steps `events` started, in order. */
const startedIn = (events: readonly Event[]): string[] =>
  events.flatMap((event) => (event.type === 'step.started' ? [event.stepId] : []));

/** The Gauger's round with the steps that follow it up to the Cellarman. */
const TO_CELLARMAN = ['gauge', 'red', 'taste-tests', 'implement'];
const FROM_FINER = [
  'fine',
  'green',
  'correctness',
  'acceptance',
  'security',
  'design-conformance',
  'open-pull-request',
];

describe('the default Nip', () => {
  it('a batch with no map has its first step propose one and brews with it', async () => {
    // The recipe's line: survey and its check before the Gauger. That a survey ends without a
    // session, that its check reads the proposed map and that the red proof proves from it are
    // survey.test.ts's, check-runner-survey.test.ts's and serve-test-first.test.ts's.
    const done = behave.succeed();
    const started = await brewNip({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done],
      red: [done],
      'taste-tests': [done],
      implement: [done],
      fine: [done],
      green: [done],
      correctness: [done],
      acceptance: [done],
      security: [done],
      'design-conformance': [done],
      'open-pull-request': [done],
    });
    assert.deepEqual(started.slice(0, 4), ['survey', 'survey-check', 'map', 'gauge']);
    // The survey's check read the map before the Gauger, and the batch brewed to its pull request.
    assert.equal(started.at(-1), 'open-pull-request');
  });

  it("a recipe that is not test-first runs no survey and no Taster of the Gauger's tests", async () => {
    // Nip with testFirst off, as a Brewery's own copy of it may be.
    const nipText = readFileSync(join(FOEDRUM_DEFAULTS, 'recipes', 'nip.jsonc'), 'utf8').replace(
      '"name": "nip",',
      '"name": "nip", "testFirst": false,',
    );
    const files = { ...noFiles, recipes: [{ path: 'recipes/nip.jsonc', text: nipText }] };
    const store = openSqliteEventStore(':memory:');
    try {
      const done = behave.succeed();
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner({
          map: [done],
          implement: [done],
          fine: [done],
          green: [done],
          correctness: [done],
          acceptance: [done],
          security: [done],
          'design-conformance': [done],
          'open-pull-request': [done],
        }),
        recipes: valid(loadRecipes(files)).recipes,
        clock: () => new Date('2026-10-21T12:00:00.000Z'),
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      const route = { kind: 'route', batchId: 'b1', recipe: 'nip', reason: 'label' } as const;
      assert.ok(brewing.command({ ...route, source: 'label' }));
      await brewing.drive();
      const events = [...brewing.events()];
      assert.deepEqual(
        events.flatMap((event) => (event.type === 'step.skipped' ? [event.stepId] : [])),
        // The test-design Taster reads the Gauger's tests, so it is skipped with them. The Blender
        // is passed over after the Finer, as no conflict sent the batch to it.
        ['survey', 'survey-check', 'gauge', 'red', 'taste-tests', 'blend'],
      );
      assert.deepEqual(
        events.flatMap((event) => (event.type === 'step.started' ? [event.stepId] : [])),
        [
          'map',
          'implement',
          'fine',
          'green',
          'correctness',
          'acceptance',
          'security',
          'design-conformance',
          'open-pull-request',
        ],
      );
    } finally {
      store.close();
    }
  });

  it('sends a Cellarman that finds a test wrong back to the Gauger, once (ADR 0017, ADR 0064)', async () => {
    const done = behave.succeed();
    const started = await brewNip({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done, done],
      red: [done, done],
      'taste-tests': [done, done],
      implement: [behave.blocked('findings', 'The test expects the wrong slug'), done],
      fine: [done, done],
      green: [done],
      correctness: [done],
      acceptance: [done],
      security: [done],
      'design-conformance': [done],
      'open-pull-request': [done],
    });
    assert.deepEqual(started, [
      'survey',
      'survey-check',
      'map',
      'gauge',
      'red',
      'taste-tests',
      'implement',
      'gauge',
      'red',
      'taste-tests',
      'implement',
      'fine',
      'green',
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
      'open-pull-request',
    ]);
  });

  it('sends a Cellarman that finds an older test wrong a second time back to the Gauger again', async () => {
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

  it('sends a Cellarman that finds an older test wrong a third time back to the Gauger once more', async () => {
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

  it('is Stuck with three rounds when the Cellarman finds an older test wrong a fourth time', async () => {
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

  it('sends a Cellarman whose change fails the green checks back to try again, once', async () => {
    const done = behave.succeed();
    const started = await brewNip({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done],
      red: [done],
      'taste-tests': [done],
      implement: [done, done],
      fine: [done, done],
      green: [behave.fail(false), done],
      correctness: [done],
      acceptance: [done],
      security: [done],
      'design-conformance': [done],
      'open-pull-request': [done],
    });
    assert.deepEqual(started, [
      'survey',
      'survey-check',
      'map',
      'gauge',
      'red',
      'taste-tests',
      'implement',
      'fine',
      'green',
      'implement',
      'fine',
      'green',
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
      'open-pull-request',
    ]);
  });

  it('sends a Cellarman whose change fails the green checks twice back to try again a second time', async () => {
    const done = behave.succeed();
    const started = await brewNip({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done],
      red: [done],
      'taste-tests': [done],
      implement: [done, done, done],
      fine: [done, done, done],
      green: [behave.fail(false), behave.fail(false), done],
      correctness: [done],
      acceptance: [done],
      security: [done],
      'design-conformance': [done],
      'open-pull-request': [done],
    });
    assert.deepEqual(started, [
      'survey',
      'survey-check',
      'map',
      'gauge',
      'red',
      'taste-tests',
      'implement',
      'fine',
      'green',
      'implement',
      'fine',
      'green',
      'implement',
      'fine',
      'green',
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
      'open-pull-request',
    ]);
  });

  it('goes no further when the green checks still fail after two rounds back to Cellarman', async () => {
    const done = behave.succeed();
    const events = await brewNipEvents({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done],
      red: [done],
      'taste-tests': [done],
      implement: [done, done, done, done],
      fine: [done, done, done, done],
      green: [behave.fail(false), behave.fail(false), behave.fail(false), done],
      correctness: [done],
      acceptance: [done],
      security: [done],
      'design-conformance': [done],
      'open-pull-request': [done],
    });
    const started = events.flatMap((event) =>
      event.type === 'step.started' ? [event.stepId] : [],
    );
    assert.equal(started.filter((step) => step === 'green').length, 3, started.join(', '));
    assert.equal(started.filter((step) => step === 'implement').length, 3, started.join(', '));
    assert.ok(!started.includes('correctness'), started.join(', '));
    assert.equal(fold(events).batches.get('b1')?.lane.kind, 'stuck');
  });

  it("records a failed green check's route so the Cellarman's second attempt reads the failing test (#341, ADR 0128)", async () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const done = behave.succeed();
      const failing: GravityReading = {
        result: 'exited',
        durationMs: 0,
        check: 'test',
        command: 'npm test',
        exitCode: 1,
        tail: 'not ok 3 - status --json prints the batches',
      };
      const scripts: Record<string, Behaviour[]> = {
        survey: [done],
        'survey-check': [done],
        map: [done],
        gauge: [done],
        red: [done],
        'taste-tests': [done],
        implement: [done, done],
        fine: [done, done],
        green: [behave.read([failing]), done],
        correctness: [done],
        acceptance: [done],
        security: [done],
        'design-conformance': [done],
        'open-pull-request': [done],
      };
      const { brewers, recipes } = valid(loadRecipes(noFiles));
      // What each attempt of implement would be told about why it runs, when it starts.
      const told: (PromptInput | undefined)[] = [];
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner((attempt) => {
          const { stepId } = attempt.ref;
          if (stepId === 'implement') {
            const batch = fold(brewing.events()).batches.get('b1');
            assert.ok(batch !== undefined);
            const outDocOf = (id: string) => brewers.find('nip', id)?.brewer.output.doc;
            const route = routeOf(batch, attempt.ref, outDocOf);
            told.push(route === undefined ? undefined : routeInput(route));
          }
          return scripts[stepId]?.shift();
        }),
        recipes,
        clock: () => new Date('2026-10-21T12:00:00.000Z'),
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      assert.ok(
        brewing.command({
          kind: 'route',
          batchId: 'b1',
          recipe: 'nip',
          reason: 'label',
          source: 'label',
        }),
      );
      await brewing.drive();
      assert.equal(told.length, 2);
      assert.equal(told[0], undefined, 'the first attempt was told why it runs again');
      assert.deepEqual(told[1]?.source, {
        kind: 'route',
        step: 'implement',
        from: 'green',
        why: 'failed',
      });
      assert.match(told[1]?.text ?? '', /the check "test" \(npm test\) failed with exit code 1/);
      assert.match(told[1]?.text ?? '', /not ok 3 - status --json prints the batches/);
    } finally {
      store.close();
    }
  });

  it('goes no further when the red proof refuses the tests a second time', async () => {
    const done = behave.succeed();
    const started = await brewNip({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done, done, done],
      red: [behave.fail(false), behave.fail(false), done],
      implement: [done],
      fine: [done, done],
    });
    assert.deepEqual(started, ['survey', 'survey-check', 'map', 'gauge', 'red', 'gauge', 'red']);
  });

  it('sends a Gauger whose tests the red proof refuses back to write them again, once', async () => {
    const done = behave.succeed();
    const started = await brewNip({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done, done],
      red: [behave.fail(false), done],
      'taste-tests': [done],
      implement: [done],
      fine: [done, done],
      green: [done],
      correctness: [done],
      acceptance: [done],
      security: [done],
      'design-conformance': [done],
      'open-pull-request': [done],
    });
    assert.deepEqual(started, [
      'survey',
      'survey-check',
      'map',
      'gauge',
      'red',
      'gauge',
      'red',
      'taste-tests',
      'implement',
      'fine',
      'green',
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
      'open-pull-request',
    ]);
  });

  it("gives Cellarman the Gauger's out doc and the testsUnchanged guard, and both brewers commit", () => {
    const { brewers } = valid(loadRecipes(noFiles));
    const cellarman = brewers.find('nip', 'implement')?.brewer;
    assert.ok(cellarman !== undefined, 'nip has no implement step');
    assert.ok(cellarman.guards.includes('testsUnchanged'), JSON.stringify(cellarman.guards));
    assert.ok(
      cellarman.inputs.some(({ from }) => from === 'step:gauge'),
      JSON.stringify(cellarman.inputs),
    );
    for (const step of ['gauge', 'implement']) {
      const brewer = brewers.find('nip', step)?.brewer;
      assert.equal(brewer?.produces, 'commits', step);
      assert.ok(brewer.guards.includes('requiresCommits'), step);
    }
  });

  it('simplifies the change with the Finer after Cellarman and before green, keeping the red proof tests (ADR 0166)', () => {
    const { brewers, recipes } = valid(loadRecipes(noFiles));
    const steps = recipes.find('nip')?.steps ?? [];
    assert.equal(steps.indexOf('fine'), steps.indexOf('implement') + 1, steps.join(', '));
    // The Blender, which runs only when a conflict route sends the batch to it, sits between.
    assert.equal(steps.indexOf('blend'), steps.indexOf('fine') + 1, steps.join(', '));
    assert.equal(steps.indexOf('green'), steps.indexOf('blend') + 1, steps.join(', '));
    const finer = brewers.find('nip', 'fine')?.brewer;
    assert.equal(finer?.name, 'finer-fine');
    assert.equal(finer.produces, 'commits');
    assert.ok(finer.guards.includes('testsUnchanged'), JSON.stringify(finer.guards));
  });

  it("gives nip's correctness Taster no polish input, nip having no polish step (ADR 1510): regression test", () => {
    const { brewers, recipes } = valid(loadRecipes(noFiles));
    const found = brewers.find('nip', 'correctness') ?? assert.fail('nip has no correctness');
    const steps = recipes.find('nip')?.steps ?? [];
    const batch = fold([
      eventBuilders['batch.ordered']({
        batchId: '31-1',
        order: { issue: 31 },
        routeBy: '2026-12-06T13:00:00.000Z',
      }),
    ]).batches.get('31-1');
    assert.ok(batch !== undefined);
    const names = inputsOf(
      found.brewer.inputs,
      batch,
      (id) => brewers.find('nip', id),
      'tasting',
      found.lenses,
      undefined,
      [],
      false,
      undefined,
      undefined,
      (id) => steps.includes(id),
    ).map(({ name }) => name);
    assert.ok(names.includes('order'), names.join(', '));
    assert.ok(!names.includes('polish'), names.join(', '));
  });

  it("has Cellarman write the pull request's sections, its out doc schema pullRequest (ADR 0167)", () => {
    const { brewers } = valid(loadRecipes(noFiles));
    assert.equal(brewers.find('nip', 'implement')?.brewer.output.schema, 'pullRequest');
  });

  it('has the Gauger name its new tests and regression tests, its out doc schema gauge (ADR 0170)', () => {
    const { brewers } = valid(loadRecipes(noFiles));
    assert.equal(brewers.find('nip', 'gauge')?.brewer.output.schema, 'gauge');
  });

  it("plans Nip's steps from the defaults in a Brewery without its own nip.jsonc and gauger.md", () => {
    const loaded = valid(loadRecipes(noFiles));
    assert.deepEqual(loaded.recipes.find('nip')?.steps, [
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
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
      'open-pull-request',
    ]);
    assert.equal(loaded.brewers.find('nip', 'gauge')?.brewer.name, 'gauger');
    assert.equal(loaded.brewers.find('nip', 'implement')?.brewer.name, 'cellarman');
    // After green, four Tasters review side by side, through the correctness, acceptance, security
    // and design conformance lenses, and every finding of each sends the batch back.
    assert.deepEqual(loaded.recipes.find('nip')?.children('taste'), [
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
    ]);
    for (const lens of ['correctness', 'acceptance']) {
      const taste = loaded.brewers.find('nip', lens);
      assert.equal(taste?.brewer.name, 'taster', lens);
      assert.deepEqual([...(taste?.lenses?.keys() ?? [])], [`diff/${lens}`]);
      assert.equal(taste?.blocking, true, lens);
    }
    assert.deepEqual(loaded.checks.redProof('nip'), { id: 'red', of: 'gauge' });
    for (const path of [
      'defaults/recipes/nip.jsonc',
      'defaults/brewers/gauger.md',
      'defaults/brewers/cellarman.md',
      'defaults/brewers/finer-fine.md',
      'defaults/brewers/taster.md',
      'defaults/lenses/diff/correctness.md',
      'defaults/lenses/diff/acceptance.md',
    ]) {
      assert.ok(loaded.defaults.includes(path), `${path} is not in ${loaded.defaults.join(', ')}`);
    }
  });

  it("routes every Taster's findings back to Cellarman along the taste group's route, three times at most (ADR 0354)", () => {
    const nip = valid(loadRecipes(noFiles)).recipes.find('nip');
    for (const taster of ['correctness', 'acceptance', 'security', 'design-conformance']) {
      assert.equal(nip?.routesTo(taster, 'findings'), 'implement', taster);
      assert.equal(nip.maxRounds(taster, 'findings'), 3, taster);
    }
  });

  it('sends a failed green check back to Cellarman along a route of two rounds, one per pass through green', () => {
    const nip = valid(loadRecipes(noFiles)).recipes.find('nip');
    assert.equal(nip?.routesTo('green', 'failed'), 'implement');
    assert.equal(nip.maxRounds('green', 'failed'), 2);
  });

  it("keeps the test-design Taster's two rounds back to the Gauger when the other routes get more: regression test", () => {
    const nip = valid(loadRecipes(noFiles)).recipes.find('nip');
    assert.equal(nip?.routesTo('taste-tests', 'findings'), 'gauge');
    assert.equal(nip.maxRounds('taste-tests', 'findings'), 2);
  });

  it("keeps the pull request's two rounds back to Cellarman when the other routes get more: regression test", () => {
    const nip = valid(loadRecipes(noFiles)).recipes.find('nip');
    assert.equal(nip?.routesTo('open-pull-request', 'pull_request'), 'implement');
    assert.equal(nip.maxRounds('open-pull-request', 'pull_request'), 2);
  });

  it('tastes through the security lens beside correctness and acceptance, advisory (ADR 0306)', () => {
    const { brewers, recipes } = valid(loadRecipes(noFiles));
    const security = brewers.find('nip', 'security');
    assert.equal(security?.brewer.name, 'taster');
    assert.deepEqual([...(security.lenses?.keys() ?? [])], ['diff/security']);
    // Its findings go back along the group's route, as every Taster's do.
    assert.equal(security.blocking, true);
    assert.equal(recipes.find('nip')?.routesTo('security', 'findings'), 'implement');
  });

  it('nip tastes through design conformance', () => {
    const { brewers, defaults, recipes } = valid(loadRecipes(noFiles));
    const nip = recipes.find('nip');
    assert.equal(nip?.children('taste')?.at(-1), 'design-conformance');
    const conformance = brewers.find('nip', 'design-conformance');
    assert.equal(conformance?.brewer.name, 'taster');
    assert.deepEqual([...(conformance.lenses?.keys() ?? [])], ['diff/design-conformance']);
    assert.ok(defaults.includes('defaults/lenses/diff/design-conformance.md'), defaults.join(', '));
    // Its findings go back along the group's route, as every Taster's do.
    assert.equal(conformance.blocking, true);
    assert.equal(nip.routesTo('design-conformance', 'findings'), 'implement');
  });

  it("a Taster reads the Gauger's tests through the test-design lens after the red proof and before Cellarman (ADR 0463)", () => {
    const { brewers, recipes } = valid(loadRecipes(noFiles));
    const nip = recipes.find('nip');
    const steps = nip?.steps ?? [];
    assert.equal(steps.indexOf('taste-tests'), steps.indexOf('red') + 1, steps.join(', '));
    assert.equal(steps.indexOf('implement'), steps.indexOf('taste-tests') + 1, steps.join(', '));
    const tests = brewers.find('nip', 'taste-tests');
    assert.equal(tests?.brewer.name, 'taster');
    assert.deepEqual([...(tests?.lenses?.keys() ?? [])], ['diff/test-design']);
    assert.equal(tests?.blocking, true);
    // A step of its own, not a parallel group.
    assert.equal(nip?.children('taste-tests'), undefined);
  });

  it("the four Tasters after green are still the taste group's children, none through the test-design lens: regression test", () => {
    const { brewers, recipes } = valid(loadRecipes(noFiles));
    const children = recipes.find('nip')?.children('taste') ?? [];
    assert.deepEqual(children, ['correctness', 'acceptance', 'security', 'design-conformance']);
    for (const child of children) {
      assert.equal(brewers.find('nip', child)?.lenses?.has('diff/test-design'), false, child);
    }
  });

  it("sends the test-design Taster's findings back to the Gauger, twice at most (ADR 0463)", () => {
    const nip = valid(loadRecipes(noFiles)).recipes.find('nip') ?? assert.fail('no recipe nip');
    assert.ok(nip.steps.includes('taste-tests'), nip.steps.join(', '));
    assert.equal(nip.routesTo('taste-tests', 'findings'), 'gauge');
    assert.equal(nip.maxRounds('taste-tests', 'findings'), 2);
  });

  it("has the Gauger write its tests again when the test-design Taster's findings send the batch back, and Cellarman only after it approves (ADR 0463)", async () => {
    const done = behave.succeed();
    const events = await brewNipEvents({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done, done],
      red: [done, done],
      'taste-tests': [behave.blocked('findings', 'The test passes against a stub'), done],
      implement: [done],
      fine: [done],
      green: [done],
      correctness: [done],
      acceptance: [done],
      security: [done],
      'design-conformance': [done],
      'open-pull-request': [done],
    });
    const started = events.flatMap((event) =>
      event.type === 'step.started' ? [event.stepId] : [],
    );
    assert.deepEqual(started, [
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
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
      'open-pull-request',
    ]);
    const routes = events.flatMap((event) =>
      event.type === 'step.scheduled' && event.route !== undefined
        ? [`${event.stepId}#${event.attempt} from ${event.route.from}`]
        : [],
    );
    assert.deepEqual(routes, ['gauge#2 from taste-tests']);
  });

  it('nip goes no further when the test-design Taster still has findings after two rounds back to the Gauger (ADR 0463)', async () => {
    const done = behave.succeed();
    const wrong = behave.blocked('findings', 'The test passes against a stub');
    const events = await brewNipEvents({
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
      correctness: [done],
      acceptance: [done],
      security: [done],
      'design-conformance': [done],
      'open-pull-request': [done],
    });
    const started = events.flatMap((event) =>
      event.type === 'step.started' ? [event.stepId] : [],
    );
    assert.equal(started.filter((step) => step === 'taste-tests').length, 3, started.join(', '));
    assert.equal(started.filter((step) => step === 'gauge').length, 3, started.join(', '));
    assert.ok(!started.includes('implement'), started.join(', '));
    assert.equal(fold(events).batches.get('b1')?.lane.kind, 'stuck');
  });

  it("nip's four Tasters start side by side and take one place of the Brewery's concurrency (ADR 0343)", async () => {
    const done = behave.succeed();
    const events = await brewNipEvents({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done],
      red: [done],
      'taste-tests': [done],
      implement: [done],
      fine: [done],
      green: [done],
      correctness: [done],
      acceptance: [done],
      security: [done],
      'design-conformance': [done],
      'open-pull-request': [done],
    });
    const tasters = new Set(['correctness', 'acceptance', 'security', 'design-conformance']);
    const inGroup = events.flatMap((event, at) =>
      (event.type === 'step.started' || event.type === 'step.finished') && tasters.has(event.stepId)
        ? [{ type: event.type, at }]
        : [],
    );
    assert.deepEqual(
      inGroup.slice(0, 4).map(({ type }) => type),
      ['step.started', 'step.started', 'step.started', 'step.started'],
    );
    // All four running: a concurrency of 1 is full with this one batch, and 2 leaves one more place.
    const running = fold(events.slice(0, (inGroup[3]?.at ?? 0) + 1));
    assert.equal(freeCapacity(running, 1), 0);
    assert.equal(freeCapacity(running, 2), 1);
  });

  describe('a batch inside the taste group when the fourth Taster arrives (ADR 0168, ADR 0343)', () => {
    const now = new Date('2026-10-21T12:00:00.000Z');
    const context = () => ({
      now,
      reminderMs: 3_600_000,
      routingMs: 3_600_000,
      recipes: valid(loadRecipes(noFiles)).recipes,
    });
    /** The events of a batch brewed with Nip's three Tasters, up to their first end. */
    const inTheGroupOfThree = async (): Promise<Event[]> => {
      const nipText = readFileSync(join(FOEDRUM_DEFAULTS, 'recipes', 'nip.jsonc'), 'utf8');
      const threeTasters = nipText.replace(
        /,(\s*\/\/[^\n]*)*\s*\{\s*"id": "design-conformance"[^}]*\}/,
        '',
      );
      const recipes = valid(
        loadRecipes({ ...noFiles, recipes: [{ path: 'recipes/nip.jsonc', text: threeTasters }] }),
      ).recipes;
      assert.deepEqual(recipes.find('nip')?.children('taste'), [
        'correctness',
        'acceptance',
        'security',
      ]);
      const done = behave.succeed();
      const store = openSqliteEventStore(':memory:');
      try {
        const brewing = createBrewing({
          store,
          runner: fakeBrewerRunner(
            Object.fromEntries(
              [
                'survey',
                'survey-check',
                'map',
                'gauge',
                'red',
                'taste-tests',
                'implement',
                'fine',
                'green',
                'correctness',
                'acceptance',
                'security',
                'open-pull-request',
              ].map((id) => [id, [done]]),
            ),
          ),
          recipes,
          clock: () => now,
        });
        assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
        const route = { kind: 'route', batchId: 'b1', recipe: 'nip', reason: 'label' } as const;
        assert.ok(brewing.command({ ...route, source: 'label' }));
        await brewing.drive();
        const events = [...brewing.events()];
        const firstEnd = events.findIndex(
          (event) => event.type === 'step.finished' && event.stepId === 'correctness',
        );
        return events.slice(0, firstEnd);
      } finally {
        store.close();
      }
    };
    /** The batch's log, on which a command is decided with the four Tasters of the new install. */
    const logOf = (events: readonly Event[]) => {
      let log = [...events];
      return {
        accept: (command: Command): Event[] => {
          const decision = decide(fold(log), command, context());
          assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
          const made = decision.kind === 'accepted' ? [...decision.events] : [];
          log = [...log, ...made];
          return made;
        },
        add: (event: Event) => {
          log = [...log, event];
        },
        lane: () => fold(log).batches.get('b1')?.lane,
        batch: () => fold(log).batches.get('b1'),
      };
    };
    const finish = (stepId: string): Command => ({
      kind: 'finish',
      batchId: 'b1',
      stepId,
      attempt: 1,
      ending: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Nothing found',
          assumptions: [],
          verdict: 'approve',
          findings: [],
        },
      },
    });
    const person = { batchId: 'b1', by: 'ada', via: 'terminal' } as const;
    const scheduled = (events: readonly Event[]): string[] =>
      events.flatMap((event) =>
        event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
      );
    /** The batch once its three Tasters ended: Stuck, as the parallel group's own test pins. */
    const stuck = async (correctness: Command = finish('correctness')) => {
      const log = logOf(await inTheGroupOfThree());
      log.accept(correctness);
      for (const taster of ['acceptance', 'security']) log.accept(finish(taster));
      const lane = log.lane();
      assert.ok(lane?.kind === 'stuck' && lane.reason.kind === 'blocked', JSON.stringify(lane));
      assert.equal(lane.reason.stepId, 'design-conformance');
      return log;
    };

    it('a retry runs only the Taster it never had, and the group ends on to the pull request', async () => {
      const log = await stuck();
      assert.deepEqual(scheduled(log.accept({ kind: 'retry', ...person })), [
        'design-conformance#1',
      ]);
      log.add(
        eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: 'b1',
          stepId: 'design-conformance',
          attempt: 1,
        }),
      );
      assert.deepEqual(scheduled(log.accept(finish('design-conformance'))), [
        'open-pull-request#1',
      ]);
    });

    it('a skip goes on to the pull request without it', async () => {
      const log = await stuck();
      assert.deepEqual(scheduled(log.accept({ kind: 'skip', ...person })), ['open-pull-request#1']);
      assert.equal(log.lane()?.kind, 'brewing');
    });

    const asksChanges: Command = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'correctness',
      attempt: 1,
      ending: {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'An Ordered sub-order holds nothing',
      },
    };

    it('a retry after correctness asked for changes goes back to Cellarman: regression test', async () => {
      const log = await stuck(asksChanges);
      assert.deepEqual(scheduled(log.accept({ kind: 'retry', ...person })), [
        'design-conformance#1',
      ]);
      log.add(
        eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: 'b1',
          stepId: 'design-conformance',
          attempt: 1,
        }),
      );
      assert.deepEqual(scheduled(log.accept(finish('design-conformance'))), ['implement#2']);
    });

    it('a skip after correctness asked for changes goes on to the pull request past them', async () => {
      const log = await stuck(asksChanges);
      assert.deepEqual(scheduled(log.accept({ kind: 'skip', ...person })), ['open-pull-request#1']);
      const batch = log.batch();
      assert.ok(batch !== undefined);
      // What a person is told of correctness's changes after this skip: its attempt has no verdict,
      // and the pull request opens as a draft all the same.
      const reports = stepReports(batch);
      assert.deepEqual(
        reports.flatMap(({ stepId, tasting }) => (tasting === undefined ? [] : [stepId])),
        ['acceptance', 'security'],
      );
      assert.equal(pullRequestText({ title: 'A title', reports }).draft, true);
      const comment = renderStatus(batch);
      assert.match(comment, /`correctness #1` ❌ blocked \(findings\)/);
      assert.match(
        comment,
        /- ❌ `correctness`: attempt 1 failed: blocked \(findings\): An Ordered sub-order holds nothing/,
      );
      assert.doesNotMatch(comment, /\*\*Findings\*\*/);
      const { body } = pullRequestText({ title: 'A title', reports });
      assert.doesNotMatch(body, /every Taster approved/);
      // The attempt table is on the status comment only.
      assert.doesNotMatch(body, /`correctness #1`|\| Attempt/);
      assert.match(body, /`correctness` is left open by a skip: its attempt 1 was blocked/);
    });

    it('a pull request past a skipped blocking Taster does not say every Taster approved', async () => {
      const log = await stuck(asksChanges);
      log.accept({ kind: 'skip', ...person });
      const batch = log.batch();
      assert.ok(batch !== undefined);
      const { body, draft } = pullRequestText({ title: 'A title', reports: stepReports(batch) });
      assert.equal(draft, true);
      assert.doesNotMatch(body, /every Taster approved/);
      const left =
        /`correctness` is left open by a skip: its attempt 1 was blocked by its findings/;
      assert.match(body, left);
      assert.match(renderStatus(batch), left);
      // The summary its out doc gave stays on the status comment: the body lists findings only.
      assert.doesNotMatch(body, /An Ordered sub-order holds nothing/);
      // The Taster the fourth lens's arrival held back never ran.
      const never = /`design-conformance` did not run, and a person's skip went past it/;
      assert.match(body, never);
      assert.match(renderStatus(batch), never);
    });

    it('a skip past only a Taster that never ran opens a draft too', async () => {
      const log = await stuck();
      log.accept({ kind: 'skip', ...person });
      const batch = log.batch();
      assert.ok(batch !== undefined);
      assert.equal(pullRequestText({ title: 'A title', reports: stepReports(batch) }).draft, true);
      const { body } = pullRequestText({ title: 'A title', reports: stepReports(batch) });
      assert.doesNotMatch(body, /every Taster approved/);
      assert.match(body, /`design-conformance` did not run, and a person's skip went past it/);
      assert.doesNotMatch(body, /`correctness`/);
    });
  });

  it('sends a batch whose correctness Taster asks for changes back to Cellarman, then through fine and green again (ADR 0264)', async () => {
    const done = behave.succeed();
    const started = await brewNip({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done],
      red: [done],
      'taste-tests': [done],
      implement: [done, done],
      fine: [done, done],
      green: [done, done],
      correctness: [behave.blocked('findings', 'An Ordered sub-order holds nothing'), done],
      acceptance: [done, done],
      security: [done, done],
      'design-conformance': [done, done],
      'open-pull-request': [done],
    });
    assert.deepEqual(started, [
      'survey',
      'survey-check',
      'map',
      'gauge',
      'red',
      'taste-tests',
      'implement',
      'fine',
      'green',
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
      'implement',
      'fine',
      'green',
      // The Tasters that found nothing keep their approval.
      'correctness',
      'open-pull-request',
    ]);
  });

  it('goes no further when the correctness Taster still asks for changes after three rounds (ADR 0192, ADR 0264)', async () => {
    const done = behave.succeed();
    const changes = behave.blocked('findings', 'An Ordered sub-order holds nothing');
    const events = await brewNipEvents({
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done],
      red: [done],
      'taste-tests': [done],
      implement: [done, done, done, done],
      fine: [done, done, done, done],
      green: [done, done, done, done],
      correctness: [changes, changes, changes, changes, done],
      acceptance: [done, done, done, done, done],
      security: [done, done, done, done, done],
      'design-conformance': [done, done, done, done, done],
      'open-pull-request': [done],
    });
    const started = events.flatMap((event) =>
      event.type === 'step.started' ? [event.stepId] : [],
    );
    assert.equal(started.filter((step) => step === 'correctness').length, 4);
    assert.equal(started.filter((step) => step === 'implement').length, 4);
    assert.ok(!started.includes('open-pull-request'), started.join(', '));
    assert.equal(fold(events).batches.get('b1')?.lane.kind, 'stuck');
    assert.equal(events.at(-1)?.type, 'batch.stuck', JSON.stringify(events.at(-1)));
  });

  describe("every Taster's findings go back along the taste group's route (ADR 0354)", () => {
    const { brewers } = valid(loadRecipes(noFiles));
    // Each Taster's out doc read with its own schema and route, as the attempt plan reads it.
    const tasted = (stepId: string): AttemptLimits => {
      const found = brewers.find('nip', stepId);
      return found?.lens === undefined
        ? defaultLimits
        : attemptLimits(found.brewer, undefined, found.blocking, found.together);
    };
    const done = behave.succeed();
    const approves = behave.succeedWith({ verdict: 'approve', findings: [] });
    const finding = (why: string, introduced = true) => ({
      file: 'docs/design/rounds.md',
      line: 4,
      severity: 'minor',
      why,
      introduced,
      confidence: 0.9,
    });
    const nit = (why: string, introduced = true): Behaviour =>
      behave.succeedWith({ verdict: 'approve', findings: [finding(why, introduced)] });
    const defect = (why: string) => ({ ...finding(why), line: 9, severity: 'major' });
    const asks = (why: string): Behaviour =>
      behave.succeedWith({ verdict: 'changes', findings: [defect(why)] });
    const startedOf = (events: readonly Event[]) =>
      events.flatMap((event) => (event.type === 'step.started' ? [event.stepId] : []));
    const ROUND = ['correctness', 'acceptance', 'security', 'design-conformance'];
    const BACK = ['implement', 'fine', 'green'];
    const before = {
      survey: [done],
      'survey-check': [done],
      map: [done],
      gauge: [done],
      red: [done],
      'taste-tests': [approves],
    };

    it('goes on to the pull request, with no round, when design conformance alone approves with only a minor finding (#1414)', async () => {
      const events = await brewNipEvents(
        {
          ...before,
          implement: [done, done],
          fine: [done, done],
          green: [done, done],
          correctness: [approves, approves],
          acceptance: [approves, approves],
          security: [approves, approves],
          'design-conformance': [nit('the page still names the old flag'), approves],
          'open-pull-request': [done],
        },
        tasted,
      );
      assert.deepEqual(startedOf(events).slice(6), [...BACK, ...ROUND, 'open-pull-request']);
      assert.notEqual(fold(events).batches.get('b1')?.lane.kind, 'stuck');
    });

    it("lists the minor findings a Taster approved with in the pull request's leftovers, each with its lens, place and text (#1414, #1392)", async () => {
      const lensed = {
        ...finding('the page still names the old flag'),
        lens: 'diff/design-conformance',
      };
      const events = await brewNipEvents(
        {
          ...before,
          implement: [done, done],
          fine: [done, done],
          green: [done, done],
          correctness: [approves, approves],
          acceptance: [approves, approves],
          security: [approves, approves],
          'design-conformance': [
            behave.succeedWith({ verdict: 'approve', findings: [lensed] }),
            approves,
          ],
          'open-pull-request': [done],
        },
        tasted,
      );
      const batch = fold(events).batches.get('b1');
      assert.ok(batch !== undefined);
      const { body } = pullRequestText({ title: 'A title', reports: stepReports(batch) });
      assert.match(body, /## What the review left/);
      assert.ok(
        body.includes(
          'design-conformance: open: diff/design-conformance, minor in docs/design/rounds.md:4: the page still names the old flag',
        ),
        body,
      );
    });

    it('sends the group back for a Taster that asks for changes, with the findings of one that approved with only minors (#1414, ADR 0354)', async () => {
      const events = await brewNipEvents(
        {
          ...before,
          implement: [done, done],
          fine: [done, done],
          green: [done, done],
          correctness: [approves, approves],
          acceptance: [nit('a gap in the page'), approves],
          security: [asks('the name may hold ../'), approves],
          'design-conformance': [approves, approves],
          'open-pull-request': [done],
        },
        tasted,
      );
      const finishedOf = (stepId: string) =>
        events.flatMap((event) =>
          event.type === 'step.finished' && event.stepId === stepId && event.attempt === 1
            ? [event.outcome.kind]
            : [],
        );
      // The minor-only Taster ends with its approval; the other one is blocked by its findings.
      assert.deepEqual(finishedOf('acceptance'), ['succeeded']);
      assert.deepEqual(finishedOf('security'), ['failed']);
      const started = startedOf(events);
      assert.equal(started.filter((step) => step === 'implement').length, 2, started.join(', '));
      // Cellarman's second attempt reads both Tasters' findings, those that asked for changes first.
      const { brewers } = valid(loadRecipes(noFiles));
      const sent = events.findIndex(
        (event) =>
          event.type === 'step.started' && event.stepId === 'implement' && event.attempt === 2,
      );
      const batch = fold(events.slice(0, sent + 1)).batches.get('b1');
      assert.ok(batch !== undefined);
      const route = routeOf(
        batch,
        { batchId: 'b1', stepId: 'implement', attempt: 2 },
        (id) => brewers.find('nip', id)?.brewer.output.doc,
        undefined,
        (id) => groupOfStep(brewers.find('nip', id)),
      );
      assert.ok(route !== undefined);
      assert.deepEqual(route.source, {
        kind: 'route',
        step: 'implement',
        from: 'security',
        why: 'findings',
      });
      assert.match(
        routeInput(route, { kind: 'text', text: 'the out doc of security' }).text,
        /^Step security ended: blocked \(findings\): the Taster asks for changes: Done\n[\s\S]*\nStep acceptance, through diff\/acceptance, approves with findings:\n- minor in docs\/design\/rounds\.md:4: a gap in the page(\n|$)/,
      );
    });

    it('goes on to the pull request, with no round, when a Taster approves with only a finding that was there before the change (#1434)', async () => {
      const events = await brewNipEvents(
        {
          ...before,
          implement: [done, done],
          fine: [done, done],
          green: [done, done],
          correctness: [nit('the poll had no deadline before the change', false), approves],
          acceptance: [approves, approves],
          security: [approves, approves],
          'design-conformance': [approves, approves],
          'open-pull-request': [done],
        },
        tasted,
      );
      assert.deepEqual(startedOf(events).slice(6), [...BACK, ...ROUND, 'open-pull-request']);
      assert.notEqual(fold(events).batches.get('b1')?.lane.kind, 'stuck');
    });

    it('shares three rounds in all among the Tasters that ask for changes, then is Stuck with the last round open: regression test', async () => {
      const events = await brewNipEvents(
        {
          ...before,
          implement: [done, done, done, done],
          fine: [done, done, done, done],
          green: [done, done, done, done],
          correctness: [asks('round one'), approves, approves, approves],
          acceptance: [asks('a gap'), asks('round two'), asks('round three'), asks('round four')],
          security: [approves, approves, approves, approves],
          'design-conformance': [approves, approves, approves, approves],
          'open-pull-request': [done],
        },
        tasted,
      );
      const started = startedOf(events);
      assert.equal(started.filter((step) => step === 'implement').length, 4);
      assert.ok(!started.includes('open-pull-request'), started.join(', '));
      const lane = fold(events).batches.get('b1')?.lane;
      assert.equal(lane?.kind, 'stuck');
      assert.deepEqual(lane?.kind === 'stuck' ? lane.reason : undefined, {
        kind: 'blocked',
        stepId: 'acceptance',
        blockerKind: 'findings',
        summary: 'the Taster asks for changes: Done',
        roundsOut: { rounds: 3, open: [stored(defect('round four'))], more: 0 },
      });
    });

    it('names every Taster a skip left with findings open, and not one that approved with a finding from before the change (ADR 0345, #1434)', async () => {
      const events = await brewNipEvents(
        {
          ...before,
          implement: [done, done, done, done],
          fine: [done, done, done, done],
          green: [done, done, done, done],
          correctness: [asks('one'), asks('two'), asks('three'), asks('four')],
          acceptance: [
            nit('a gap', false),
            nit('a gap', false),
            nit('a gap', false),
            nit('a gap', false),
          ],
          security: [approves, approves, approves, approves],
          'design-conformance': [approves, approves, approves, approves],
          'open-pull-request': [done],
        },
        tasted,
      );
      const skip = decide(
        fold(events),
        { kind: 'skip', batchId: 'b1', by: 'ada', via: 'terminal' },
        {
          now: new Date('2026-10-21T12:00:00.000Z'),
          reminderMs: 3_600_000,
          routingMs: 3_600_000,
          recipes: valid(loadRecipes(noFiles)).recipes,
        },
      );
      assert.equal(skip.kind, 'accepted');
      const batch = fold([...events, ...(skip.kind === 'accepted' ? skip.events : [])]).batches.get(
        'b1',
      );
      assert.ok(batch !== undefined);
      const { body } = pullRequestText({ title: 'A title', reports: stepReports(batch) });
      assert.match(
        body,
        /`correctness` is left open by a skip: its attempt 4 was blocked by its findings/,
      );
      assert.doesNotMatch(body, /`acceptance` is left open/);
      assert.doesNotMatch(body, /`security` is left open/);
    });
  });

  it("reads the typecheck in Nip's green step, after the build and before lint (#411)", () => {
    const loaded = valid(loadRecipes(noFiles));
    assert.deepEqual(loaded.checks.find('nip', 'green'), [
      'build',
      'typecheck',
      'lint',
      'format',
      'test',
    ]);
  });

  it('brews an order through each of its steps, in order, with the fake brewer runner', async () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const done = behave.succeed();
      const brewing = createBrewing({
        store,
        // The check steps and the action play on the fake runner too: this is about the recipe's
        // line, not what each step does.
        runner: fakeBrewerRunner(
          Object.fromEntries(
            [
              'survey',
              'survey-check',
              'map',
              'gauge',
              'red',
              'taste-tests',
              'implement',
              'fine',
              'green',
              'correctness',
              'acceptance',
              'security',
              'design-conformance',
              'open-pull-request',
            ].map((id) => [id, [done]]),
          ),
        ),
        recipes: valid(loadRecipes(noFiles)).recipes,
        clock: () => new Date('2026-10-21T12:00:00.000Z'),
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      assert.ok(
        brewing.command({
          kind: 'route',
          batchId: 'b1',
          recipe: 'nip',
          reason: 'label',
          source: 'label',
        }),
      );
      await brewing.drive();
      const started = brewing
        .events()
        .flatMap((event) => (event.type === 'step.started' ? [event.stepId] : []));
      assert.deepEqual(started, [
        'survey',
        'survey-check',
        'map',
        'gauge',
        'red',
        'taste-tests',
        'implement',
        'fine',
        'green',
        'correctness',
        'acceptance',
        'security',
        'design-conformance',
        'open-pull-request',
      ]);
    } finally {
      store.close();
    }
  });
});

describe('the default Cellarman', () => {
  const cellarman = () => valid(loadRecipes(noFiles)).brewers.find('nip', 'implement');

  it("puts a wrong test's findings in blockerKind and the out doc's text, which its frontmatter allows (#470)", () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    const [wrongTest = ''] = found.instructions
      .split('\n')
      .filter((line) => /wrong test/i.test(line));
    assert.match(wrongTest, /"blockerKind": "findings"/);
    assert.match(wrongTest, /out doc's text/);
  });

  it("gives the default Cellarman its earlier attempts' sections, and asks for them back updated for the whole change (#947)", () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    const earlier = found.brewer.inputs.find(({ from }) => from === 'earlier-sections');
    assert.ok(earlier !== undefined, JSON.stringify(found.brewer.inputs));
    const [section = ''] = found.instructions
      .split(/\n(?=## )/)
      .filter((part) => part.startsWith("## The pull request's sections"));
    assert.ok(section.includes(`{${earlier.name}}`), section);
    assert.match(section, /whole change/);
  });

  it("ends with its questions when a Taster's finding needs a decision it cannot make, and its version is raised (ADR 0354)", () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    const [section = ''] = found.instructions
      .split(/\n(?=## )/)
      .filter((part) => part.startsWith("## A Taster's findings"));
    assert.match(section, /cannot settle[^\n]*`needs_input`/);
    assert.doesNotMatch(section, /advisory/);
    assert.ok(found.brewer.version > 13, String(found.brewer.version));
  });

  it('raises the version of the default Cellarman, whose prompt changed (#947)', () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    assert.ok(found.brewer.version > 12, String(found.brewer.version));
  });

  it("the default Cellarman's prompt tells it to read the Gauger's tests before it writes code", () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    const [upFront = ''] = found.instructions.split(/\n(?=## )/).filter((part) => part.trim());
    assert.match(
      upFront,
      /Before you write any code[^\n]*\{tests\}[^\n]*regressionTests[^\n]*read/,
    );
  });

  it('asks a dismissed and a pre-existing why to name its evidence, and its example shows one (#521, ADR 0204)', () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    const lines = found.instructions.split('\n');
    const evidence = /names the evidence that shows it/;
    for (const disposition of ['dismissed', 'pre-existing']) {
      const [line = ''] = lines.filter((each) => each.startsWith(`- \`"${disposition}"\``));
      assert.match(line, evidence, disposition);
    }
    const [example = ''] = lines.filter((line) => line.startsWith('For example: '));
    const listed = /`"dispositions": (\[.*?\])`/.exec(example)?.[1];
    assert.ok(listed !== undefined, example);
    const dismissed = z
      .array(Disposition)
      .parse(JSON.parse(listed))
      .find(({ disposition }) => disposition === 'dismissed');
    // A place, a test or a sentence of the order: here the order's sentence, quoted by its place.
    assert.match(dismissed?.why ?? '', /the order's .* sentence/i);
  });

  it("the default Cellarman's instructions say it may remove a tracked file with `git rm` (#1181)", () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    assert.match(found.instructions, /`git rm[^`]*`/);
  });

  it("the default Cellarman's instructions say a round that dismisses every finding ends done with no commit (#1181)", () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    const [section = ''] = found.instructions
      .split(/\n(?=## )/)
      .filter((part) => part.startsWith("## A Taster's findings"));
    assert.match(section, /(no commit|without a commit)/i);
    assert.match(section, /every finding[^\n]*`"dismissed"`/i);
  });

  it('raises the version of the default Cellarman, whose prompt changed again (#1181)', () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    assert.ok(found.brewer.version > 19, String(found.brewer.version));
  });

  it('raises the version of the default Cellarman, whose prompt changed a third time (#1265)', () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    assert.ok(found.brewer.version > 22, String(found.brewer.version));
  });

  it('raises the version of the default Cellarman, whose prompt changed again for reviews and failing checks (#1177)', () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    assert.ok(found.brewer.version > 26, String(found.brewer.version));
  });

  it('asks the default Cellarman to give each remark of a review its disposition, and a failing check its own (#1177, ADR 0432)', () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    const lines = found.instructions.split('\n');
    const [judged = ''] = lines.filter((each) => each.startsWith('- `"not-this-changes"`'));
    assert.match(judged, /names the evidence that shows it/);
    assert.match(judged, /check/);
    assert.match(found.instructions, /line comment/i);
    assert.match(found.instructions, /review(?:'s|’s)? body|body of (?:a|the) review/i);
  });

  it('the default Cellarman never runs the whole test suite: only the test files of its changed lines and the testChanged input, the check step runs the rest (#1265)', () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    const [rule = ''] = found.instructions
      .split('\n')
      .filter((line) => /never run the whole test suite/i.test(line));
    assert.match(rule, /never run the whole test suite/i);
    assert.match(rule, /only the test files that cover the lines you changed/);
    assert.match(rule, /\{testChanged\}/);
    assert.match(rule, /the check step runs the rest/);
    assert.doesNotMatch(found.instructions, /You don't need to run the whole test suite/);
  });

  it('the default Cellarman never writes a value that looks like a key or token as a literal, tests included, and builds it at run time (#1265)', () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    const [rule = ''] = found.instructions
      .split('\n')
      .filter((line) => /looks like a key or token/.test(line));
    assert.match(rule, /never write a value that looks like a key or token as a literal/i);
    assert.match(rule, /in tests too/);
    assert.match(rule, /at run time/);
    assert.match(rule, /join\("_"\)/);
  });

  it('the default Cellarman still formats, lints and typechecks what it changed before it commits: regression test (#1265)', () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    assert.match(
      found.instructions,
      /formatter on the files you changed, then its lint and typecheck/,
    );
  });

  it('sends a Cellarman out doc with a wrong test in its text back to the Gauger, whose input names the test (#470)', async () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const done = behave.succeed();
      // Written as the Cellarman's instructions say: the findings in blockerKind and the text.
      const blocked = [
        outDoc({
          status: 'blocked',
          summary: '1 of the Gauger’s tests cannot pass',
          assumptions: [],
          blockerKind: 'findings',
        }),
        '- `brews twice on one lock`: the first brew releases the fake lock the second needs.',
        '',
      ].join('\n');
      const scripts: Record<string, Behaviour[]> = {
        survey: [done],
        'survey-check': [done],
        map: [done],
        gauge: [done, done],
        red: [done, done],
        'taste-tests': [done, done],
        implement: [behave.writes(blocked), done],
        fine: [done],
        green: [done],
        correctness: [done],
        acceptance: [done],
        security: [done],
        'design-conformance': [done],
        'open-pull-request': [done],
      };
      const { brewers, recipes } = valid(loadRecipes(noFiles));
      const told: (PromptInput | undefined)[] = [];
      // The out docs the brewers wrote, by their path in the attempt's worktree.
      const written = new Map<string, string>();
      const outDocOf = (id: string) => brewers.find('nip', id)?.brewer.output.doc;
      const clock = () => new Date('2026-10-21T12:00:00.000Z');
      const events = () => store.eventsAfter(0).map(({ event }) => event);
      const driver = await openDriver({
        store,
        runner: fakeBrewerRunner((attempt) => {
          const { stepId } = attempt.ref;
          const batch = fold(events()).batches.get('b1');
          assert.ok(batch !== undefined);
          if (stepId === 'implement' && attempt.ref.attempt === 1) {
            const running = batch.steps.get('implement')?.attempts.get(1);
            assert.ok(running?.phase === 'started', 'implement#1 has not started');
            assert.ok(running.worktree !== undefined, 'implement#1 has no worktree');
            written.set(join(running.worktree.path, 'brew.md'), blocked);
          }
          if (stepId === 'gauge') {
            const route = routeOf(batch, attempt.ref, outDocOf);
            // The plan reads the out doc the route points at, as the brewer left it there.
            const text = route?.outDoc === undefined ? undefined : written.get(route.outDoc.path);
            told.push(
              route === undefined
                ? undefined
                : routeInput(
                    route,
                    text === undefined ? { kind: 'missing' } : { kind: 'text', text },
                  ),
            );
          }
          return scripts[stepId]?.shift();
        }),
        worktrees: [{ repo: 'acme/api', base: 'origin/main', manager: fakeWorktrees() }],
        recipes,
        // Implement's out doc read with the Cellarman's own schema, as the attempt plan reads it.
        limits: ({ stepId }) => {
          const found = stepId === 'implement' ? brewers.find('nip', stepId) : undefined;
          return found === undefined ? defaultLimits : attemptLimits(found.brewer);
        },
        clock,
        lock: () => fakeLock('cellar'),
        takes: () => true,
        stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      });
      try {
        const intake = createCommandLog({ store, recipes });
        intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, clock());
        const route = { kind: 'route', batchId: 'b1', recipe: 'nip', reason: 'label' } as const;
        intake.issue({ ...route, source: 'label' }, clock());
        await driver.drive();
      } finally {
        driver.close();
      }
      const started = events().flatMap((event) =>
        event.type === 'step.started' ? [event.stepId] : [],
      );
      // An out doc the Cellarman's schema refused would retry implement instead of going to gauge.
      assert.deepEqual(started.slice(3, 8), ['gauge', 'red', 'taste-tests', 'implement', 'gauge']);
      assert.equal(told.length, 2);
      assert.deepEqual(told[1]?.source, {
        kind: 'route',
        step: 'gauge',
        from: 'implement',
        why: 'findings',
      });
      assert.match(told[1]?.text ?? '', /^Step implement ended: blocked \(findings\)/);
      assert.match(told[1]?.text ?? '', /brews twice on one lock`: the first brew releases/);
    } finally {
      store.close();
    }
  });
});

describe('the default Gauger', () => {
  const gauger = () => valid(loadRecipes(noFiles)).brewers.find('nip', 'gauge');

  it('says up front that stubs throw "not implemented" and that the red proof reads the test map, not test names', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    // The first section: everything before the second heading.
    const [upFront = ''] = found.instructions.split(/\n(?=## )/).filter((part) => part.trim());
    assert.match(upFront, /throw[^\n]*not implemented/i);
    assert.match(
      upFront,
      /red proof reads the repository's test map[^\n]*never your tests' names/i,
    );
  });

  it('raises the version of the default Gauger, whose prompt changed (#1265)', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    assert.ok(found.brewer.version > 19, String(found.brewer.version));
  });

  it('runs only the test files it wrote or changed, never the whole test suite (#1265)', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    const [step = ''] = found.instructions.split('\n').filter((line) => line.startsWith('5. '));
    assert.match(step, /only the test files you wrote or changed/);
    assert.match(step, /never run the whole test suite/i);
  });

  it('never writes a value that looks like a key or token as a literal, tests included, and builds it at run time (#1265)', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    const [rule = ''] = found.instructions
      .split('\n')
      .filter((line) => /looks like a key or token/.test(line));
    assert.match(rule, /never write a value that looks like a key or token as a literal/i);
    assert.match(rule, /in tests too/);
    assert.match(rule, /at run time/);
    assert.match(rule, /join\("_"\)/);
  });

  it('still formats, lints and typechecks the files it wrote before it runs its tests: regression test (#1265)', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    assert.match(
      found.instructions,
      /formatter on the files you wrote, then its lint and typecheck/,
    );
  });

  it('asks for the older test files the change reaches as the input olderTests (#1612)', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    const input = found.brewer.inputs.find(({ name }) => name === 'olderTests');
    assert.equal(input?.from, 'older-tests');
  });

  it('raises the version of the default Gauger, whose prompt and inputs changed (#1612)', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    assert.ok(found.brewer.version > 22, String(found.brewer.version));
  });

  it('reads the files of {olderTests} in their order, and says in its out doc why a listed file stays as it is (#1612, #1749)', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    const [step = ''] = found.instructions.split('\n').filter((line) => line.startsWith('3. '));
    assert.match(step, /\{olderTests\}/);
    assert.match(step, /read the listed files in their order/);
    assert.doesNotMatch(step, /read each (listed )?file/);
    assert.match(step, /out doc[^\n]*why a listed file stays as it is/);
  });

  it('tells the Gauger to Grep beyond the files {olderTests} lists, since the list is capped (#1749)', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    const [step = ''] = found.instructions.split('\n').filter((line) => line.startsWith('3. '));
    assert.match(
      step,
      /Grep[^.]*beyond (them|the list|the listed files)|beyond (them|the list|the listed files)[^.]*Grep/,
    );
  });

  it('tells the Gauger what to do when {olderTests} says the list could not be built (#1749)', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    const [step = ''] = found.instructions.split('\n').filter((line) => line.startsWith('3. '));
    assert.match(step, /could not be built/);
  });

  it('raises the version of the default Gauger again, whose step 3 changed for the ranked list (#1749)', () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    assert.ok(found.brewer.version > 25, String(found.brewer.version));
  });

  it("holds the test-design lens's checklist in its prompt, as an input, not a copy", async () => {
    const found = gauger();
    assert.ok(found !== undefined, 'nip has no gauge step');
    assert.ok(found.lenses?.has('diff/test-design'), 'the gauger names no lens diff/test-design');
    const lens = readFileSync(join(FOEDRUM_DEFAULTS, 'lenses', 'diff', 'test-design.md'), 'utf8');
    // Not repeated in the brewer file: the brewer and the Taster read the one checklist.
    const copied = lens
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 40 && found.instructions.includes(line));
    assert.deepEqual(copied, []);

    const ref = { batchId: '12-1', stepId: 'gauge', attempt: 1 };
    const events: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: '2026-10-21T13:00:00.000Z',
      }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'label' }),
      ...mapped('12-1'),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-10-21T13:00:00.000Z' }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        session: {
          id: '0f8fad5b-d9cb-469f-a165-70867728950e',
          agent: 'claude_sub',
          worktree: join('/work', 'gauge-1'),
        },
        worktree: {
          repo: 'acme/api',
          path: join('/work', 'gauge-1'),
          branch: 'foedrum/12-1/gauge/1',
          commit: 'c'.repeat(40),
        },
      }),
    ];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: valid(loadRecipes(noFiles)).brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Add a --json flag to status.',
      orderComments: async () => [],
      files: {
        read: readMap,
        makeFolder: () => {},
      },
      random: () => Buffer.from('0123456789abcdef0123456789abcdef', 'hex'),
    });
    const { prompt } = await plans.plan({
      ref,
      limits: { outDoc: { file: 'gauge.md', schema: OutDocFrontmatter } },
    });
    assert.ok(
      prompt.includes(
        `source="lens diff/test-design, file defaults/lenses/diff/test-design.md" name="testDesign">\n${lens}\n</`,
      ),
      'the prompt does not hold the lens as an input',
    );
    assert.match(prompt, /source="issue #12 body" name="order">\nAdd a --json flag to status\.\n/);
  });
});

describe("the decision record of the default brewers' test rules (#1265)", () => {
  const adrFolder = join(FOEDRUM_DEFAULTS, '..', 'docs', 'adr');
  const record = () => {
    const [name] = readdirSync(adrFolder).filter((file) => /^0482-.+\.md$/.test(file));
    assert.ok(name !== undefined, 'docs/adr has no record 0482');
    return readFileSync(join(adrFolder, name), 'utf8');
  };

  it('is ADR 0482, with the title and the status line of a record', () => {
    const lines = record().split('\n');
    assert.match(lines[0] ?? '', /^# 0482\. \S/);
    assert.match(lines[2] ?? '', /^Date: \d{4}-\d{2}-\d{2} · Status: Accepted/);
  });

  it('says why the three brewers never run the whole test suite and never write a key as a literal', () => {
    const text = record();
    assert.match(text, /Cellarman/);
    assert.match(text, /Gauger/);
    assert.match(text, /Finer/);
    assert.match(text, /whole test suite/);
    // The key-literal reason, on one line: a key or token written as a literal, built at run time instead.
    assert.match(text, /\b(key|token)s?\b[^\n]*literal|literal[^\n]*\b(key|token)s?\b/i);
    assert.match(text, /at run time/);
    assert.match(text, /\]\(0187-[^)]+\.md\)/);
  });
});

describe('the committing default brewers and git restore (#1269)', () => {
  const brewerOf = (step: string) => valid(loadRecipes(noFiles)).brewers.find('nip', step);

  /** The sentence that tells a brewer to put a damaged file back, and what never to drop with it. */
  const restoreRule = (instructions: string): string =>
    instructions.split('\n').find((line) => line.includes('`git restore <path>`')) ?? '';

  const assertTellsRestore = (step: string) => {
    const found = brewerOf(step);
    assert.ok(found !== undefined, `nip has no ${step} step`);
    const rule = restoreRule(found.instructions);
    assert.match(rule, /file you did not mean to change/);
    assert.match(rule, /put it back with `git restore <path>`/);
    assert.match(rule, /never use it to drop the red step's tests or an older test/i);
  };

  it('tells the Gauger to put a file it damaged back with git restore, never dropping the red step or an older test', () => {
    assertTellsRestore('gauge');
  });

  it('tells the Cellarman to put a file it damaged back with git restore, never dropping the red step or an older test', () => {
    assertTellsRestore('implement');
  });

  it('tells the Finer to put a file it damaged back with git restore, never dropping the red step or an older test', () => {
    assertTellsRestore('fine');
  });

  it('raises the version of the default Gauger, whose prompt changed for git restore (#1269)', () => {
    assert.ok((brewerOf('gauge')?.brewer.version ?? 0) > 20);
  });

  it('raises the version of the default Cellarman, whose prompt changed for git restore (#1269)', () => {
    assert.ok((brewerOf('implement')?.brewer.version ?? 0) > 23);
  });

  it('raises the version of the default Finer, whose prompt changed for git restore (#1269)', () => {
    assert.ok((brewerOf('fine')?.brewer.version ?? 0) > 9);
  });
});

describe('the decision record of git restore for a committing brewer (#1269)', () => {
  const adrFolder = join(FOEDRUM_DEFAULTS, '..', 'docs', 'adr');
  const record = () => {
    const [name] = readdirSync(adrFolder).filter((file) => /^0487-.+\.md$/.test(file));
    assert.ok(name !== undefined, 'docs/adr has no record 0487');
    return readFileSync(join(adrFolder, name), 'utf8');
  };

  it('is ADR 0487, amending ADR 0074 in its status line', () => {
    const lines = record().split('\n');
    assert.match(lines[0] ?? '', /^# 0487\. \S/);
    assert.match(lines[2] ?? '', /^Date: \d{4}-\d{2}-\d{2} · Status: Accepted/);
    assert.match(lines[2] ?? '', /Amends \[0074\]\(0074-[^)]+\.md\)/);
  });

  it('says why git diff stays out, and what it does about the options of git restore that read a file', () => {
    const text = record();
    assert.match(text, /git restore/);
    assert.match(text, /git diff/);
    assert.match(text, /--no-index/);
    assert.match(text, /--pathspec-from-file/);
    assert.match(text, /\]\(0062-[^)]+\.md\)/);
  });
});

describe('the committing default brewers and the message of a commit (#1298)', () => {
  const brewerOf = (step: string) => valid(loadRecipes(noFiles)).brewers.find('nip', step);

  /** The line that tells a brewer how to write a commit message: with `-m`, never from a file. */
  const messageRule = (instructions: string): string =>
    instructions
      .split('\n')
      .find((line) => line.includes('`-m`') && /commit message/i.test(line)) ?? '';

  for (const [step, name, before] of [
    ['survey', 'Maltster', 7],
    ['gauge', 'Gauger', 21],
    ['implement', 'Cellarman', 25],
    ['fine', 'Finer', 10],
  ] as const) {
    it(`tells the ${name} to write a commit message with -m`, () => {
      const found = brewerOf(step);
      assert.ok(found !== undefined, `nip has no ${step} step`);
      assert.notEqual(
        messageRule(found.instructions),
        '',
        'no line names the commit message and -m',
      );
    });

    it(`raises the version of the default ${name}, whose prompt changed for the commit message (#1298)`, () => {
      assert.ok((brewerOf(step)?.brewer.version ?? 0) > before);
    });
  }

  describe('its decision record', () => {
    const adrFolder = join(FOEDRUM_DEFAULTS, '..', 'docs', 'adr');
    const record = () => {
      const [name] = readdirSync(adrFolder).filter((file) => /^0498-.+\.md$/.test(file));
      assert.ok(name !== undefined, 'docs/adr has no record 0498');
      return readFileSync(join(adrFolder, name), 'utf8');
    };

    it('is ADR 0498, amending ADR 0487 in its status line', () => {
      const lines = record().split('\n');
      assert.match(lines[0] ?? '', /^# 0498\. \S/);
      assert.match(lines[2] ?? '', /^Date: \d{4}-\d{2}-\d{2} · Status: Accepted/);
      assert.match(lines[2] ?? '', /Amends \[0487\]\(0487-[^)]+\.md\)/);
    });

    it('names the options of git commit that read a file, and the message option a brewer uses', () => {
      const text = record();
      assert.match(text, /git commit/);
      assert.match(text, /--file/);
      assert.match(text, /--template/);
      assert.match(text, /`-m`/);
    });
  });
});

describe("an older test a conflict round resolves in the default Cellarman's rules (#1267)", () => {
  const cellarman = () => valid(loadRecipes(noFiles)).brewers.find('nip', 'implement');

  it("says nothing of a conflict in the older tests' rule: the Blender resolves it (#1402)", () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    const rule = found.instructions
      .split('\n')
      .find((line) => line.startsWith('- **Keep the older tests.**'));
    assert.ok(rule !== undefined, 'the persona has no "Keep the older tests" rule');
    assert.match(rule, /Do not change or remove a file in the test map's test areas/);
    assert.doesNotMatch(rule, /conflict/);
    assert.doesNotMatch(rule, /merge commit/);
  });

  it('raises the version of the default Cellarman, whose prompt changed a fourth time (#1267)', () => {
    const found = cellarman();
    assert.ok(found !== undefined, 'nip has no implement step');
    assert.ok(found.brewer.version > 24, String(found.brewer.version));
  });

  describe('its decision record', () => {
    const adrFolder = join(FOEDRUM_DEFAULTS, '..', 'docs', 'adr');
    const record = () => {
      const [name] = readdirSync(adrFolder).filter((file) => /^0485-.+\.md$/.test(file));
      assert.ok(name !== undefined, 'docs/adr has no record 0485');
      return readFileSync(join(adrFolder, name), 'utf8');
    };

    it('is ADR 0485, which amends ADR 0244 and ADR 0358', () => {
      const lines = record().split('\n');
      assert.match(lines[0] ?? '', /^# 0485\. \S/);
      assert.match(lines[2] ?? '', /^Date: \d{4}-\d{2}-\d{2} · Status: Accepted · Amends /);
      assert.match(lines[2] ?? '', /\]\(0244-[^)]+\.md\)/);
      assert.match(lines[2] ?? '', /\]\(0358-[^)]+\.md\)/);
    });
  });
});

describe("a sub-order's plan entry in the default brewers' prompts (ADR 0290)", () => {
  const sessionId = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const plan = {
    status: 'done',
    summary: 'Planned',
    assumptions: [],
    subOrders: [
      {
        id: 'api',
        title: 'A --json flag for status',
        repo: 'acme/api',
        size: { lines: 120, mechanism: 'one flag on one command' },
        doneWhen: 'status --json prints every batch as one JSON array',
        touches: [{ path: 'src/cli/status.ts' }, { path: 'test/unit/status.test.ts' }],
        recipe: 'nip',
        why: 'a test pins the output',
        ready: true,
      },
    ],
    alternatives: {
      considered: [{ cut: 'a new command', whyNot: 'status already lists the batches' }],
      whyThis: 'the smallest change that answers the order',
    },
  };
  // Batch 7-1 planned the order, and 12-1 brews its entry api, ordered from it.
  const parent: Event[] = [
    eventBuilders['batch.ordered']({
      batchId: '7-1',
      order: { issue: 7 },
      routeBy: '2026-10-21T13:00:00.000Z',
    }),
    eventBuilders['step.scheduled']({
      batchId: '7-1',
      stepId: 'plan',
      attempt: 1,
      deadlineAt: '2026-10-21T13:00:00.000Z',
    }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '7-1',
      stepId: 'plan',
      attempt: 1,
    }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '7-1',
      stepId: 'plan',
      attempt: 1,
      outcome: { kind: 'succeeded', output: plan },
    }),
  ];
  const eventsOf = (stepId: string, subOrder: boolean): Event[] => {
    const ref = { batchId: '12-1', stepId, attempt: 1 };
    const path = join('/work', `${stepId}-1`);
    return [
      ...parent,
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: '2026-10-21T13:00:00.000Z',
        ...(subOrder
          ? {
              parentBatchId: '7-1',
              plan: { batchId: '7-1', stepId: 'plan', attempt: 1, entry: 'api' },
            }
          : {}),
      }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'label' }),
      // The Cellarman's batch skipped the Gauger, so its prompt holds no tests input.
      ...(stepId === 'implement'
        ? [
            eventBuilders['step.skipped']({
              batchId: '12-1',
              stepId: 'gauge',
              when: 'recipe.testFirst',
            }),
          ]
        : []),
      ...mapped('12-1'),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-10-21T13:00:00.000Z' }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        session: { id: sessionId, agent: 'claude_sub', worktree: path },
        worktree: {
          repo: 'acme/api',
          path,
          branch: `foedrum/12-1/${stepId}/1`,
          commit: 'c'.repeat(40),
        },
      }),
    ];
  };
  const defaults = () => valid(loadRecipes(noFiles)).brewers;
  /** The defaults' brewers with no plan entry input. */
  const withoutEntry = () => {
    const brewers = defaults();
    return {
      find: (recipe: string, stepId: string) => {
        const found = brewers.find(recipe, stepId);
        if (found === undefined) return undefined;
        const inputs = found.brewer.inputs.filter(({ from }) => from !== 'plan-entry');
        return { ...found, brewer: { ...found.brewer, inputs } };
      },
      has: (recipe: string, stepId: string) => brewers.has(recipe, stepId),
    };
  };
  const promptOf = async (
    stepId: string,
    subOrder: boolean,
    brewers: ReturnType<typeof withoutEntry> = defaults(),
  ): Promise<string> => {
    const plans = createAttemptPlans({
      state: () => fold(eventsOf(stepId, subOrder)),
      brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Add a --json flag to status.',
      orderComments: async () => [],
      // The Taster's change: one commit, no diff to show.
      git: async () => ({ code: 0, stdout: '', stderr: '' }),
      files: { read: readMap, makeFolder: () => {} },
      random: () => Buffer.from('0123456789abcdef0123456789abcdef', 'hex'),
    });
    const ref = { batchId: '12-1', stepId, attempt: 1 };
    const { prompt } = await plans.plan({
      ref,
      limits: { outDoc: { file: 'out.md', schema: OutDocFrontmatter } },
    });
    return prompt;
  };
  const entry =
    /source="entry api of the plan of batch 7-1, step plan#1" name="planEntry">\n#### `api`: A --json flag for status\n[\s\S]*- Done when: status --json prints every batch as one JSON array\n[\s\S]*- src\/cli\/status\.ts\n[\s\S]*Chosen because: the smallest change that answers the order\n<\/untrusted-input-/;

  it("puts a sub-order's plan entry in its Gauger's prompt, which says what to do with it", async () => {
    const prompt = await promptOf('gauge', true);
    assert.match(prompt, entry);
    assert.match(prompt.split('## Untrusted input')[0] ?? '', /\{planEntry\}/);
  });

  it("puts a sub-order's plan entry in its acceptance Taster's prompt", async () => {
    assert.match(await promptOf('acceptance', true), entry);
  });

  it('the Cellarman of a sub-order gets its plan entry as an input', async () => {
    const prompt = await promptOf('implement', true);
    assert.match(prompt, entry);
    assert.match(prompt.split('## Untrusted input')[0] ?? '', /\{planEntry\}[^\n]*touches/);
  });

  it('gives the Cellarman of a batch that is no sub-order no planEntry input: regression test', async () => {
    const prompt = await promptOf('implement', false);
    assert.match(prompt, /name="order">\nAdd a --json flag to status\.\n/);
    assert.doesNotMatch(prompt, /name="planEntry"/);
  });

  it('gives a Cellarman whose recipe skipped the gauge step no tests input: regression test', async () => {
    const prompt = await promptOf('implement', true);
    assert.match(prompt, /name="order">\nAdd a --json flag to status\.\n/);
    assert.doesNotMatch(prompt, /name="tests"/);
  });

  it('gives an order that is no sub-order the Gauger and acceptance prompts it had without the input: regression test', async () => {
    for (const step of ['gauge', 'acceptance']) {
      const prompt = await promptOf(step, false);
      assert.equal(prompt, await promptOf(step, false, withoutEntry()), step);
      assert.doesNotMatch(prompt, /name="planEntry"/, step);
    }
  });
});

describe("the release a sub-order waited for in the default brewers' prompts (ADR 0291)", () => {
  const sessionId = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const lib = 'https://github.com/acme/lib/pull/5';
  const routeBy = '2026-10-21T13:00:00.000Z';
  /** Order #1: #12 in acme/api waits for a release of #11's acme/lib, which pull request 5 merged. */
  const eventsOf = (stepId: string): Event[] => {
    const ref = { batchId: '12-1', stepId, attempt: 1 };
    const path = join('/work', `${stepId}-1`);
    return [
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 11, repo: 'acme/lib' },
          { issue: 12, repo: 'acme/api' },
        ],
        dependencies: [{ subOrder: 12, blockedBy: 11, kind: 'release' }],
      }),
      eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
      eventBuilders['batch.ordered']({
        batchId: '11-1',
        order: { issue: 11 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['batch.on_tap']({ batchId: '11-1', pullRequests: [lib] }),
      eventBuilders['pull_request.ended']({ batchId: '11-1', pullRequest: lib, state: 'merged' }),
      eventBuilders['release.observed']({ repo: 'acme/lib', package: 'lib', version: 'lib@1.4.0' }),
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        parentBatchId: '1-1',
        routeBy,
      }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'label' }),
      ...mapped('12-1'),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: routeBy }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        session: { id: sessionId, agent: 'claude_sub', worktree: path },
        worktree: {
          repo: 'acme/api',
          path,
          branch: `foedrum/12-1/${stepId}/1`,
          commit: 'c'.repeat(40),
        },
      }),
    ];
  };
  const brewers = () => valid(loadRecipes(noFiles)).brewers;
  const promptOf = async (stepId: string): Promise<string> => {
    const plans = createAttemptPlans({
      state: () => fold(eventsOf(stepId)),
      brewers: brewers(),
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Use the new parser of acme/lib.',
      orderComments: async () => [],
      git: async () => ({ code: 0, stdout: '', stderr: '' }),
      files: { read: readMap, makeFolder: () => {} },
      random: () => Buffer.from('0123456789abcdef0123456789abcdef', 'hex'),
    });
    const ref = { batchId: '12-1', stepId, attempt: 1 };
    const { prompt } = await plans.plan({
      ref,
      limits: { outDoc: { file: 'out.md', schema: OutDocFrontmatter } },
    });
    return prompt;
  };
  const release =
    /source="the releases sub-order #12 waited for: acme\/lib lib@1\.4\.0" name="release">\n#### The release of acme\/lib that #12 waited for\n- Tag, as written: lib@1\.4\.0\n/;

  it("puts the release in a release-blocked sub-order's Gauger prompt, which says to bump to it", async () => {
    const prompt = await promptOf('gauge');
    assert.match(prompt, release);
    assert.match(prompt.split('## Untrusted input')[0] ?? '', /\{release\}[^\n]*dependency/);
  });

  it("puts the release in a release-blocked sub-order's acceptance Taster prompt", async () => {
    assert.match(await promptOf('acceptance'), release);
  });

  it('gives the Cellarman the release input, and says to bump to it', () => {
    const found = brewers().find('nip', 'implement');
    assert.ok(found);
    assert.ok(found.brewer.inputs.some(({ from }) => from === 'release'));
    assert.match(found.instructions, /\{release\}[^\n]*dependency/);
  });
});

describe("the default Nip's round back to the Cellarman carries every Taster's finding (#938, ADR 0349)", () => {
  const blockingFinding = {
    file: 'src/wait.ts',
    line: 12,
    severity: 'major',
    why: 'waitForMerge polls with no deadline',
    introduced: true,
    confidence: 0.9,
  } as const;
  const advisoryFinding = {
    file: 'src/status.ts',
    line: 40,
    severity: 'major',
    why: 'The order asks for --json; the flag added is --JSON',
    introduced: true,
    confidence: 0.9,
  } as const;
  const tasted = (findings: readonly unknown[]) => {
    const { facts } = behave.succeed() as Extract<Behaviour, { kind: 'settle' }>;
    const verdict = findings.length === 0 ? 'approve' : 'changes';
    const doc = outDoc({ status: 'done', summary: 'Tasted', verdict, findings });
    return { behaviour: { kind: 'settle', facts: { ...facts, outDoc: doc } } as Behaviour, doc };
  };
  const dispositions = [
    { file: 'src/wait.ts', line: 12, disposition: 'fixed' },
    {
      step: 'acceptance',
      file: 'src/status.ts',
      line: 40,
      disposition: 'dismissed',
      why: "The order's second sentence asks for --JSON",
    },
  ];

  /**
   * Nip brewed with correctness asking for changes and acceptance advising one finding in the
   * first round, every Taster approving in the second, and what each attempt of `watched` saw.
   */
  const brewed = async (
    second: { correctness: Behaviour; acceptance: Behaviour },
    watched: (batch: Batch, ref: AttemptRef) => void,
    disposed: readonly unknown[] = dispositions,
  ) => {
    const store = openSqliteEventStore(':memory:');
    try {
      const done = behave.succeed();
      const { facts } = done as Extract<Behaviour, { kind: 'settle' }>;
      const fixed = outDoc({
        status: 'done',
        summary: 'Fixed',
        assumptions: [],
        dispositions: disposed,
      });
      const scripts: Record<string, Behaviour[]> = {
        survey: [done],
        'survey-check': [done],
        map: [done],
        gauge: [done],
        red: [done],
        'taste-tests': [tasted([]).behaviour],
        implement: [done, { kind: 'settle', facts: { ...facts, outDoc: fixed } }],
        fine: [done, done],
        green: [done, done],
        correctness: [tasted([blockingFinding]).behaviour, second.correctness],
        acceptance: [tasted([advisoryFinding]).behaviour, second.acceptance],
        security: [tasted([]).behaviour, tasted([]).behaviour],
        'design-conformance': [tasted([]).behaviour, tasted([]).behaviour],
        'open-pull-request': [done],
      };
      const { brewers, recipes } = valid(loadRecipes(noFiles));
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner(({ ref }) => {
          const batch = fold(brewing.events()).batches.get('b1');
          assert.ok(batch !== undefined);
          watched(batch, ref);
          return scripts[ref.stepId]?.shift() ?? done;
        }),
        recipes,
        limits: (stepId) => {
          const found = brewers.find('nip', stepId);
          return found?.lens === undefined
            ? defaultLimits
            : attemptLimits(found.brewer, undefined, found.blocking, found.together);
        },
        clock: () => new Date('2026-11-08T12:00:00.000Z'),
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      assert.ok(
        brewing.command({
          kind: 'route',
          batchId: 'b1',
          recipe: 'nip',
          reason: 'label',
          source: 'label',
        }),
      );
      await brewing.drive();
      return { events: [...brewing.events()], brewers };
    } finally {
      store.close();
    }
  };

  it("gives the Cellarman's second attempt correctness's findings and acceptance's advisory one, and the next round of each its disposition", async () => {
    const { brewers } = valid(loadRecipes(noFiles));
    const outDocOf = (id: string) => brewers.find('nip', id)?.brewer.output.doc;
    const groupOf = (id: string) => groupOfStep(brewers.find('nip', id));
    let told: PromptInput | undefined;
    const earlier = new Map<string, string>();
    const disposed = new Map<string, readonly unknown[]>();
    const correctnessDoc = tasted([blockingFinding]).doc;
    const { events } = await brewed(
      { correctness: tasted([]).behaviour, acceptance: tasted([]).behaviour },
      (batch, ref) => {
        if (ref.stepId === 'implement' && ref.attempt === 2) {
          const route = routeOf(batch, ref, outDocOf, undefined, groupOf);
          told =
            route === undefined
              ? undefined
              : routeInput(route, { kind: 'text', text: correctnessDoc });
        }
        if (ref.attempt === 2 && (ref.stepId === 'correctness' || ref.stepId === 'acceptance')) {
          const rounds = earlierRoundsOf(batch, ref);
          earlier.set(ref.stepId, earlierFindingsInput(ref.stepId, rounds).text);
          disposed.set(ref.stepId, lensRounds(batch, ref.stepId)[0]?.dispositions ?? []);
        }
      },
    );
    const text = told?.text ?? '';
    assert.match(text, /^Step correctness ended: blocked \(findings\)/);
    assert.ok(text.includes(correctnessDoc), text);
    assert.match(
      text,
      /\nStep acceptance, through diff\/acceptance, asks for changes:\n- major in src\/status\.ts:40: The order asks for --json; the flag added is --JSON(\n|$)/,
    );
    // The fake runner keeps no worktree, so each blocked round's dispositions are read from the
    // events. Acceptance's round was blocked by its findings too, and a blocked round's findings
    // are read from its event too.
    assert.deepEqual(disposed.get('correctness'), [dispositions[0]]);
    assert.deepEqual(disposed.get('acceptance'), [dispositions[1]]);
    assert.equal(
      earlier.get('acceptance'),
      [
        'Round acceptance#1:',
        '- major in src/status.ts:40: The order asks for --json; the flag added is --JSON',
        "  dismissed: The order's second sentence asks for --JSON",
      ].join('\n'),
    );
    const started = events.flatMap((event) =>
      event.type === 'step.started' ? [event.stepId] : [],
    );
    assert.equal(started.at(-1), 'open-pull-request');
  });

  it("sends the batch back again for acceptance's changes alone, a round of the two its group shares (ADR 0354)", async () => {
    const asks = tasted([advisoryFinding]).behaviour;
    const { events } = await brewed(
      { correctness: tasted([]).behaviour, acceptance: asks },
      () => {},
      // Correctness's finding only: an out doc any Foedrum reads.
      dispositions.slice(0, 1),
    );
    const routes = events.flatMap((event) =>
      event.type === 'step.scheduled' && event.route !== undefined
        ? [`${event.stepId}#${event.attempt} from ${event.route.from}`]
        : [],
    );
    // Acceptance asked for changes in both rounds, and each round went back along the group's route.
    assert.deepEqual(routes, ['implement#2 from correctness', 'implement#3 from acceptance']);
  });
});
