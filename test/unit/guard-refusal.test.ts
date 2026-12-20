// Where an attempt the tests guard refused, and a Taster's finding on the Gauger's tests, go back to:
// the proven step of a recipe, the rounds of a findings route that sent a round there,
// and what the Gauger reads of the findings that are its own.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  gaugerOf,
  handOnOf,
  handOverOf,
  provenStepOf,
  TESTS_GUARD_REFUSAL,
} from '../../src/engine/guard-refusal.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import {
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe } from '../helpers/fake-recipes.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const deepBrew = loaded.recipes.find('deep-brew');
assert.ok(deepBrew !== undefined);

const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'x', source: 'label' }),
];
const TIP = 'c'.repeat(40);

/** An attempt that ran and succeeded on `TIP`, scheduled under `route` when it has one. */
const done = (stepId: string, attempt: number, route?: ScheduleRoute): Event[] => [
  scheduledAttempt(stepId, attempt, route),
  startedAttempt(stepId, attempt, TIP),
  succeededAttempt(stepId, attempt, TIP),
];
const batchOf = (events: Event[]) => {
  const batch = fold([...head, ...events]).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

describe('provenStepOf and gaugerOf (ADR 0528)', () => {
  it('names the step the first red proof proves, or none when the recipe has no red proof', () => {
    assert.equal(provenStepOf(deepBrew), 'gauge');
    assert.equal(provenStepOf(fakeRecipe({ steps: ['gauge', 'implement'] })), undefined);
  });

  it("names the proven step for a lone step whose findings route goes to another step: the final Taster's", () => {
    assert.equal(gaugerOf(deepBrew, 'taste'), 'gauge');
  });

  it('names none for a step whose findings route already goes to the proven step', () => {
    assert.equal(gaugerOf(deepBrew, 'taste-tests'), undefined);
    assert.equal(gaugerOf(deepBrew, 'implement'), undefined);
  });

  it('names none for a step with no findings route', () => {
    assert.equal(gaugerOf(deepBrew, 'green'), undefined);
  });

  it("names none for a child of a parallel group, whose group's route settles its findings", () => {
    const grouped = fakeRecipe({
      steps: ['gauge', 'implement', 'tasting'],
      groups: { tasting: ['taste-a', 'taste-b'] },
      routes: { 'taste-a': { findings: 'implement' } },
      proven: 'gauge',
    });
    assert.equal(gaugerOf(grouped, 'taste-a'), undefined);
    // The same step outside a group does go to the Gauger.
    const lone = fakeRecipe({
      steps: ['gauge', 'implement', 'taste-a'],
      routes: { 'taste-a': { findings: 'implement' } },
      proven: 'gauge',
    });
    assert.equal(gaugerOf(lone, 'taste-a'), 'gauge');
  });
});

describe('handOverOf (ADR 0528)', () => {
  const refusal = `${TESTS_GUARD_REFUSAL}the attempt changed a test`;
  const beforeImplement = [...done('gauge', 1), ...done('red', 1), ...done('taste-tests', 1)];

  it('names the proven step for the first refusal of the step in the pass', () => {
    const batch = batchOf([...beforeImplement, scheduledAttempt('implement', 1)]);
    assert.equal(handOverOf(deepBrew, batch, 'implement', refusal), 'gauge');
  });

  it('names none for the second refusal in the pass, after the Gauger had its round', () => {
    const batch = batchOf([
      ...beforeImplement,
      ...done('gauge', 2, { from: 'implement', why: 'failed' }),
      scheduledAttempt('implement', 2),
    ]);
    assert.equal(handOverOf(deepBrew, batch, 'implement', refusal), undefined);
  });

  it("counts a round the red proof's failed route sent to the Gauger as no hand-over", () => {
    const batch = batchOf([
      ...beforeImplement,
      ...done('gauge', 2, { from: 'red', why: 'failed' }),
      scheduledAttempt('implement', 1),
    ]);
    assert.equal(handOverOf(deepBrew, batch, 'implement', refusal), 'gauge');
  });

  it('names none for a failure that is no refusal of the guard', () => {
    const batch = batchOf([...beforeImplement, scheduledAttempt('implement', 1)]);
    assert.equal(handOverOf(deepBrew, batch, 'implement', 'claude crashed'), undefined);
  });

  it('names none in a recipe with no red proof, whatever the reason', () => {
    const recipe = fakeRecipe({ steps: ['implement'] });
    const batch = batchOf([scheduledAttempt('implement', 1)]);
    assert.equal(handOverOf(recipe, batch, 'implement', refusal), undefined);
  });

  for (const stepId of ['fine', 'blend']) {
    it(`names none for deep-brew's ${stepId} step, which has no findings route to the proven step`, () => {
      const batch = batchOf([...beforeImplement, scheduledAttempt(stepId, 1)]);
      assert.equal(handOverOf(deepBrew, batch, stepId, refusal), undefined);
    });
  }

  /** A recipe whose group of `taste-a` and `taste-b` sends its findings back to `goto`. */
  const grouped = (goto: string) =>
    fakeRecipe({
      steps: ['gauge', 'implement', 'tasting'],
      groups: { tasting: ['taste-a', 'taste-b'] },
      routes: { 'taste-a': { findings: goto } },
      proven: 'gauge',
    });

  it("names none for a child of a parallel group whose group's findings route does not reach the proven step", () => {
    const batch = batchOf([scheduledAttempt('taste-a', 1)]);
    assert.equal(handOverOf(grouped('implement'), batch, 'taste-a', refusal), undefined);
  });

  it("names the proven step for a child of a parallel group whose group's route goes to it: regression test", () => {
    const batch = batchOf([scheduledAttempt('taste-a', 1)]);
    assert.equal(handOverOf(grouped('gauge'), batch, 'taste-a', refusal), 'gauge');
  });
});

describe('handOnOf (ADR 0528)', () => {
  it('names none for a step the batch has no attempt of', () => {
    const batch = batchOf([...done('gauge', 1)]);
    assert.equal(handOnOf(deepBrew, batch, 'no-such-step', 1), undefined);
  });

  it('names none for a round the step has no attempt of', () => {
    const batch = batchOf([...done('gauge', 1)]);
    assert.equal(handOnOf(deepBrew, batch, 'gauge', 7), undefined);
  });
});

describe('the rounds of a findings route that sent a round to the Gauger (ADR 0528)', () => {
  const upToTaste = [...done('gauge', 1), ...done('red', 1), ...done('implement', 1)];

  it("count the Gauger's round along with the Cellarman's, as rounds of the Taster's route", () => {
    const batch = batchOf([
      ...upToTaste,
      ...done('gauge', 2, { from: 'taste', why: 'findings' }),
      ...done('implement', 2, { from: 'taste', why: 'findings' }),
    ]);
    assert.equal(deepBrew.rounds(batch, 'taste', 'findings'), 2);
    assert.equal(deepBrew.loopBack(batch, 'taste', 'findings'), 'implement');
  });

  it('leave out the round another step’s route sent to the Gauger', () => {
    const batch = batchOf([
      ...upToTaste,
      ...done('gauge', 2, { from: 'taste-tests', why: 'findings' }),
    ]);
    assert.equal(deepBrew.rounds(batch, 'taste', 'findings'), 0);
  });

  it('count a round once for a route that already goes to the Gauger', () => {
    const batch = batchOf([
      ...upToTaste,
      ...done('gauge', 2, { from: 'taste-tests', why: 'findings' }),
    ]);
    assert.equal(deepBrew.rounds(batch, 'taste-tests', 'findings'), 1);
  });
});

describe("the route input of a Gauger round a Taster's findings sent back (ADR 0528)", () => {
  const found = (file: string, line: number) => ({
    file,
    line,
    severity: 'major' as const,
    why: `the check at ${file} cannot fail`,
    introduced: true,
    confidence: 0.9,
  });
  const routeOfRound = (ofGauger?: readonly number[]) => {
    const batch = batchOf([
      ...done('gauge', 1),
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, TIP),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...roundRef('taste', 1),
        outcome: {
          kind: 'failed',
          retryable: false,
          reason: 'blocked (findings): Changes asked for',
        },
        findings: {
          kept: [found('src/add.mjs', 7), found('test/add.test.mjs', 2)],
          more: 0,
          ...(ofGauger === undefined ? {} : { ofGauger: [...ofGauger] }),
        },
      }),
      scheduledAttempt('gauge', 2, { from: 'taste', why: 'findings' }),
    ]);
    return routeOf(batch, roundRef('gauge', 2), () => undefined);
  };

  it('names the findings of the Gauger and says the rest wait for the Cellarman', () => {
    assert.equal(
      routeOfRound([1])?.text,
      [
        'Step taste ended: blocked (findings): Changes asked for',
        [
          'Of its findings, these name tests the guard keeps from the Cellarman, so they are yours; the rest wait for the Cellarman, so leave them as they are:',
          '- major in test/add.test.mjs:2: the check at test/add.test.mjs cannot fail',
        ].join('\n'),
      ].join('\n\n'),
    );
  });

  it('names none when the end named no finding of the Gauger: regression test', () => {
    const plain = 'Step taste ended: blocked (findings): Changes asked for';
    assert.equal(routeOfRound()?.text, plain);
    assert.equal(routeOfRound([])?.text, plain);
  });
});
