// What a gated stocktake says of the hunters it skipped, and the refusals around a gate: the report
// claims no lens that never ran, a findings file of another repository is replaced, an order's
// `lenses:` line is read against the recipe's own lenses, and only a Watchman is given the hunters.
// Through wireDriver on fakes, or pure: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import type { AttemptStart } from '../../src/engine/brewer-runner.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { fold, latestAttempt } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { sharedFindingsText } from '../../src/engine/stocktake.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { finishedAttempt } from '../helpers/finished-attempt.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import {
  BATCH,
  filedFinding,
  filedIn,
  filesWith,
  findingsFile,
  GATED,
  group,
  loadedWith,
  PLAIN,
  report,
  SECURITY,
  SHORT_SECURITY,
  sceptic,
  takeStock,
  watch,
} from '../helpers/security-stocktake.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { WALK_BATCH, walkEvents } from '../helpers/stocktake-walk.ts';

const answering =
  (fields: Record<string, boolean>) =>
  ({ ref }: AttemptStart): Ending | undefined =>
    ref.stepId === 'watch'
      ? {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Drafted', assumptions: [], fields },
        }
      : undefined;

describe('the report of a stocktake with skipped hunters', () => {
  const f = serveFixture();

  for (const [fields, lenses, through] of [
    [{ web: false, paths: true }, ['necessity'], 'through `necessity`.'],
    [{ web: false, paths: false }, [], 'through no lens: every hunter was skipped.'],
  ] as const) {
    it(`names only the lenses that ran: ${lenses.length}`, async () => {
      const { api, written } = await takeStock(f, {
        recipe: SECURITY,
        loaded: loadedWith(GATED),
        answer: answering(fields),
      });
      assert.deepEqual(filedIn(written).recipes[SECURITY]?.lenses, lenses);
      const comments = api.comments.get('acme/brewery#12') ?? [];
      const report = comments.find(({ body }) => body.includes('Stocktake of `acme/web`'));
      assert.ok(report?.body.includes(through), report?.body);
    });
  }

  it('refuses a lenses line that names a lens its recipe does not hunt through', async () => {
    const { driver, started } = await takeStock(f, {
      recipe: SECURITY,
      loaded: loadedWith(PLAIN),
      body: 'acme/web\nlenses: correctness\n',
    });
    assert.deepEqual(started, []);
    const step = driver.state().batches.get(BATCH)?.steps.get('security');
    const latest = step === undefined ? undefined : latestAttempt(step);
    const outcome = latest?.phase === 'finished' ? latest.outcome : undefined;
    assert.match(
      outcome?.kind === 'failed' ? outcome.reason : '',
      /the stocktake has no lens correctness/,
    );
  });
});

describe('sharedFindingsText: the findings file a report commits', () => {
  const header = { commit: SHORT_SECURITY, lenses: ['diff/security'] };
  const own = findingsFile({ [SECURITY]: header }, [filedFinding(SECURITY, 'WHAT-own')]);

  it('replaces a held file of another repository, whose findings are about other code', () => {
    const held = findingsFile({ stocktake: header }, [filedFinding('stocktake', 'WHAT-held')]);
    assert.equal(sharedFindingsText(own, held.replace('acme/web', 'acme/api')), own);
  });
});

describe('a gate the loader cannot read', () => {
  it('names the missing brewer of a gated step in a group, not its when', () => {
    const gone = brewerStep('gone', 'no-such-brewer', {
      model: 'standard',
      effort: 'larger',
      when: 'watch.web',
    });
    const loaded = loadRecipes(filesWith([watch, group(gone), sceptic, report]));
    assert.equal(loaded.valid, false);
    const problems = loaded.valid ? [] : loaded.problems;
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0] ?? '', /no brewer "no-such-brewer"/);
  });
});

describe('which recipe is a stocktake, and which hunters are whose', () => {
  const AT_STEP = { model: 'standard', effort: 'larger' } as const;
  const [security, necessity] = ['security', 'necessity'].map((lens) => ({
    ...AT_STEP,
    lens: `diff/${lens}`,
  }));

  it('is no stocktake when the stocktaking group holds another brewer than a Stocktaker', () => {
    const taster = brewerStep('coverage', 'taster', { ...AT_STEP, lens: 'plan/coverage' });
    const mixed = {
      ...group(brewerStep('security', 'stocktaker', security), taster),
      onFindings: { goto: 'watch', maxRounds: 2 },
    };
    const { recipes } = loadedWith([watch, mixed, sceptic, report]);
    assert.equal(recipes.find(SECURITY)?.stocktakes, undefined);
  });

  it('gives each of two Watchmen only the hunters that read its own fields', () => {
    const second = brewerStep('second', 'watchman', AT_STEP);
    const hunters = group(
      brewerStep('security', 'stocktaker', { ...security, when: 'watch.web' }),
      brewerStep('necessity', 'stocktaker', { ...necessity, when: 'second.paths' }),
    );
    const { brewers } = loadedWith([watch, second, hunters, sceptic, report]);
    assert.deepEqual(brewers.find(SECURITY, 'watch')?.hunters, [
      { field: 'web', lens: 'diff/security' },
    ]);
    assert.deepEqual(brewers.find(SECURITY, 'second')?.hunters, [
      { field: 'paths', lens: 'diff/necessity' },
    ]);
  });
});

describe('a gated hunter of a batch whose Watchman ran twice', () => {
  /** Attempt `attempt` of the Watchman, succeeded with `fields`. */
  const drafted = (attempt: number, fields: Record<string, boolean>) =>
    finishedAttempt(BATCH, 'watch', attempt, {
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Drafted', assumptions: [], fields },
      },
    });

  it('is skipped or run by the fields of the latest out doc, not of an earlier one', () => {
    const recipe = loadedWith(GATED).recipes.find(SECURITY);
    assert.ok(recipe, `the recipe ${SECURITY} did not load`);
    const batch = fold([
      eventBuilders['batch.ordered']({ batchId: BATCH, order: { issue: 12 } }),
      recipeChosenBy.label({ batchId: BATCH, recipe: SECURITY, reason: 'label' }),
      ...drafted(1, { web: true, paths: false }),
      ...drafted(2, { web: false, paths: true }),
    ]).batches.get(BATCH);
    assert.ok(batch !== undefined);
    assert.deepEqual(
      [recipe.skip(batch, 'security'), recipe.skip(batch, 'necessity')],
      ['watch.web', undefined],
    );
  });

  it('is not skipped while the Watchman has no out doc', () => {
    const recipe = loadedWith(GATED).recipes.find(SECURITY);
    assert.ok(recipe, `the recipe ${SECURITY} did not load`);
    const batch = fold([
      eventBuilders['batch.ordered']({ batchId: BATCH, order: { issue: 12 } }),
      recipeChosenBy.label({ batchId: BATCH, recipe: SECURITY, reason: 'label' }),
    ]).batches.get(BATCH);
    assert.ok(batch !== undefined);
    assert.equal(recipe.skip(batch, 'security'), undefined);
  });
});

describe('the input hunters', () => {
  it('is left out for a step that is no Watchman, which has no hunters', () => {
    const batch = fold(walkEvents([])).batches.get(WALK_BATCH);
    assert.ok(batch !== undefined);
    const inputs = [{ name: 'hunters', from: 'hunters', trusted: false as const }];
    assert.deepEqual(
      inputsOf({ inputs, batch, stepBrewer: () => undefined, worktree: '/work' }),
      [],
    );
  });
});
