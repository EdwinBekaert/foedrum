import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  addedLines,
  type Key,
  type RunRecord,
  recipeText,
  summarize,
  tableMarkdown,
} from '../../scripts/tasting-compare/core.ts';
import {
  nextPlanRun,
  PLAN_SETUPS,
  type PlanRunRecord,
  type PlanSetupName,
  planRecipes,
  planRecipeText,
  planRecordOf,
  planRunFailure,
  planTableMarkdown,
  readPlanKey,
  readSeededPlan,
  scorePlanRun,
  scriptedPlanTastings,
  subOrdersOfWhy,
  summarizePlan,
} from '../../scripts/tasting-compare/plan.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import type { Receipt, StuckReason } from '../../src/schemas/events.ts';
import { type PlannedSubOrder, PlanOutDoc } from '../../src/schemas/plan.ts';
import { Recipe } from '../../src/schemas/recipe.ts';
import { eventBuilders } from '../helpers/events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const USAGE = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 300 };

const root = join(import.meta.dirname, '..', '..');
const fixture = join(root, 'tasting-room', 'seeded');
const planFixture = join(fixture, 'plan');
const readText = (...path: string[]): string => readFileSync(join(...path), 'utf8');
const SETUP_NAMES = Object.keys(PLAN_SETUPS) as PlanSetupName[];

/** A default recipe's Taster steps that review a plan, as its group names them. */
const lensStepsOf = (name: string) => {
  const shipped = readdirSync(join(root, 'defaults', 'recipes'));
  assert.ok(shipped.includes(`${name}.jsonc`), `no default recipe ${name}: ${shipped.join(', ')}`);
  const recipe = Recipe.parse(parseJsonc(readText(root, 'defaults', 'recipes', `${name}.jsonc`)));
  const group = recipe.steps.find((step) => 'parallel' in step);
  assert.ok(group !== undefined && 'parallel' in group);
  return group.parallel;
};

/** The seeded plan as its out doc's fields, parsed by the plan's own schema. */
const seededSubOrders = (): PlannedSubOrder[] => {
  const { doc, summary } = readSeededPlan(readText(planFixture, 'plan.json'));
  const parsed = PlanOutDoc.parse({ status: 'done', summary, ...doc });
  assert.ok(parsed.subOrders !== undefined);
  return parsed.subOrders;
};

const plantedKey = () => readPlanKey(readText(planFixture, 'key.json'));

describe('the seeded plan', () => {
  it('the seeded plan plants exactly one mistake per default plan lens', () => {
    const shipped = readdirSync(join(root, 'defaults', 'lenses', 'plan'))
      .map((name) => `plan/${name.slice(0, -'.md'.length)}`)
      .sort();
    assert.deepEqual(
      plantedKey()
        .mistakes.map(({ lens }) => lens)
        .sort(),
      shipped,
    );
  });

  it('the seeded plan is a done plan whose key names only its sub-orders and fields', () => {
    const subOrders = seededSubOrders();
    const planted = new Set<string>();
    for (const { id, subOrders: named, field } of plantedKey().mistakes) {
      assert.ok(named.length > 0, id);
      for (const name of named) {
        const entry: unknown = subOrders.find((subOrder) => subOrder.id === name);
        assert.ok(entry !== undefined, `${id} names no sub-order ${name}`);
        let value: unknown = entry;
        for (const part of field.split('.')) {
          value = (value as Record<string, unknown>)[part];
        }
        assert.ok(value !== undefined, `${id}: ${name} has no ${field}`);
        assert.equal(planted.has(name), false, `${name} holds two mistakes`);
        planted.add(name);
      }
    }
    // Four sub-orders hold nothing, as controls.
    assert.deepEqual(
      subOrders
        .map(({ id }) => id)
        .filter((id) => !planted.has(id))
        .sort(),
      ['past-date', 'readme', 'remind', 'rename'],
    );
  });

  it("the seeded plan's touches exist at the base, or are marked new", () => {
    const base = addedLines(readText(fixture, '0001-Start-pantry.patch'));
    for (const { id, repo, touches } of seededSubOrders()) {
      assert.equal(repo, 'demo/web', id);
      for (const { path, new: isNew } of touches) {
        assert.equal(base.has(path), isNew !== true, `${id}: ${path}`);
      }
    }
  });

  it('the seeded plan leaves only its planted pair side by side on one file', () => {
    const subOrders = seededSubOrders();
    const waitsFor = (id: string): Set<string> => {
      const found = new Set<string>();
      const walk = (at: string): void => {
        for (const { on } of subOrders.find((each) => each.id === at)?.dependencies ?? []) {
          if (!found.has(on)) {
            found.add(on);
            walk(on);
          }
        }
      };
      walk(id);
      return found;
    };
    const sideBySide: string[] = [];
    for (const [at, a] of subOrders.entries()) {
      for (const b of subOrders.slice(at + 1)) {
        const shared = a.touches.some(({ path }) => b.touches.some((t) => t.path === path));
        if (shared && !waitsFor(a.id).has(b.id) && !waitsFor(b.id).has(a.id)) {
          sideBySide.push(`${a.id} ${b.id}`);
        }
      }
    }
    const pair = plantedKey().mistakes.find(({ lens }) => lens === 'plan/order-and-overlap');
    assert.deepEqual(sideBySide, [pair?.subOrders.join(' ')]);
  });
});

