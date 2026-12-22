// A stocktake recipe is one whose `stocktaking` group is of Stocktakers and that has a writeReport
// step, whatever its name (#1986): its batch is recorded, rechecked, reported and held as a
// `stocktake` batch is. The two share one findings file per repository, keyed by recipe: a report
// reads it as the remote holds it then, replaces its own recipe's findings and header, and keeps
// every other's. A fixture recipe `security-stocktake` through wireDriver on fakes: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { isHeld } from '../../src/engine/plan-applied.ts';
import { type ReportFinding, stocktakePlan } from '../../src/engine/stocktake.ts';
import { earlierRecorded, recordedStocktake } from '../../src/engine/stocktake-record.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { Git } from '../../src/workspace/git.ts';
import { claudeModels } from '../helpers/models.ts';
import {
  AUDIT_COMMIT,
  atStartOf,
  BATCH,
  filedFinding,
  filedIn,
  findingsFile,
  GENERAL,
  group,
  hunter,
  loadedWith,
  PLAIN,
  report,
  SECURITY,
  SHORT_GENERAL,
  SHORT_SECURITY,
  SHORT_TIP,
  sceptic,
  TIP,
  takeStock,
  WALKED,
} from '../helpers/security-stocktake.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

const GENERAL_LENSES = ['security'];
const SECURITY_LENSES = ['necessity', 'security'];
const generalHeader = { commit: SHORT_GENERAL, lenses: GENERAL_LENSES };
const securityHeader = { commit: SHORT_SECURITY, lenses: SECURITY_LENSES };

/** Open, refuted and fixed findings of `recipe`, each with `prefix` in its text. */
const threeOf = (recipe: string, prefix: string) => [
  filedFinding(recipe, `${prefix}-open`),
  filedFinding(recipe, `${prefix}-refuted`, { refuted: true }),
  filedFinding(recipe, `${prefix}-fixed`, { fixed: true }),
];

/** `findings` of `recipe`, by their `what`, to compare them whatever their order. */
const ofRecipe = <T extends { recipe: string; what: string }>(
  findings: readonly T[],
  recipe: string,
): T[] =>
  findings.filter((each) => each.recipe === recipe).sort((a, b) => a.what.localeCompare(b.what));

const whatsOf = (findings: readonly { what: string }[]): string[] =>
  findings.map(({ what }) => what).sort();

const walkRef = { batchId: BATCH, stepId: 'walk-through', attempt: 1 };

/** Asserts the batch waits for a person's session of the walk-through, which no test opens. */
const assertWaitsForWalk = ({ driver }: Awaited<ReturnType<typeof takeStock>>): void => {
  const lane = driver.state().batches.get(BATCH)?.lane;
  assert.deepEqual(lane?.kind === 'stuck' ? lane.reason : lane, {
    kind: 'waiting_for_session',
    stepId: 'walk-through',
  });
};