describe('the plan setups', () => {
  const stepsOf = (setup: PlanSetupName) => Recipe.parse(parseJsonc(planRecipeText(setup))).steps;

  it('plan mode measures the plan lenses Foedrum ships, no fewer and no more', () => {
    const shipped = readdirSync(join(root, 'defaults', 'lenses', 'plan'))
      .map((name) => `plan/${name.slice(0, -'.md'.length)}`)
      .sort();
    assert.deepEqual(PLAN_SETUPS['plan-apart-5'].lenses.toSorted(), shipped);
    assert.deepEqual(PLAN_SETUPS['plan-together-5'].lenses.toSorted(), shipped);
    assert.deepEqual(
      lensStepsOf('deep-mash')
        .map(({ lens }) => lens)
        .sort(),
      shipped,
    );
    assert.deepEqual(
      PLAN_SETUPS['plan-together-mash'].lenses.toSorted(),
      lensStepsOf('mash')
        .map(({ lens }) => lens)
        .sort(),
    );
  });

  it("plan mode's recipes load with Foedrum's defaults, with no blocking step", () => {
    for (const name of SETUP_NAMES) {
      assert.doesNotMatch(planRecipeText(name), /blocking|onBlocked|openPullRequest/, name);
    }
    const loaded = loadRecipes({
      ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
      recipes: [
        { path: 'recipes/prose.jsonc', text: readText(planFixture, 'prose.jsonc') },
        ...SETUP_NAMES.map((name) => ({
          path: `recipes/${name}.jsonc`,
          text: planRecipeText(name),
        })),
      ],
    });
    assert.deepEqual(loaded.valid ? [] : loaded.problems, []);
  });

  it("a run's Brewery holds its setup's recipe and the second recipe that builds (regression test)", () => {
    const prose = readText(planFixture, 'prose.jsonc');
    for (const name of SETUP_NAMES) {
      const recipes = planRecipes(name, prose);
      assert.deepEqual(Object.keys(recipes).sort(), [
        `recipes/${name}.jsonc`,
        'recipes/prose.jsonc',
      ]);
      assert.equal(recipes['recipes/prose.jsonc'], prose);
    }
  });

  it("each apart step names the model deep-mash gives its lens, and a together step the Taster's standard (ADR 0397)", () => {
    const [plan, group] = stepsOf('plan-apart-5');
    assert.deepEqual(plan, brewerStep('plan', 'brewmaster', { model: 'strong', effort: 'larger' }));
    assert.ok(group !== undefined && 'parallel' in group);
    const models = (children: typeof group.parallel) =>
      children.map(({ lens, model }) => [lens, model]).sort();
    assert.deepEqual(models(group.parallel), models(lensStepsOf('deep-mash')));
    for (const setup of ['plan-together-5', 'plan-together-mash'] as const) {
      const step = stepsOf(setup)[1];
      assert.ok(step !== undefined && 'brewer' in step);
      assert.equal(step.model, 'standard', setup);
    }
  });
});