describe('a stocktake recipe of any name (#1986)', () => {
  const f = serveFixture();

  const securityStocktake = () => ({ recipe: SECURITY, loaded: loadedWith(PLAIN) });
  const generalStocktake = () => ({
    recipe: 'stocktake',
    loaded: loadedWith(PLAIN),
    body: 'acme/web\nlenses: security\n',
  });

  it('a stocktake recipe of another name is recorded and reported', async () => {
    const { driver, manager, written, pushed, api } = await takeStock(f, securityStocktake());
    const recorded = recordedStocktake(driver.state(), BATCH);
    const { steps = [] } = (recorded ?? {}) as { steps?: { step: string; lens: string }[] };
    assert.deepEqual(
      [recorded?.repo, recorded?.commit, steps.map(({ step, lens }) => `${step} ${lens}`).sort()],
      ['acme/web', TIP, ['necessity diff/necessity', 'security diff/security']],
    );
    const read = manager.calls.flatMap((call) =>
      call.kind === 'fromCommit' ? [`${call.ref.stepId} ${call.sha}`] : [],
    );
    assert.deepEqual(read.sort(), [`necessity ${TIP}`, `refute ${TIP}`, `security ${TIP}`]);
    assert.deepEqual(pushed, [`${AUDIT_COMMIT} foedrum/audits/stocktake`]);
    const filed = filedIn(written);
    assert.deepEqual(Object.keys(filed.recipes), [SECURITY]);
    assert.equal(filed.recipes[SECURITY]?.commit, SHORT_TIP);
    assert.deepEqual([...(filed.recipes[SECURITY]?.lenses ?? [])].sort(), SECURITY_LENSES);
    assert.deepEqual(filed.findings.map(({ recipe, what }) => `${recipe} ${what}`).sort(), [
      `${SECURITY} WHAT-necessity`,
      `${SECURITY} WHAT-security`,
    ]);
    const comments = api.comments.get('acme/brewery#12') ?? [];
    const report = comments.find(({ body }) => body.includes('Stocktake of `acme/web`'));
    assert.match(report?.body ?? '', /WHAT-security/);
    assert.match(report?.body ?? '', /WHAT-necessity/);
  });

  it('a general stocktake after a security stocktake keeps the security findings', async () => {
    const security = threeOf(SECURITY, 'SECURITY');
    const { written } = await takeStock(f, {
      ...generalStocktake(),
      remote: () => findingsFile({ [SECURITY]: securityHeader }, security),
    });
    const filed = filedIn(written);
    assert.deepEqual(filed.recipes, {
      [SECURITY]: securityHeader,
      stocktake: { commit: SHORT_TIP, lenses: GENERAL_LENSES },
    });
    assert.deepEqual(ofRecipe(filed.findings, SECURITY), ofRecipe(security, SECURITY));
    assert.deepEqual(whatsOf(ofRecipe(filed.findings, 'stocktake')), ['WHAT-security']);
  });

  it('a security stocktake after a general stocktake keeps the general findings', async () => {
    const general = threeOf('stocktake', 'GENERAL');
    const { written } = await takeStock(f, {
      ...securityStocktake(),
      remote: () => findingsFile({ stocktake: generalHeader }, general),
    });
    const filed = filedIn(written);
    assert.deepEqual(filed.recipes.stocktake, generalHeader);
    assert.equal(filed.recipes[SECURITY]?.commit, SHORT_TIP);
    assert.deepEqual(ofRecipe(filed.findings, 'stocktake'), ofRecipe(general, 'stocktake'));
    assert.deepEqual(whatsOf(ofRecipe(filed.findings, SECURITY)), [
      'WHAT-necessity',
      'WHAT-security',
    ]);
  });

  it('a later stocktake replaces only the findings and header of its own recipe', async () => {
    const security = threeOf(SECURITY, 'SECURITY');
    const { written } = await takeStock(f, {
      ...generalStocktake(),
      remote: () =>
        findingsFile({ [SECURITY]: securityHeader, stocktake: generalHeader }, [
          ...security,
          ...threeOf('stocktake', 'GENERAL'),
        ]),
    });
    const filed = filedIn(written);
    assert.deepEqual(filed.recipes.stocktake, { commit: SHORT_TIP, lenses: GENERAL_LENSES });
    // The open one is carried over by the recheck; the refuted and the fixed one go.
    assert.deepEqual(whatsOf(ofRecipe(filed.findings, 'stocktake')), [
      'GENERAL-open',
      'WHAT-security',
    ]);
    assert.deepEqual(filed.recipes[SECURITY], securityHeader);
    assert.deepEqual(ofRecipe(filed.findings, SECURITY), ofRecipe(security, SECURITY));
  });

  it('a security stocktake rechecks its own open finding and files it under its own recipe', async () => {
    const general = [filedFinding('stocktake', 'GENERAL-open')];
    const { written } = await takeStock(f, {
      ...securityStocktake(),
      remote: () =>
        findingsFile({ stocktake: generalHeader, [SECURITY]: securityHeader }, [
          ...general,
          filedFinding(SECURITY, 'SECURITY-open'),
        ]),
      claims: [{ id: 1, state: 'fixed', file: 'src/x.ts', line: 40, reason: 'CLAIM' }],
      answers: [{ id: 1, fixed: true, reason: 'ANSWER' }],
    });
    const filed = filedIn(written);
    const rechecked = filed.findings.find(({ what }) => what === 'SECURITY-open');
    assert.deepEqual(
      [rechecked?.recipe, rechecked?.fixed, rechecked?.reason],
      [SECURITY, true, 'ANSWER'],
    );
    assert.deepEqual(ofRecipe(filed.findings, 'stocktake'), general);
  });

  it('a report keeps what another recipe pushed after the batch started', async () => {
    const security = threeOf(SECURITY, 'SECURITY');
    let remote: string | undefined;
    const { written } = await takeStock(f, {
      ...generalStocktake(),
      remote: () => remote,
      // A security stocktake pushes while this batch's sceptic runs.
      answer: ({ ref }) => {
        if (ref.stepId === 'refute') {
          remote = findingsFile({ [SECURITY]: securityHeader }, security);
        }
        return undefined;
      },
    });
    const filed = filedIn(written);
    assert.deepEqual(filed.recipes[SECURITY], securityHeader);
    assert.deepEqual(ofRecipe(filed.findings, SECURITY), ofRecipe(security, SECURITY));
  });

  it('a report replaces a findings file that names no recipe, rechecking and keeping none of it', async () => {
    const { recipe: _recipe, ...old } = filedFinding('stocktake', 'OLD-open');
    const { driver, written, manager } = await takeStock(f, {
      ...generalStocktake(),
      remote: () =>
        JSON.stringify({
          repo: 'acme/web',
          commit: SHORT_GENERAL,
          lenses: GENERAL_LENSES,
          findings: [old],
        }),
    });
    assert.equal(earlierRecorded(driver.state(), BATCH), undefined);
    assert.deepEqual(manager.resolved, []);
    const filed = filedIn(written);
    assert.deepEqual(filed.recipes, {
      stocktake: { commit: SHORT_TIP, lenses: GENERAL_LENSES },
    });
    assert.deepEqual(whatsOf(filed.findings), ['WHAT-security']);
  });

  it("a stocktake rechecks only its own recipe's earlier findings", async () => {
    const loaded = loadedWith(PLAIN);
    const { driver, manager, store } = await takeStock(f, {
      recipe: 'stocktake',
      loaded,
      body: 'acme/web\nlenses: security\n',
      // The other recipe's header and finding come first.
      remote: () =>
        findingsFile({ [SECURITY]: securityHeader, stocktake: generalHeader }, [
          filedFinding(SECURITY, 'SECURITY-open'),
          filedFinding('stocktake', 'GENERAL-open'),
        ]),
    });
    const earlier = earlierRecorded(driver.state(), BATCH);
    assert.equal(earlier?.commit, GENERAL);
    assert.deepEqual(whatsOf(earlier?.findings ?? []), ['GENERAL-open']);
    assert.deepEqual(manager.resolved, [SHORT_GENERAL]);

    const diffs: (readonly string[])[] = [];
    const git: Git = async (_cwd, args) => {
      if (args.includes('diff')) diffs.push(args);
      return { code: 0, stdout: args.includes('diff') ? 'src/changed.ts\0' : '', stderr: '' };
    };
    const plans = createAttemptPlans({
      state: () => atStartOf(store, 'security'),
      brewers: loaded.brewers,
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
      orderText: async () => 'acme/web\n',
      orderComments: async () => [],
      git,
      files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
      random: () => Buffer.from('ab'.repeat(16), 'hex'),
    });
    const { prompt } = await plans.plan({
      ref: { batchId: BATCH, stepId: 'security', attempt: 1 },
      limits: { outDoc: { file: 'out.md', schema: OutDocFrontmatter } },
    });
    assert.match(prompt, /GENERAL-open/);
    assert.doesNotMatch(prompt, /SECURITY-open/);
    assert.equal(diffs.length, 1, JSON.stringify(diffs));
    assert.deepEqual(diffs[0]?.slice(-2), [GENERAL, TIP]);
  });

  it("the walk-through is given only the findings of the batch's own recipe", async () => {
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded: loadedWith(WALKED),
      remote: () =>
        findingsFile({ stocktake: generalHeader, [SECURITY]: securityHeader }, [
          filedFinding('stocktake', 'GENERAL-open'),
          filedFinding(SECURITY, 'SECURITY-open'),
        ]),
    });
    assertWaitsForWalk(taken);
    const findings = stocktakePlan(taken.driver.state(), walkRef)
      .findings as readonly (ReportFinding & { recipe: string })[];
    assert.deepEqual(findings.map(({ recipe, what }) => `${recipe} ${what}`).sort(), [
      `${SECURITY} SECURITY-open`,
      `${SECURITY} WHAT-necessity`,
      `${SECURITY} WHAT-security`,
    ]);
  });

  it('the walk-through plan of a stocktake recipe of another name is held', async () => {
    const taken = await takeStock(f, { recipe: SECURITY, loaded: loadedWith(WALKED) });
    assertWaitsForWalk(taken);
    assert.equal(isHeld(taken.driver.state(), walkRef), true);
  });

  it("a batch a person moves to another stocktake recipe records that recipe's own stocktake", async () => {
    let failing = true;
    const { driver, drive, log, written, started } = await takeStock(f, {
      ...generalStocktake(),
      remote: () =>
        findingsFile({ stocktake: generalHeader, [SECURITY]: securityHeader }, [
          filedFinding('stocktake', 'GENERAL-open'),
          filedFinding(SECURITY, 'SECURITY-open'),
        ]),
      answer: () =>
        failing ? { kind: 'failed', retryable: false, reason: 'claude crashed' } : undefined,
    });
    assert.equal(driver.state().batches.get(BATCH)?.lane.kind, 'stuck');
    failing = false;
    const moved = log.issue(
      {
        kind: 'recipe',
        batchId: BATCH,
        recipe: SECURITY,
        reason: 'the security hunters',
        by: 'ann',
        via: 'terminal',
      },
      new Date('2026-12-19T12:00:00.000Z'),
    );
    assert.equal(moved.kind, 'accepted', JSON.stringify(moved));
    const before = started.length;
    await drive();
    const rerun = started.slice(before);
    assert.ok(rerun.includes('security') && rerun.includes('refute'), rerun.join(', '));
    assert.deepEqual(whatsOf(earlierRecorded(driver.state(), BATCH)?.findings ?? []), [
      'SECURITY-open',
    ]);
    assert.deepEqual(whatsOf(ofRecipe(filedIn(written).findings, 'stocktake')), ['GENERAL-open']);
  });

  it('counts no recipe with a writeReport step and no stocktaking group as a stocktake', () => {
    const stocktakesOf = (steps: readonly unknown[]) => {
      const recipe = loadedWith(steps).recipes.find(SECURITY);
      assert.ok(recipe, `the recipe ${SECURITY} did not load`);
      return recipe.stocktakes;
    };
    assert.equal(stocktakesOf(PLAIN)?.name, SECURITY);
    assert.equal(stocktakesOf([sceptic, report]), undefined);
  });

  it('records no stocktake for a recipe of Stocktakers with no writeReport step', async () => {
    const { driver, started } = await takeStock(f, {
      recipe: SECURITY,
      loaded: loadedWith([group(hunter('security'), hunter('necessity')), sceptic]),
    });
    assert.deepEqual([...started].sort(), ['necessity', 'refute', 'security']);
    assert.equal(recordedStocktake(driver.state(), BATCH), undefined);
  });
});