describe('scoring a plan run', () => {
  const key = {
    mistakes: [
      { id: 'big', lens: 'plan/sizing', subOrders: ['stats'], field: 'size.lines', what: 'big' },
      {
        id: 'overlap',
        lens: 'plan/order-and-overlap',
        subOrders: ['keep-backup', 'atomic-save'],
        field: 'dependencies',
        what: 'side by side',
      },
    ],
  };
  const finding = (why: string, lens?: string) => ({
    severity: 'major' as const,
    why,
    introduced: true,
    confidence: 0.9,
    ...(lens === undefined ? {} : { lens }),
  });
  const attempt = (
    stepId: string,
    lenses: readonly string[],
    findings: PlanRunRecord['attempts'][number]['findings'],
  ): PlanRunRecord['attempts'][number] => ({
    stepId,
    lenses,
    failure: undefined,
    findings,
    usage: USAGE,
    turns: 3,
    durationMs: 5_000,
  });
  const run = (
    setup: PlanSetupName,
    number: number,
    attempts: PlanRunRecord['attempts'],
  ): PlanRunRecord => ({
    setup,
    run: number,
    ended: 'stuck: plan_review',
    wallMs: 6_000,
    attempts,
  });

  it('a plan finding counts for the mistake whose sub-order starts its why, whatever lens it names', () => {
    const own = scorePlanRun(
      run('plan-apart-5', 1, [attempt('sizing', ['plan/sizing'], [finding('stats: too big')])]),
      key,
    );
    assert.deepEqual(own.found, [{ defect: 'big', ownLens: true }]);
    assert.deepEqual(own.others, []);
    const other = scorePlanRun(
      run('plan-apart-5', 1, [
        attempt('coverage', ['plan/coverage'], [finding('`stats`: unasked')]),
      ]),
      key,
    );
    assert.deepEqual(other.found, [{ defect: 'big', ownLens: false }]);
    const together = scorePlanRun(
      run('plan-together-5', 1, [
        attempt('taste', PLAN_SETUPS['plan-together-5'].lenses, [
          finding('stats: unasked', 'plan/coverage'),
          finding('stats: too big', 'plan/sizing'),
        ]),
      ]),
      key,
    );
    assert.deepEqual(together.found, [{ defect: 'big', ownLens: true }]);
  });

  it('a finding on a clean sub-order or on none is listed among the others', () => {
    const clean = finding('remind: reads well');
    const none = finding('the order asks for no such thing');
    const { found, others } = scorePlanRun(
      run('plan-apart-5', 1, [attempt('coverage', ['plan/coverage'], [clean, none])]),
      key,
    );
    assert.deepEqual(found, []);
    assert.deepEqual(
      others.map(({ stepId, finding: { why } }) => [stepId, why]),
      [
        ['coverage', clean.why],
        ['coverage', none.why],
      ],
    );
  });

  it('a mistake of two sub-orders counts on either', () => {
    for (const id of ['keep-backup', 'atomic-save']) {
      const { found } = scorePlanRun(
        run('plan-apart-5', 1, [
          attempt('order-and-overlap', ['plan/order-and-overlap'], [finding(`${id}: both`)]),
        ]),
        key,
      );
      assert.deepEqual(found, [{ defect: 'overlap', ownLens: true }], id);
    }
  });

  it('a finding that starts by naming both sub-orders of a mistake counts for it', () => {
    for (const why of [
      'keep-backup, atomic-save: both change one file',
      '`keep-backup` and `atomic-save`: both change one file',
    ]) {
      const { found, others } = scorePlanRun(
        run('plan-apart-5', 1, [
          attempt('order-and-overlap', ['plan/order-and-overlap'], [finding(why)]),
        ]),
        key,
      );
      assert.deepEqual(found, [{ defect: 'overlap', ownLens: true }], why);
      assert.deepEqual(others, [], why);
    }
  });

  it('a list of sub-orders counts for each mistake it names, wherever it names it (regression test)', () => {
    const score = (why: string) =>
      scorePlanRun(
        run('plan-apart-5', 1, [attempt('coverage', ['plan/coverage'], [finding(why)])]),
        key,
      ).found.map(({ defect }) => defect);
    assert.deepEqual(score('remind, stats: a clean one first'), ['big']);
    assert.deepEqual(score('stats, atomic-save: two mistakes'), ['big', 'overlap']);
  });

  it("the table's choice lines follow the runs, and say when a setup was not measured (regression test)", () => {
    const taster = (stepId: string, lenses: readonly string[], whys: readonly string[]) =>
      attempt(
        stepId,
        lenses,
        whys.map((why) => finding(why)),
      );
    const records = [
      run('plan-apart-5', 1, [
        taster('sizing', ['plan/sizing'], ['stats: too big']),
        taster('testability', ['plan/testability'], ['remove: a wish']),
      ]),
      // Fewer tokens, but more than half a mistake fewer found.
      run('plan-together-5', 1, [taster('taste', [], [])]),
    ];
    const table = planTableMarkdown(summarizePlan(records, plantedKey()), plantedKey(), {
      dryRun: false,
    });
    assert.match(table, /^- Five lenses: apart \(plan-apart-5 against plan-together-5\)$/m);
    assert.match(table, /^- Mash: not measured \(plan-apart-mash against plan-together-mash\)$/m);
  });

  it('a finding on a mistake of a lens outside the setup is listed among the others', () => {
    const { found, others } = scorePlanRun(
      run('plan-together-mash', 1, [
        attempt('taste', PLAN_SETUPS['plan-together-mash'].lenses, [
          finding('atomic-save: both', 'plan/coverage'),
        ]),
      ]),
      key,
    );
    assert.deepEqual(found, []);
    assert.equal(others.length, 1);
  });

  it('reads the sub-order at the very start of a why, with or without backticks around it', () => {
    assert.deepEqual(subOrdersOfWhy('stats: too big'), ['stats']);
    assert.deepEqual(subOrdersOfWhy('`keep-backup`: both'), ['keep-backup']);
    assert.deepEqual(subOrdersOfWhy('step-2: both'), ['step-2']);
    assert.deepEqual(subOrdersOfWhy('stats: see remind: later'), ['stats']);
    for (const why of [
      'keep-backup, atomic-save: both',
      'keep-backup and atomic-save: both',
      'keep-backup, and atomic-save: both',
      'keep-backup & atomic-save: both',
      'keep-backup/atomic-save: both',
      '`keep-backup`, `atomic-save`: both',
    ]) {
      assert.deepEqual(subOrdersOfWhy(why), ['keep-backup', 'atomic-save'], why);
    }
    for (const why of [
      'keep-backup, see atomic-save: one is not an id',
      '`keep-backup, atomic-save`: backticks around the list',
      ': no id',
      ', : no id',
      '`stats: an opening backtick only',
      'stats`: a closing backtick only',
      ' stats: a blank before it',
      'see stats: not at the start',
      'Stats: not as an id is written',
      'stats too big',
      '',
      `${'a'.repeat(100_000)} no colon`,
      `${' '.repeat(100_000)}: blanks`,
    ]) {
      assert.deepEqual(subOrdersOfWhy(why), [], why.slice(0, 40));
    }
  });

  it('a plan run that ended at its plan review did not fail, and one that ended otherwise did', () => {
    const waiting = run('plan-apart-5', 1, []);
    assert.equal(planRunFailure(waiting), undefined);
    for (const ended of ['on_tap', 'stuck: attempts_exhausted', 'cancelled', 'not ended']) {
      assert.equal(planRunFailure({ ...waiting, ended }), `the batch ended ${ended}`);
    }
  });

  it('a plan run its scripted Brewmaster ended after the first tasting round did not fail (ADR 0354)', () => {
    const ended = { ...run('plan-apart-5', 1, []), ended: 'after round 1' };
    assert.equal(planRunFailure(ended), undefined);
  });

  it('a plan run with a failed Taster attempt failed, though it ended at its plan review', () => {
    const failed = { ...attempt('sizing', ['plan/sizing'], []), failure: 'failed: invalid' };
    assert.equal(planRunFailure(run('plan-apart-5', 1, [failed])), 'sizing: failed: invalid');
  });

  it('brews a run with no record, a failed one once more, and then the next setup', () => {
    assert.deepEqual(nextPlanRun([], 2), { setup: 'plan-apart-5', run: 1, retry: false });
    const done = run('plan-apart-5', 1, []);
    assert.deepEqual(nextPlanRun([{ ...done, ended: 'on_tap' }], 1), {
      setup: 'plan-apart-5',
      run: 1,
      retry: true,
    });
    assert.deepEqual(nextPlanRun([done], 1), { setup: 'plan-together-5', run: 1, retry: false });
    const all = SETUP_NAMES.map((setup) => run(setup, 1, []));
    assert.equal(nextPlanRun(all, 1), undefined);
  });

  it('lists other findings and failed runs under the setup that ran, not the one read from it (regression test)', () => {
    const records = [
      run('plan-apart-5', 1, [
        attempt('coverage', ['plan/coverage'], [finding('remind: reads well')]),
      ]),
      { ...run('plan-apart-5', 2, []), ended: 'cancelled' },
    ];
    const table = planTableMarkdown(summarizePlan(records, plantedKey()), plantedKey(), {
      dryRun: false,
    });
    assert.match(table, /^Other findings of plan-apart-5, scored run 1:$/m);
    assert.match(table, /^- coverage: major in no file: remind: reads well$/m);
    assert.match(table, /^Failed: plan-apart-5 run 2: the batch ended cancelled$/m);
    assert.doesNotMatch(table, /Other findings of plan-apart-mash|Failed: plan-apart-mash/);
  });

  describe('a scripted plan run', () => {
    /** A run's events: the plan step, each scripted Taster as it finished, and the review. */
    const eventsOf = (setup: PlanSetupName) => {
      /** The fields of the end of `stepId`'s attempt that succeeded with `output`. */
      const succeededWith = (stepId: string, output: unknown) => ({
        at: '2026-10-15T12:00:00.000Z',
        stepId,
        attempt: 1,
        outcome: { kind: 'succeeded', output: output as null } as const,
        usage: USAGE,
        // The record reads only these of a receipt.
        receipt: { turns: 3, durationMs: 5_000 } as Receipt,
      });
      const tasters = Object.entries(scriptedPlanTastings(setup, plantedKey())).map(
        ([stepId, turns]) => ({
          event: eventBuilders['step.finished'](succeededWith(stepId, turns[0]?.tasting)),
        }),
      );
      const stuck = eventBuilders['batch.stuck']({
        at: '2026-10-15T12:00:00.000Z',
        // The record reads only the kind of a reason.
        reason: { kind: 'plan_review' } as StuckReason,
      });
      return [
        { event: eventBuilders['step.finished'](succeededWith('plan', {})) },
        ...tasters,
        { event: stuck },
      ];
    };
    const scripted = (setup: PlanSetupName, number = 1): PlanRunRecord => ({
      setup,
      run: number,
      wallMs: 6_000,
      ...planRecordOf(eventsOf(setup), setup),
    });

    it('gives every finding the dry run scripts a confidence from 0 to 1, as the schema now requires (#817)', () => {
      for (const setup of ['plan-apart-5', 'plan-together-5', 'plan-together-mash'] as const) {
        const findings = Object.values(scriptedPlanTastings(setup, plantedKey())).flatMap((turns) =>
          turns.flatMap((turn) => turn.tasting?.findings ?? []),
        );
        assert.ok(findings.length > 0, setup);
        for (const each of findings) {
          const { confidence } = each as { confidence?: unknown };
          assert.ok(
            typeof confidence === 'number' && confidence >= 0 && confidence <= 1,
            `${setup}: ${JSON.stringify(each)}`,
          );
        }
      }
    });

    it('a scripted plan run where every lens finds its mistake scores five of five', () => {
      for (const setup of ['plan-apart-5', 'plan-together-5'] as const) {
        const record = scripted(setup);
        assert.equal(planRunFailure(record), undefined, setup);
        const { found, others } = scorePlanRun(record, plantedKey());
        assert.equal(found.length, 5, setup);
        assert.ok(
          found.every(({ ownLens }) => ownLens),
          setup,
        );
        assert.deepEqual(others, [], setup);
      }
    });

    it("scores mash's two lenses two of two, together and read from the five apart", () => {
      const summaries = summarizePlan(
        SETUP_NAMES.map((setup) => scripted(setup)),
        plantedKey(),
      );
      assert.deepEqual(
        summaries.map(({ setup, found, defects }) => [setup, found, defects]),
        [
          ['plan-apart-5', [5], 5],
          ['plan-together-5', [5], 5],
          ['plan-apart-mash', [2], 2],
          ['plan-together-mash', [2], 2],
        ],
      );
      // Its two steps ran inside the five's run: two attempts' tokens, and no wall time.
      const apartMash = summaries[2];
      assert.equal(apartMash?.meanTokens.total, 2 * 1420);
      assert.ok(Number.isNaN(apartMash?.meanWallMs));
    });

    it("prints the one table: the four setups, each mistake, and ADR 0224's choice", () => {
      const table = planTableMarkdown(
        summarizePlan(
          SETUP_NAMES.map((setup) => scripted(setup)),
          plantedKey(),
        ),
        plantedKey(),
        { dryRun: false },
      );
      assert.match(table, /^\| plan-apart-5 \| 5 \/ 5 \| 5 \| 5 \|/m);
      assert.match(table, /^\| plan-apart-mash \| 2 \/ 2 \| 2 \| 2 \|/m);
      assert.match(
        table,
        /^\| Mistake \| Lens \| plan-apart-5 \| plan-together-5 \| plan-apart-mash \| plan-together-mash \|$/m,
      );
      assert.match(table, /^\| it-works \| plan\/testability \| 1\/1 \| 1\/1 \| - \| - \|$/m);
      assert.match(
        table,
        /^\| already-done \| plan\/coverage \| 1\/1 \| 1\/1 \| 1\/1 \| 1\/1 \|$/m,
      );
      assert.match(table, /^- Mash: together \(plan-apart-mash against plan-together-mash\)$/m);
      assert.match(table, /^- Five lenses: together \(plan-apart-5 against plan-together-5\)$/m);
    });

    it('a dry run says it measures nothing and makes no choice', () => {
      const table = planTableMarkdown(
        summarizePlan(
          SETUP_NAMES.map((setup) => scripted(setup)),
          plantedKey(),
        ),
        plantedKey(),
        { dryRun: true },
      );
      assert.match(table, /^\| plan-apart-5 \| 5 \/ 5 \| 5 \| 5 \|/m);
      assert.match(
        table,
        /^- A dry run measures nothing: its Tasters are scripted, so it makes no choice\.$/m,
      );
      assert.doesNotMatch(table, /^- Mash:/m);
      assert.doesNotMatch(table, /^- Five lenses:/m);
      assert.doesNotMatch(table, /together \(plan-|apart \(plan-/);
    });
  });
});

describe('the diff mode beside plan mode', () => {
  const key: Key = {
    defects: [
      {
        id: 'logic',
        lens: 'diff/correctness',
        file: 'a.ts',
        lines: [[3, 4]],
        what: 'wrong',
        severity: 'minor',
      },
      {
        id: 'unasked',
        lens: 'diff/acceptance',
        file: 'b.ts',
        lines: [[5, 5]],
        what: 'unasked',
        severity: 'minor',
      },
    ],
  };
  const taster = (stepId: string, lenses: readonly string[], findings: unknown[]) =>
    ({
      stepId,
      lenses,
      failure: undefined,
      findings,
      usage: USAGE,
      turns: 2,
      durationMs: 4_000,
    }) as RunRecord['attempts'][number];
  const major = { severity: 'major', introduced: true, confidence: 0.9 } as const;
  const records: RunRecord[] = [
    {
      setup: 'apart-7',
      run: 1,
      ended: 'on_tap',
      wallMs: 9_000,
      attempts: [
        taster(
          'correctness',
          ['diff/correctness'],
          [{ ...major, file: 'a.ts', line: 3, why: 'w' }],
        ),
        taster('acceptance', ['diff/acceptance'], [{ ...major, why: 'elsewhere' }]),
      ],
    },
    {
      setup: 'together-7',
      run: 1,
      ended: 'stuck: blocked',
      wallMs: 1_000,
      attempts: [],
    },
  ];

  // Plan mode's table stays unchanged; the line per planted defect comes after it, as a second
  // table of its own.
  it('prints the table it printed before plan mode, then the line per planted defect (#847)', () => {
    const text = tableMarkdown(summarize(records, key), key);
    const [before, ...after] = text.split('\n| Defect found by |');
    assert.equal(after.length, 1, text);
    assert.ok(
      after[0]?.startsWith(' Lens | apart-7 | together-7 | apart-nip | together-nip |\n|---|'),
      text,
    );
    assert.ok(
      after[0]?.includes(
        '\n| logic | diff/correctness | own 1, other 0, none 0 | - | own 1, other 0, none 0 | - |\n',
      ),
      text,
    );
    assert.ok(
      after[0]?.includes(
        '\n| unasked | diff/acceptance | own 0, other 0, none 1 | - | own 0, other 0, none 1 | - |\n',
      ),
      text,
    );
    assert.equal(
      before,
      [
        '| Setup | Found (mean) | Per run | Own lens (mean) | Other findings (mean) | Input | Output | Cache read | Cache write | Tokens | Turns | Attempts | Tasting | Wall | Failed runs |',
        '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
        '| apart-7 | 1 / 2 | 1 | 1 | 1 | 200 | 40 | 2,000 | 600 | 2,840 | 4 | 8 s | 4 s | 9 s | 0 |',
        '| together-7 | no runs |  |  |  |  |  |  |  |  |  |  |  |  | 1 |',
        '| apart-nip | 1 / 2 | 1 | 1 | 1 | 200 | 40 | 2,000 | 600 | 2,840 | 4 | 8 s | 4 s | - | 0 |',
        '| together-nip | no runs |  |  |  |  |  |  |  |  |  |  |  |  | 0 |',
        '',
        '| Defect | Lens | apart-7 | together-7 | apart-nip | together-nip |',
        '|---|---|---|---|---|---|',
        '| logic | diff/correctness | 1/1 | - | 1/1 | - |',
        '| unasked | diff/acceptance | 0/1 | - | 0/1 | - |',
        '',
        "- Nip's three lenses as measured, which nip has a fourth beside since ADR 0343: not measured (apart-nip against together-nip)",
        '- Seven lenses: not measured (apart-7 against together-7)',
        '',
        'Other findings of apart-7, scored run 1:',
        '',
        '- acceptance: major in no file: elsewhere',
        '',
        'Failed: together-7 run 1: the batch ended stuck: blocked',
        '',
      ].join('\n'),
    );
  });

  it("writes the recipes it wrote before plan mode, with the route every Taster's findings take (ADR 0354)", () => {
    assert.equal(
      recipeText('together-nip'),
      `// node scripts/tasting-compare.ts's setup together-nip (ADR 0224).\n${JSON.stringify(
        {
          name: 'together-nip',
          type: 'brew',
          description: 'The seeded change of #567, tasted together',
          guidance: {
            chooseWhen: 'The seeded change of #567, to compare tastings',
            notWhen: 'Any real order',
            bestUsed: 'Through node scripts/tasting-compare.ts',
          },
          testFirst: false,
          steps: [
            brewerStep('gauge', 'gauger', {
              model: 'standard',
              effort: 'larger',
              when: 'recipe.testFirst',
            }),
            brewerStep('implement', 'cellarman', { model: 'standard', effort: 'larger' }),
            brewerStep('taste', 'taster', {
              model: 'standard',
              effort: 'moderate',
              lenses: ['diff/correctness', 'diff/acceptance', 'diff/security'],
              onFindings: { goto: 'implement', maxRounds: 1 },
            }),
            { action: 'openPullRequest' },
          ],
        },
        null,
        2,
      )}\n`,
    );
  });
});
