// The Brewery's recipe files as the engine's Recipes: a recipe of brewer steps in a
// line loads, with its brewers' deadlines, stall limits and attempts; anything else fails the
// whole load with one line per problem, the line doctor and a refused command give.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import type { Attempt, Batch } from '../../src/engine/fold.ts';
import {
  type BreweryFile,
  type BreweryFiles,
  INVALID_RECIPES,
  invalidRecipes,
  type LoadedRecipes,
  loadRecipes,
} from '../../src/engine/recipe-files.ts';
import type { Recipe } from '../../src/engine/recipes.ts';
import type { CheckRef } from '../../src/schemas/recipe.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';

const recipe = (name: string, steps: readonly unknown[], fields = {}): BreweryFile => ({
  path: `recipes/${name}.jsonc`,
  text: recipeText(name, steps, fields),
});
// A recipe whose brewers commit opens its pull request last.
const opened = (name: string, steps: readonly unknown[], fields = {}): BreweryFile =>
  recipe(name, [...steps, { action: 'openPullRequest' }], fields);
const brewer = (name: string, fields = {}): BreweryFile => ({
  path: `brewers/${name}.md`,
  text: brewerText(name, fields),
});

// The pale recipe: a maltster with its own deadline and stall, then a brewmaster with a deadline
// of its step's own and three attempts.
const pale = recipe('pale', [
  brewerStep(undefined, 'maltster'),
  brewerStep('plan', 'brewmaster', { deadline: '90s' }),
]);
const maltster = brewer('maltster', { deadline: '2h', stall: { minutes: 5 } });
const brewmaster = brewer('brewmaster', { maxAttempts: 3 });
const brewery = (files: Partial<BreweryFiles> = {}): BreweryFiles => ({
  recipes: [pale],
  brewers: [maltster, brewmaster],
  ...files,
});

const loaded = (result: LoadedRecipes) => {
  assert.equal(result.valid, true, result.valid ? '' : result.problems.join('\n'));
  return (result as Extract<LoadedRecipes, { valid: true }>).recipes;
};
const paleRecipe = (): Recipe => {
  const found = loaded(loadRecipes(brewery())).find('pale');
  assert.ok(found !== undefined);
  return found;
};

const problemsOf = (files: BreweryFiles): readonly string[] => {
  const result = loadRecipes(files);
  assert.equal(result.valid, false, 'the files should not load');
  return (result as Extract<LoadedRecipes, { valid: false }>).problems;
};

const D = '2026-10-16T10:00:00.000Z';
/** A brewing batch with `count` attempts at each step. */
const batch = (attempts: Record<string, number>): Batch => ({
  id: '12-1',
  issue: 12,
  lane: { kind: 'brewing' },
  rewinds: [],
  steps: new Map(
    Object.entries(attempts).map(([id, count]) => [
      id,
      {
        id,
        inputs: [],
        attempts: new Map(
          Array.from({ length: count }, (_, i): [number, Attempt] => [
            i + 1,
            { phase: 'scheduled', attempt: i + 1, deadlineAt: D },
          ]),
        ),
      },
    ]),
  ),
});

describe('loadRecipes: a recipe of brewer steps in a line', () => {
  it('starts with its first step, a brewer step named after its brewer', () => {
    const pale = paleRecipe();
    assert.equal(pale.firstStep, 'maltster');
    assert.deepEqual(
      ['maltster', 'plan', 'brewmaster', 'pale'].map((id) => pale.has(id)),
      [true, true, false, false],
    );
  });

  it('lists its steps in the order the recipe gives them, for the status comment (ADR 0072)', () => {
    assert.deepEqual(paleRecipe().steps, ['maltster', 'plan']);
  });

  it('goes from step to step, and is done with no pull request after the last', () => {
    const pale = paleRecipe();
    assert.deepEqual(pale.after(batch({ maltster: 1 }), 'maltster'), {
      kind: 'step',
      stepId: 'plan',
    });
    assert.deepEqual(pale.after(batch({ maltster: 1, plan: 1 }), 'plan'), {
      kind: 'done',
      pullRequests: [],
    });
  });

  it("gives each step its own deadline, else its brewer's", () => {
    const pale = paleRecipe();
    assert.equal(pale.deadlineMs('maltster'), 2 * 3_600_000);
    assert.equal(pale.deadlineMs('plan'), 90_000);
  });

  it('reads deadlines in seconds, minutes, hours and days', () => {
    const steps = ['1s', '7m', '3h', '2d'].map((deadline, i) =>
      brewerStep(`s${i}`, 'maltster', { deadline }),
    );
    const found = loaded(loadRecipes(brewery({ recipes: [recipe('pale', steps)] }))).find('pale');
    assert.deepEqual(
      steps.map(({ id }) => found?.deadlineMs(id)),
      [1_000, 7 * 60_000, 3 * 3_600_000, 2 * 86_400_000],
    );
  });

  it("gives each step its brewer's stall limit, or none", () => {
    const pale = paleRecipe();
    assert.deepEqual(pale.stall('maltster'), { minutes: 5 });
    assert.equal(pale.stall('plan'), undefined);
  });

  it("retries a step while it has had fewer attempts than its brewer's maxAttempts", () => {
    const pale = paleRecipe();
    assert.deepEqual(
      [1, 2].map((count) => pale.mayRetry(batch({ maltster: count }), 'maltster')),
      [true, false],
    );
    assert.deepEqual(
      [2, 3].map((count) => pale.mayRetry(batch({ plan: count }), 'plan')),
      [true, false],
    );
  });

  it('has no route back', () => {
    const pale = paleRecipe();
    for (const why of ['failed', 'findings'] as const) {
      assert.equal(pale.loopBack(batch({ plan: 1 }), 'plan', why), undefined);
    }
  });

  it('finds recipes by name only, and loads a Brewery without recipe files', () => {
    const recipes = loaded(
      loadRecipes(
        brewery({ recipes: [pale, recipe('amber', [brewerStep(undefined, 'brewmaster')])] }),
      ),
    );
    assert.equal(recipes.find('amber')?.firstStep, 'brewmaster');
    assert.equal(recipes.find('stout'), undefined);
    assert.equal(loaded(loadRecipes({ recipes: [], brewers: [] })).find('pale'), undefined);
  });

  it('gives a recipe its own concurrency, or none (ADR 0217)', () => {
    const files = brewery({
      recipes: [pale, recipe('amber', [brewerStep(undefined, 'brewmaster')], { concurrency: 2 })],
    });
    const recipes = loaded(loadRecipes(files));
    assert.equal(recipes.find('amber')?.concurrency, 2);
    assert.equal(recipes.find('pale')?.concurrency, undefined);
  });

  it('ignores the recipe settings the engine has no use for yet', () => {
    const fields = { testFirst: false };
    const files = brewery({
      recipes: [recipe('pale', [brewerStep(undefined, 'maltster')], fields)],
    });
    assert.equal(loaded(loadRecipes(files)).find('pale')?.firstStep, 'maltster');
  });
});

describe('loadRecipes: fails closed', () => {
  it('loads no recipe at all when one file is not valid', () => {
    const broken = { path: 'recipes/amber.jsonc', text: '{ "name": ' };
    const problems = problemsOf(brewery({ recipes: [pale, broken] }));
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /^recipes\/amber\.jsonc: \S/);
  });

  it('says in one line why a recipe does not pass its schema', () => {
    const fields = { testFirst: 'yes' };
    const files = brewery({
      recipes: [recipe('pale', [brewerStep(undefined, 'maltster')], fields)],
    });
    const [problem, ...rest] = problemsOf(files);
    assert.deepEqual(rest, []);
    assert.match(problem ?? '', /^recipes\/pale\.jsonc: .*testFirst/);
    assert.doesNotMatch(problem ?? '', /\n/);
  });

  it('refuses a recipe that still has a budget, saying the field is gone (ADR 0194)', () => {
    const fields = { budget: { minutes: 30 } };
    const files = brewery({
      recipes: [recipe('pale', [brewerStep(undefined, 'maltster')], fields)],
    });
    const [problem, ...rest] = problemsOf(files);
    assert.deepEqual(rest, []);
    assert.match(problem ?? '', /^recipes\/pale\.jsonc: .*a recipe has no "budget" any more/);
    assert.doesNotMatch(problem ?? '', /\n/);
  });

  it('says in one line why a brewer does not pass its schema', () => {
    const files = brewery({ brewers: [maltster, brewer('brewmaster', { maxAttempts: 0 })] });
    const [problem, ...rest] = problemsOf(files);
    assert.deepEqual(rest, []);
    assert.match(problem ?? '', /^brewers\/brewmaster\.md: .*maxAttempts/);
    assert.doesNotMatch(problem ?? '', /\n/);
  });

  it('refuses a file that could not be read, with the reason', () => {
    const files = brewery({
      brewers: [maltster, { path: 'brewers/brewmaster.md', unreadable: 'EACCES: denied' }],
    });
    assert.deepEqual(problemsOf(files), ['brewers/brewmaster.md: EACCES: denied']);
  });

  it('refuses a recipe or brewer file not named after what it holds', () => {
    const files = brewery({
      recipes: [{ ...pale, path: 'recipes/amber.jsonc' }],
      brewers: [{ ...maltster, path: 'brewers/malt.md' }, brewmaster],
    });
    assert.deepEqual(problemsOf(files), [
      'brewers/malt.md: it holds the brewer "maltster", which belongs in brewers/maltster.md',
      'recipes/amber.jsonc: it holds the recipe "pale", which belongs in recipes/pale.jsonc',
    ]);
  });

  it('refuses a recipe that names a brewer the Brewery does not have', () => {
    assert.deepEqual(problemsOf(brewery({ brewers: [brewmaster] })), [
      'recipes/pale.jsonc: it names no brewer "maltster" that the Brewery\'s brewers/ or Foedrum\'s defaults have',
    ]);
  });

  it('refuses a step the engine does not brew yet, naming its kind', () => {
    const steps = [
      brewerStep(undefined, 'maltster'),
      {
        id: 'review',
        loop: {
          maxRounds: 1,
          until: 'taste.verdict',
          steps: [brewerStep('taste', 'brewmaster')],
        },
      },
      { action: 'comment' },
      { id: 'split', fanOut: {} },
    ];
    const kinds = ['loop', 'action', 'fanOut'];
    const ids = ['review', 'comment', 'split'];
    assert.deepEqual(
      problemsOf(brewery({ recipes: [recipe('pale', steps)] })),
      ids.map(
        (id, i) =>
          `recipes/pale.jsonc: step "${id}" is a ${kinds[i]} step, which the engine does not brew yet`,
      ),
    );
  });

  it("loads a human gate and rack's actions, each delete with its olderThan (ADR 0383)", () => {
    const steps = [
      { id: 'approval', gate: 'human', deadline: '1h' },
      { action: 'archive' },
      { action: 'deleteArchives', olderThan: '180d' },
      { action: 'deleteTemporary', olderThan: '2d' },
    ];
    const rack = loaded(loadRecipes(brewery({ recipes: [recipe('rack', steps)] }))).find('rack');
    assert.deepEqual(
      rack?.steps.map((id) => [id, rack.action(id), rack.olderThan(id)]),
      [
        ['approval', 'gate', undefined],
        ['archive', 'archive', undefined],
        ['delete-archives', 'deleteArchives', 180 * 86_400_000],
        ['delete-temporary', 'deleteTemporary', 2 * 86_400_000],
      ],
    );
    assert.equal(rack?.deadlineMs('approval'), 3_600_000);
  });

  it('refuses a delete with no olderThan, and an olderThan on any other action (ADR 0383)', () => {
    const steps = [
      { action: 'deleteTemporary' },
      { action: 'archive', olderThan: '2d' },
      { action: 'openPullRequest', olderThan: '2d' },
    ];
    assert.deepEqual(problemsOf(brewery({ recipes: [recipe('rack', steps)] })), [
      'recipes/rack.jsonc: step "delete-temporary" is a deleteTemporary action with no "olderThan": say how old what it deletes is',
      'recipes/rack.jsonc: step "archive" has "olderThan", which only deleteArchives and deleteTemporary read',
      'recipes/rack.jsonc: step "open-pull-request" has "olderThan", which only deleteArchives and deleteTemporary read',
    ]);
  });

  it('loads a writeLearnings step as an action the engine runs, with no olderThan (ADR 1190e)', () => {
    const steps = [brewerStep(undefined, 'maltster'), { action: 'writeLearnings' }];
    const found = loaded(loadRecipes(brewery({ recipes: [recipe('learn', steps)] }))).find('learn');
    assert.deepEqual(
      found?.steps.map((id) => [id, found.action(id), found.olderThan(id)]),
      [
        ['maltster', undefined, undefined],
        ['write-learnings', 'writeLearnings', undefined],
      ],
    );
  });

  it('refuses an olderThan on a writeLearnings step (ADR 1190e)', () => {
    const steps = [
      brewerStep(undefined, 'maltster'),
      { action: 'writeLearnings', olderThan: '2d' },
    ];
    assert.deepEqual(problemsOf(brewery({ recipes: [recipe('learn', steps)] })), [
      'recipes/learn.jsonc: step "write-learnings" has "olderThan", which only deleteArchives and deleteTemporary read',
    ]);
  });

  it('loads a writeFindings step as an action the engine runs, with no olderThan (#1981)', () => {
    const steps = [brewerStep(undefined, 'maltster'), { action: 'writeFindings' }];
    const found = loaded(loadRecipes(brewery({ recipes: [recipe('learn', steps)] }))).find('learn');
    assert.deepEqual(
      found?.steps.map((id) => [id, found.action(id), found.olderThan(id)]),
      [
        ['maltster', undefined, undefined],
        ['write-findings', 'writeFindings', undefined],
      ],
    );
  });

  it('refuses an olderThan on a writeFindings step (#1981)', () => {
    const steps = [brewerStep(undefined, 'maltster'), { action: 'writeFindings', olderThan: '2d' }];
    assert.deepEqual(problemsOf(brewery({ recipes: [recipe('learn', steps)] })), [
      'recipes/learn.jsonc: step "write-findings" has "olderThan", which only deleteArchives and deleteTemporary read',
    ]);
  });

  it('reports every problem of every file, brewers first, and a broken brewer file once', () => {
    const files = brewery({
      recipes: [
        { path: 'recipes/amber.jsonc', unreadable: 'EISDIR' },
        recipe('pale', [brewerStep(undefined, 'maltster'), brewerStep(undefined, 'gauger')]),
      ],
      brewers: [{ path: 'brewers/maltster.md', unreadable: 'EACCES' }, brewmaster],
    });
    // The maltster's file is there, so the recipe does not also name a brewer it lacks.
    assert.deepEqual(problemsOf(files), [
      'brewers/maltster.md: EACCES',
      'recipes/amber.jsonc: EISDIR',
      'recipes/pale.jsonc: it names no brewer "gauger" that the Brewery\'s brewers/ or Foedrum\'s defaults have',
    ]);
  });
});

describe('invalidRecipes', () => {
  it("is doctor's line: what is wrong, then each problem", () => {
    assert.equal(
      invalidRecipes(['brewers/maltster.md: EACCES', 'recipes/amber.jsonc: EISDIR']),
      `${INVALID_RECIPES}: brewers/maltster.md: EACCES; recipes/amber.jsonc: EISDIR`,
    );
  });
});

describe('loadRecipes: fails closed on what a brewer step cannot do yet (#151)', () => {
  it("refuses a lens on a brewer that is no Taster, and a blocking flag on one, which is Brett's", () => {
    const steps = [
      brewerStep('taste', 'brewmaster', { lens: 'plan/security' }),
      brewerStep('mutants', 'maltster', { blocking: true }),
    ];
    assert.deepEqual(
      problemsOf(
        brewery({
          recipes: [recipe('pale', steps)],
          lenses: [{ path: 'lenses/plan/security.md', text: '# Lens\n' }],
        }),
      ),
      [
        'recipes/pale.jsonc: step "taste" has a "lens", but its brewer "brewmaster" is no Taster: a lens step\'s brewer answers with the out doc schema "tasting"',
        'recipes/pale.jsonc: step "mutants" has "blocking", which the engine does not follow yet',
      ],
    );
  });

  it('refuses a number of doneWhen checks on a step whose brewer writes no plan (#2031)', () => {
    const steps = [brewerStep('notes', 'maltster', { doneWhenChecks: 4 })];
    assert.deepEqual(problemsOf(brewery({ recipes: [recipe('pale', steps)] })), [
      'recipes/pale.jsonc: step "notes" has "doneWhenChecks", but its brewer "maltster" writes no plan: only a step whose brewer answers with the out doc schema "plan" or "stocktake-plan" lists checks',
    ]);
  });

  it('refuses a number of doneWhen checks past the ceiling of 50, and takes 50', () => {
    const planner = brewer('planner', { output: { doc: 'plan.md', schema: 'plan' } });
    const at = (doneWhenChecks: number) =>
      loadRecipes({
        recipes: [recipe('mash', [brewerStep('plan', 'planner', { doneWhenChecks })])],
        brewers: [planner],
      });
    const fifty = at(50);
    assert.ok(fifty.valid, fifty.valid ? '' : fifty.problems.join('\n'));
    const problems = problemsOf({
      recipes: [recipe('mash', [brewerStep('plan', 'planner', { doneWhenChecks: 51 })])],
      brewers: [planner],
    });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0] ?? '', /doneWhenChecks/);
    assert.match(problems[0] ?? '', /\b50\b/);
  });

  it("gives a plan step's brewer the number of doneWhen checks its step sets, and none when it sets none (#2031)", () => {
    const planner = brewer('planner', { output: { doc: 'plan.md', schema: 'plan' } });
    const steps = [
      brewerStep('plan', 'planner', { doneWhenChecks: 4 }),
      brewerStep('replan', 'planner'),
    ];
    const result = loadRecipes({ recipes: [recipe('mash', steps)], brewers: [planner] });
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    assert.equal(result.brewers.find('mash', 'plan')?.doneWhenChecks, 4);
    assert.equal(result.brewers.find('mash', 'replan')?.doneWhenChecks, undefined);
  });

  it("reads a plan attempt's out doc with the number of doneWhen checks its step sets (#2031)", () => {
    const planner = brewer('planner', { output: { doc: 'plan.md', schema: 'plan' } });
    const steps = [brewerStep('plan', 'planner', { doneWhenChecks: 2 })];
    const result = loadRecipes({ recipes: [recipe('mash', steps)], brewers: [planner] });
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const found = result.brewers.find('mash', 'plan') ?? assert.fail('no plan step');
    const { schema } = attemptLimits({
      brewer: found.brewer,
      choices: ['tdd'],
      doneWhenChecks: found.doneWhenChecks,
    }).outDoc;
    const plan = (doneWhen: string[]) => ({
      status: 'done',
      summary: 'One sub-order',
      assumptions: [],
      subOrders: [
        {
          id: 'api',
          title: 'Build api',
          repo: 'acme/api',
          size: { lines: 10, mechanism: 'one handler' },
          doneWhen,
          touches: [{ path: 'src/api.ts' }],
          recipe: 'tdd',
          why: 'a test pins it',
          ready: true,
        },
      ],
    });
    assert.equal(schema.safeParse(plan(['one', 'two'])).success, true);
    assert.equal(schema.safeParse(plan(['one', 'two', 'three'])).success, false);
  });

  it('refuses a deadline longer than 365 days, which a step could not be scheduled with', () => {
    const files = brewery({
      recipes: [
        recipe('pale', [
          brewerStep(undefined, 'maltster'),
          brewerStep('plan', 'brewmaster', { deadline: '999999999999h' }),
        ]),
      ],
      brewers: [brewer('maltster', { deadline: '366d' }), brewmaster],
    });
    assert.deepEqual(problemsOf(files), [
      'recipes/pale.jsonc: step "maltster" has a deadline of 366d, longer than 365 days',
      'recipes/pale.jsonc: step "plan" has a deadline of 999999999999h, longer than 365 days',
    ]);
    const year = recipe('pale', [brewerStep(undefined, 'maltster', { deadline: '365d' })]);
    assert.equal(
      loaded(loadRecipes(brewery({ recipes: [year] })))
        .find('pale')
        ?.deadlineMs('maltster'),
      365 * 86_400_000,
    );
  });
});

describe("loadRecipes: a when that reads the recipe's settings (ADR 0064)", () => {
  const withWhen = (when: string, fields = {}) =>
    loaded(
      loadRecipes(
        brewery({
          recipes: [
            recipe(
              'pale',
              [brewerStep('gauge', 'maltster', { when }), brewerStep('plan', 'brewmaster')],
              fields,
            ),
          ],
        }),
      ),
    ).find('pale');

  it('skips a step whose when is false, naming it, and runs the others', () => {
    const pale = withWhen('recipe.testFirst', { testFirst: false });
    assert.equal(pale?.skip(batch({}), 'gauge'), 'recipe.testFirst');
    assert.equal(pale?.skip(batch({}), 'plan'), undefined);
  });

  it('reads testFirst as resolved: off for a recipe whose brewers commit nothing', () => {
    assert.equal(withWhen('recipe.testFirst')?.skip(batch({}), 'gauge'), 'recipe.testFirst');
  });

  it('compares the setting with a value in single quotes, as text', () => {
    const skips = (when: string) =>
      withWhen(when, { testFirst: false })?.skip(batch({ gauge: 1 }), 'gauge');
    assert.equal(skips("recipe.testFirst == 'false'"), undefined);
    assert.equal(skips("recipe.testFirst != 'true'"), undefined);
    assert.equal(skips("recipe.testFirst == 'true'"), "recipe.testFirst == 'true'");
    assert.equal(skips("recipe.testFirst != 'false'"), "recipe.testFirst != 'false'");
    assert.equal(skips("recipe.testFirst=='false'"), undefined);
  });

  it("refuses a when that reads another step's result, or a setting the recipe has not", () => {
    const steps = [
      brewerStep('plan', 'brewmaster'),
      brewerStep('taste', 'maltster', { when: "plan.verdict != 'approve'" }),
      brewerStep('again', 'maltster', { when: 'recipe.budget' }),
    ];
    assert.deepEqual(problemsOf(brewery({ recipes: [recipe('pale', steps)] })), [
      'recipes/pale.jsonc: step "taste" has a "when" that reads step "plan", which the engine does not follow yet',
      'recipes/pale.jsonc: step "again" has a "when" that reads recipe.budget, which is not a recipe setting',
    ]);
  });
});

describe('loadRecipes: an onBlocked route and its rounds (ADR 0064)', () => {
  type Route = { from: string; why: 'failed' | 'findings' };
  /** A brewing batch whose gauge step has an attempt for each of `routes`, by the route given. */
  const routedBatch = (routes: readonly (Route | undefined)[]): Batch => ({
    ...batch({}),
    steps: new Map([
      [
        'gauge',
        {
          id: 'gauge',
          inputs: [],
          attempts: new Map(
            routes.map((route, i): [number, Attempt] => [
              i + 1,
              {
                phase: 'finished',
                finishedAt: '2026-10-15T12:00:00.000Z',
                startedAt: '2026-10-15T12:00:00.000Z',
                attempt: i + 1,
                deadlineAt: D,
                outcome: { kind: 'succeeded', output: null },
                ...(route === undefined ? {} : { route }),
              },
            ]),
          ),
        },
      ],
    ]),
  });
  const withRoute = (maxRounds: number) => {
    const steps = [
      brewerStep('gauge', 'maltster'),
      brewerStep('implement', 'brewmaster', {
        onBlocked: { findings: { goto: 'gauge', maxRounds } },
      }),
    ];
    const found = loaded(loadRecipes(brewery({ recipes: [recipe('pale', steps)] }))).find('pale');
    assert.ok(found !== undefined);
    return found;
  };
  const findings: Route = { from: 'implement', why: 'findings' };

  it('goes back along a findings route while it has rounds left', () => {
    assert.equal(withRoute(1).loopBack(routedBatch([undefined]), 'implement', 'findings'), 'gauge');
    assert.equal(
      withRoute(2).loopBack(routedBatch([undefined, findings]), 'implement', 'findings'),
      'gauge',
    );
  });

  it('counts a round for each attempt the route scheduled, then has none', () => {
    assert.equal(
      withRoute(1).loopBack(routedBatch([undefined, findings]), 'implement', 'findings'),
      undefined,
    );
    assert.equal(
      withRoute(2).loopBack(routedBatch([undefined, findings, findings]), 'implement', 'findings'),
      undefined,
    );
  });

  it('counts only the rounds of its own route', () => {
    const others: Route[] = [
      { from: 'review', why: 'findings' },
      { from: 'implement', why: 'failed' },
    ];
    assert.equal(
      withRoute(1).loopBack(routedBatch([undefined, ...others]), 'implement', 'findings'),
      'gauge',
    );
  });

  it('has no route for a failure, or for a step without onBlocked', () => {
    const pale = withRoute(1);
    assert.equal(pale.loopBack(routedBatch([undefined]), 'implement', 'failed'), undefined);
    assert.equal(pale.loopBack(routedBatch([undefined]), 'gauge', 'findings'), undefined);
  });

  it('says how many rounds its own route used, and nothing for a step without one (ADR 0192)', () => {
    const pale = withRoute(1);
    const others: Route[] = [
      { from: 'review', why: 'findings' },
      { from: 'implement', why: 'failed' },
    ];
    assert.equal(pale.rounds(routedBatch([undefined, ...others]), 'implement', 'findings'), 0);
    assert.equal(pale.rounds(routedBatch([undefined, findings]), 'implement', 'findings'), 1);
    assert.equal(pale.rounds(routedBatch([undefined, findings]), 'implement', 'failed'), undefined);
    assert.equal(pale.rounds(routedBatch([undefined]), 'gauge', 'findings'), undefined);
    assert.equal(
      withRoute(2).rounds(routedBatch([undefined, findings, findings]), 'implement', 'findings'),
      2,
    );
  });
});

describe('the rounds of an onBlocked route on the recipes page (#2194)', () => {
  it('says in the onBlocked row that every route may leave maxRounds out, not a Brett step alone', () => {
    const page = join(import.meta.dirname, '..', '..', 'docs', 'design', 'recipes', 'recipes.md');
    const row =
      readFileSync(page, 'utf8')
        .split('\n')
        .find((line) => line.startsWith('| `onBlocked` |')) ?? '';
    const forEvery = row
      .split(/(?<=\.)\s+/)
      .filter((sentence) => /\b(?:every|each|any)\b/i.test(sentence) && !/Brett/.test(sentence));
    assert.ok(
      forEvery.some(
        (sentence) =>
          /maxRounds/.test(sentence) &&
          /default|optional|left out|leaves? [^.]*out/i.test(sentence),
      ),
      row,
    );
  });
});

describe('loadRecipes: a test-first recipe needs a red proof (ADR 0028, ADR 0064)', () => {
  const writer = (name: string) =>
    brewer(name, { access: 'write', tree: 'task', git: { commit: true }, produces: 'commits' });
  const writers = [writer('gauger'), writer('cellarman')];
  const withWriters = (...recipes: BreweryFile[]) =>
    brewery({ recipes, brewers: [maltster, brewmaster, ...writers] });
  const red = checkStep('red', 'test', { expect: 'fail', of: 'gauge' });
  const noProof = (name: string) =>
    `recipes/${name}.jsonc: it is a test-first recipe without a red proof: add a check step with "expect": "fail" whose "of" names the step that commits the failing tests, or set testFirst: false`;
  const proofOfNothing =
    'recipes/pale.jsonc: step "red" proves the tests of step "plan", whose brewer commits nothing';

  it('refuses a test-first recipe without a red proof, naming the fix', () => {
    const files = withWriters(
      opened('pale', [brewerStep(undefined, 'maltster')], { testFirst: true }),
      opened('amber', [brewerStep(undefined, 'cellarman')]),
      opened('stout', [brewerStep(undefined, 'cellarman')], { testFirst: false }),
    );
    assert.deepEqual(problemsOf(files), [noProof('pale'), noProof('amber')]);
    const stout = files.recipes.filter(({ path }) => path === 'recipes/stout.jsonc');
    assert.equal(
      loaded(loadRecipes({ ...files, recipes: stout })).find('stout')?.firstStep,
      'cellarman',
    );
  });

  it('refuses a red proof of another step than the first that commits', () => {
    const steps = [
      brewerStep('plan', 'maltster'),
      checkStep('red', 'test', { expect: 'fail', of: 'plan' }),
      brewerStep('gauge', 'gauger'),
    ];
    assert.deepEqual(problemsOf(withWriters(opened('pale', steps))), [
      proofOfNothing,
      noProof('pale'),
    ]);
  });

  it('refuses a step that commits before the red proof, other than the one it proves', () => {
    const steps = [
      brewerStep('gauge', 'gauger'),
      brewerStep('implement', 'cellarman'),
      red,
      brewerStep('tidy', 'cellarman'),
    ];
    assert.deepEqual(problemsOf(withWriters(opened('pale', steps))), [
      'recipes/pale.jsonc: step "implement" commits before the red proof "red" of step "gauge"',
    ]);
  });

  it("names a loop's step that commits before the red proof", () => {
    const steps = [
      brewerStep('gauge', 'gauger'),
      {
        id: 'review',
        loop: { maxRounds: 1, until: 'fix.status', steps: [brewerStep('fix', 'cellarman')] },
      },
      red,
    ];
    const before = (id: string) =>
      `recipes/pale.jsonc: step "${id}" commits before the red proof "red" of step "gauge"`;
    assert.deepEqual(problemsOf(withWriters(opened('pale', steps))), [
      'recipes/pale.jsonc: step "review" is a loop step, which the engine does not brew yet',
      before('fix'),
    ]);
  });

  it('reports a nested brewer the Brewery does not have, instead of resolving the recipe', () => {
    const steps = [
      {
        id: 'review',
        loop: { maxRounds: 1, until: 'fix.status', steps: [brewerStep('fix', 'nobody')] },
      },
    ];
    assert.deepEqual(problemsOf(withWriters(opened('pale', steps))), [
      'recipes/pale.jsonc: step "review" is a loop step, which the engine does not brew yet',
    ]);
  });

  // The steps of a test-first recipe: plan, the Gauger, its red proof, Cellarman, the green check.
  const testFirst = [
    brewerStep('plan', 'maltster'),
    brewerStep('gauge', 'gauger', { when: 'recipe.testFirst' }),
    { ...red, when: 'recipe.testFirst', onFail: { goto: 'gauge', maxRounds: 1 } },
    brewerStep('implement', 'cellarman'),
    checkStep('green', 'test', { onFail: { goto: 'implement', maxRounds: 1 } }),
  ];

  it('loads a test-first recipe with a red proof, which runs the test check (ADR 0078)', () => {
    const result = loadRecipes(withWriters(opened('pale', testFirst)));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const pale = result.recipes.find('pale');
    assert.equal(pale?.firstStep, 'plan');
    assert.deepEqual(pale?.after(batch({ gauge: 1 }), 'gauge'), { kind: 'step', stepId: 'red' });
    assert.deepEqual(result.checks.find('pale', 'red'), ['test']);
    // The red proof names the step whose tests it proves; another check step proves none.
    assert.equal(result.checks.proves('pale', 'red'), 'gauge');
    assert.equal(result.checks.proves('pale', 'green'), undefined);
    assert.equal(result.checks.proves('pale', 'gauge'), undefined);
    assert.deepEqual(result.checks.redProof('pale'), { id: 'red', of: 'gauge' });
    assert.equal(result.checks.redProof('elsewhere'), undefined);
  });

  it('tells a check step from a brewer step and an action (ADR 0470)', () => {
    const result = loadRecipes(withWriters(opened('pale', testFirst)));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const pale = result.recipes.find('pale');
    assert.deepEqual(
      ['plan', 'gauge', 'red', 'implement', 'green', 'open-pull-request'].map((id) =>
        pale?.check(id),
      ),
      [false, false, true, false, true, false],
    );
  });

  it('runs a step whose when is a bare recipe.testFirst in a test-first recipe (review of #184)', () => {
    const result = loadRecipes(withWriters(opened('pale', testFirst)));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const pale = result.recipes.find('pale');
    assert.equal(pale?.skip(batch({}), 'gauge'), undefined);
    assert.equal(pale?.skip(batch({}), 'red'), undefined);
  });

  it('routes a failed red proof back to the step it proves, once (ADR 0064, ADR 0069)', () => {
    const result = loadRecipes(withWriters(opened('pale', testFirst)));
    assert.ok(result.valid);
    const pale = result.recipes.find('pale');
    assert.equal(pale?.loopBack(batch({ gauge: 1 }), 'red', 'failed'), 'gauge');
  });

  it('merges before the last check that expects to pass, never before a red proof after it (ADR 0164)', () => {
    const steps = [
      brewerStep('gauge', 'gauger'),
      checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
      brewerStep('implement', 'cellarman'),
      checkStep('green', 'test'),
      checkStep('again', 'test', { expect: 'fail', of: 'implement' }),
    ];
    const result = loadRecipes(withWriters(opened('pale', steps)));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const pale = result.recipes.find('pale');
    assert.deepEqual(
      ['gauge', 'red', 'implement', 'green', 'again'].map((id) => pale?.mergesBase(id)),
      [false, false, false, true, false],
    );
  });

  it("keeps a recipe's first red proof when it has two", () => {
    const steps = [
      brewerStep('gauge', 'gauger'),
      checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
      brewerStep('implement', 'cellarman'),
      checkStep('again', 'test', { expect: 'fail', of: 'implement' }),
    ];
    const result = loadRecipes(withWriters(opened('pale', steps)));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    assert.deepEqual(result.checks.redProof('pale'), { id: 'red', of: 'gauge' });
    assert.equal(result.checks.proves('pale', 'again'), 'implement');
  });

  it('starts again at its own success only the step its first red proof proves (ADR 0358)', () => {
    const steps = [
      brewerStep('gauge', 'gauger'),
      checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
      brewerStep('implement', 'cellarman'),
      checkStep('again', 'test', { expect: 'fail', of: 'implement' }),
    ];
    const result = loadRecipes(withWriters(opened('pale', steps)));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const pale = result.recipes.find('pale');
    assert.deepEqual(
      ['gauge', 'red', 'implement', 'again'].map((id) => pale?.proven(id)),
      [true, false, false, false],
    );
  });

  it('has no red proof in a recipe without one', () => {
    const steps = [brewerStep('brew', 'cellarman'), checkStep('green', 'test')];
    const result = loadRecipes(withWriters(opened('stout', steps, { testFirst: false })));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    assert.equal(result.checks.redProof('stout'), undefined);
  });

  it('merges the base before the last check that expects to pass, never before a red proof (ADR 0164)', () => {
    const result = loadRecipes(withWriters(opened('pale', testFirst)));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const pale = result.recipes.find('pale');
    assert.deepEqual(
      ['plan', 'gauge', 'red', 'implement', 'green', 'open-pull-request'].map((id) =>
        pale?.mergesBase(id),
      ),
      [false, false, false, false, true, false],
    );
  });

  it('merges before the last of two checks only, and in a recipe without a pull request never', () => {
    const steps = [
      brewerStep('brew', 'maltster'),
      checkStep('lint', 'lint'),
      checkStep('green', 'test'),
    ];
    const result = loadRecipes(
      brewery({ recipes: [opened('stout', steps), recipe('porter', steps)] }),
    );
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const stout = result.recipes.find('stout');
    assert.deepEqual(
      ['brew', 'lint', 'green'].map((id) => stout?.mergesBase(id)),
      [false, false, true],
    );
    const porter = result.recipes.find('porter');
    assert.deepEqual(
      ['brew', 'lint', 'green'].map((id) => porter?.mergesBase(id)),
      [false, false, false],
    );
  });

  it('merges before the last check the recipe runs, not one its settings skip (review of #438)', () => {
    const steps = [
      brewerStep('brew', 'maltster'),
      checkStep('green', 'test'),
      checkStep('smoke', 'lint', { when: "recipe.testFirst == 'true'" }),
    ];
    const result = loadRecipes(
      brewery({ recipes: [opened('stout', steps, { testFirst: false })] }),
    );
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const stout = result.recipes.find('stout');
    assert.deepEqual(
      ['brew', 'green', 'smoke'].map((id) => stout?.mergesBase(id)),
      [false, true, false],
    );
  });
});

describe('loadRecipes: check steps, the gravity readings (ADR 0069)', () => {
  const e2e = { run: 'make e2e', windows: 'nmake e2e' };
  const ale = recipe('ale', [
    brewerStep('brew', 'maltster'),
    checkStep('green', ['typecheck', 'test']),
    checkStep('e2e', e2e, { deadline: '2h', onFail: { goto: 'brew', maxRounds: 2 } }),
  ]);
  const aleLoaded = () => {
    const result = loadRecipes(brewery({ recipes: [ale] }));
    assert.equal(result.valid, true, result.valid ? '' : result.problems.join('\n'));
    return result as Extract<LoadedRecipes, { valid: true }>;
  };
  const aleRecipe = (): Recipe => {
    const found = aleLoaded().recipes.find('ale');
    assert.ok(found !== undefined);
    return found;
  };

  type Finished = Omit<Extract<Attempt, { phase: 'finished' }>, 'attempt'>;
  /** A brewing batch whose step `stepId` has an attempt for each of `attempts`. */
  const withAttempts = (stepId: string, attempts: readonly Finished[]): Batch => ({
    ...batch({}),
    steps: new Map([
      [
        stepId,
        {
          id: stepId,
          inputs: [],
          attempts: new Map(
            attempts.map((attempt, i): [number, Attempt] => [
              i + 1,
              { ...attempt, attempt: i + 1 },
            ]),
          ),
        },
      ],
    ]),
  });
  const finished = (outcome: Finished['outcome'], route?: Finished['route']): Finished => ({
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    deadlineAt: D,
    outcome,
    ...(route === undefined ? {} : { route }),
  });
  const failedCheck = finished({ kind: 'failed', retryable: false, reason: 'exit code 1' });
  const lost = finished({ kind: 'failed', retryable: true, reason: 'the attempt was lost' });
  const cancelled = finished({ kind: 'cancelled' });

  it('loads a brewer step followed by check steps, in a line', () => {
    const ale = aleRecipe();
    assert.equal(ale.firstStep, 'brew');
    assert.deepEqual(ale.after(batch({}), 'brew'), { kind: 'step', stepId: 'green' });
    assert.deepEqual(ale.after(batch({}), 'green'), { kind: 'step', stepId: 'e2e' });
    assert.deepEqual(ale.after(batch({}), 'e2e'), { kind: 'done', pullRequests: [] });
    assert.equal(ale.has('green'), true);
  });

  it("finds each check step's checks, and no brewer for it", () => {
    const { checks, brewers } = aleLoaded();
    assert.deepEqual(checks.find('ale', 'green'), ['typecheck', 'test']);
    assert.deepEqual(checks.find('ale', 'e2e'), [e2e]);
    assert.equal(checks.find('ale', 'brew'), undefined);
    assert.equal(checks.find('stout', 'green'), undefined);
    assert.equal(brewers.find('ale', 'green'), undefined);
  });

  it('says whether any recipe has a check step', () => {
    assert.equal(aleLoaded().checks.any(), true);
    const result = loadRecipes(brewery());
    assert.ok(result.valid);
    assert.equal(result.checks.any(), false);
  });

  it('gives a check step its own deadline, else 30 minutes, and no stall limit', () => {
    const ale = aleRecipe();
    assert.equal(ale.deadlineMs('green'), 30 * 60_000);
    assert.equal(ale.deadlineMs('e2e'), 2 * 3_600_000);
    assert.equal(ale.stall('green'), undefined);
  });

  it('tries a check step again after an attempt that read nothing, three times since its latest reading', () => {
    const ale = aleRecipe();
    assert.equal(ale.mayRetry(withAttempts('green', [lost]), 'green'), true);
    assert.equal(ale.mayRetry(withAttempts('green', [lost, cancelled]), 'green'), true);
    assert.equal(ale.mayRetry(withAttempts('green', [lost, cancelled, lost]), 'green'), false);
    // A check that failed read the tree: those attempts do not count, rounds of a route among them.
    const rounds = withAttempts('green', [failedCheck, failedCheck, failedCheck, lost, cancelled]);
    assert.equal(ale.mayRetry(rounds, 'green'), true);
    // A reading starts its count again, the empty reads before it left behind.
    const after = withAttempts('green', [lost, lost, failedCheck, lost]);
    assert.equal(ale.mayRetry(after, 'green'), true);
  });

  it('goes back along its onFail route while it has rounds left, then has none (ADR 0064)', () => {
    const ale = aleRecipe();
    const route = { from: 'e2e', why: 'failed' } as const;
    const brewed = finished({ kind: 'succeeded', output: null });
    assert.equal(ale.loopBack(withAttempts('brew', [brewed]), 'e2e', 'failed'), 'brew');
    const once = withAttempts('brew', [brewed, finished(brewed.outcome, route)]);
    assert.equal(ale.loopBack(once, 'e2e', 'failed'), 'brew');
    const twice = withAttempts('brew', [
      brewed,
      finished(brewed.outcome, route),
      finished(brewed.outcome, route),
    ]);
    assert.equal(ale.loopBack(twice, 'e2e', 'failed'), undefined);
    // Only a failed check takes the route, and a check without onFail has none.
    assert.equal(ale.loopBack(withAttempts('brew', [brewed]), 'e2e', 'findings'), undefined);
    assert.equal(ale.loopBack(withAttempts('brew', [brewed]), 'green', 'failed'), undefined);
  });

  it("skips a check step whose when is false for the recipe's settings", () => {
    const steps = [
      brewerStep(undefined, 'maltster'),
      checkStep('green', 'test', { when: "recipe.testFirst == 'true'" }),
    ];
    const files = brewery({ recipes: [recipe('pale', steps, { testFirst: false })] });
    const found = loaded(loadRecipes(files)).find('pale');
    assert.equal(found?.skip(batch({}), 'green'), "recipe.testFirst == 'true'");
  });

  it('refuses a check step the engine cannot follow yet, one line each', () => {
    const steps = [
      brewerStep(undefined, 'maltster'),
      checkStep('green', 'test', { when: 'maltster.status' }),
      checkStep('slow', 'build', { deadline: '366d' }),
      checkStep('red', 'test', { expect: 'fail', of: 'maltster' }),
    ];
    assert.deepEqual(
      problemsOf(brewery({ recipes: [recipe('pale', steps, { testFirst: false })] })),
      [
        'recipes/pale.jsonc: step "green" has a "when" that reads step "maltster", which the engine does not follow yet',
        'recipes/pale.jsonc: step "slow" has a deadline of 366d, longer than 365 days',
        'recipes/pale.jsonc: step "red" proves the tests of step "maltster", whose brewer commits nothing',
      ],
    );
  });
});

describe('loadRecipes: the brewer of each step (#148)', () => {
  const brewersOf = (files: BreweryFiles) => {
    const result = loadRecipes(files);
    assert.equal(result.valid, true);
    return (result as Extract<LoadedRecipes, { valid: true }>).brewers;
  };

  it("finds each step's brewer with its instructions, the brewer file's body", () => {
    const brewers = brewersOf(brewery());
    const plan = brewers.find('pale', 'plan');
    assert.equal(plan?.brewer.name, 'brewmaster');
    assert.equal(plan?.brewer.maxAttempts, 3);
    assert.equal(plan?.instructions.trim(), 'Do the work of the brewmaster.');
    assert.equal(brewers.find('pale', 'maltster')?.brewer.name, 'maltster');
  });

  it('loads a brewer that asks for house yeast (ADR 0169)', () => {
    const taster = brewer('taster', { houseYeast: true });
    const files = brewery({
      recipes: [recipe('stout', [brewerStep('taste', 'taster')], { testFirst: false })],
      brewers: [maltster, brewmaster, taster],
    });
    assert.equal(brewersOf(files).find('stout', 'taste')?.brewer.houseYeast, true);
  });

  it('finds nothing for a recipe or a step the Brewery does not have', () => {
    const brewers = brewersOf(brewery());
    assert.equal(brewers.find('stout', 'plan'), undefined);
    assert.equal(brewers.find('pale', 'brewmaster'), undefined);
  });
});

describe('loadRecipes: fails closed on what an attempt plan cannot carry yet (#148)', () => {
  it("refuses a step whose brewer asks for what the engine's attempt plan does not follow yet", () => {
    const cellarman = brewer('cellarman', {
      access: 'write',
      tree: 'task',
      git: { commit: true },
      produces: 'commits',
      retryMode: 'resume',
      houseYeast: true,
      skills: ['tdd'],
      mcp: ['github'],
      context: 'repo',
      toolbox: 'You may use jq.',
      doneWhen: 'The tests pass.',
      guards: ['requiresOutDoc', 'requiresCommits', 'scope'],
    });
    const files = brewery({
      recipes: [opened('stout', [brewerStep('brew', 'cellarman')], { testFirst: false })],
      brewers: [maltster, brewmaster, cellarman],
    });
    const refused = (what: string) =>
      `recipes/stout.jsonc: step "brew" has the brewer "cellarman", with ${what}, which the engine does not follow yet`;
    assert.deepEqual(problemsOf(files), [
      refused('"skills"'),
      refused('"mcp"'),
      refused('"context": "repo"'),
      refused('"toolbox"'),
      refused('"doneWhen"'),
      refused('the guard "scope"'),
    ]);
  });

  it('refuses a brewer with a tree other than the task tree (ADR 0066)', () => {
    const trees = [
      brewer('blender', { access: 'write', tree: 'integration' }),
      brewer('taster', { access: 'read', tree: 'checkout' }),
      brewer('scribbler', { access: 'write', tree: 'scratch' }),
    ];
    const steps = ['blender', 'taster', 'scribbler'].map((name) => brewerStep(name, name));
    const files = brewery({
      recipes: [recipe('stout', steps, { testFirst: false })],
      brewers: [maltster, brewmaster, ...trees],
    });
    assert.deepEqual(
      problemsOf(files),
      [
        ['blender', 'integration'],
        ['taster', 'checkout'],
        ['scribbler', 'scratch'],
      ].map(
        ([name, tree]) =>
          `recipes/stout.jsonc: step "${name}" has the brewer "${name}", with "tree": "${tree}", which the engine does not follow yet`,
      ),
    );
  });

  it('loads a brewer with the testsUnchanged guard, which the engine follows (ADR 0078)', () => {
    const cellarman = brewer('cellarman', {
      access: 'write',
      tree: 'task',
      git: { commit: true },
      produces: 'commits',
      guards: ['requiresOutDoc', 'testsUnchanged'],
    });
    const files = brewery({
      recipes: [opened('stout', [brewerStep('brew', 'cellarman')], { testFirst: false })],
      brewers: [maltster, brewmaster, cellarman],
    });
    assert.equal(loaded(loadRecipes(files)).find('stout')?.firstStep, 'brew');
  });

  it('refuses a brewer that still names noPush, a guard that is gone (ADR 0133)', () => {
    const cellarman = brewer('cellarman', {
      access: 'write',
      tree: 'task',
      git: { commit: true },
      produces: 'commits',
      guards: ['requiresOutDoc', 'noPush'],
    });
    const files = brewery({
      recipes: [opened('stout', [brewerStep('brew', 'cellarman')], { testFirst: false })],
      brewers: [maltster, brewmaster, cellarman],
    });
    assert.deepEqual(problemsOf(files), [
      'brewers/cellarman.md: ✖ Invalid option: expected one of "requiresOutDoc"|"requiresCommits"|"testsNotRemoved"|"testsUnchanged"|"scope"|"diffLimits"|"testMapOnly"|"docsOnly" → at guards[1]',
    ]);
  });

  it('loads a brewer with the docsOnly guard and the docs-part input, which the engine follows', () => {
    const cellarman = brewer('cellarman', {
      access: 'write',
      tree: 'task',
      git: { commit: true },
      produces: 'commits',
      guards: ['requiresOutDoc', 'docsOnly'],
      inputs: [{ name: 'docs', from: 'docs-part' }],
    });
    const files = brewery({
      recipes: [opened('stout', [brewerStep('brew', 'cellarman')], { testFirst: false })],
      brewers: [maltster, brewmaster, cellarman],
    });
    assert.equal(loaded(loadRecipes(files)).find('stout')?.firstStep, 'brew');
  });

  it('loads a brewer that asks only for what the plan follows, the out doc among its guards', () => {
    const files = brewery({
      brewers: [brewer('maltster', { guards: ['requiresOutDoc'], retryMode: 'fresh' }), brewmaster],
    });
    assert.equal(loaded(loadRecipes(files)).find('pale')?.firstStep, 'maltster');
  });

  it('loads a brewer whose retries and answers resume its session (#327, ADR 0118)', () => {
    const files = brewery({ brewers: [brewer('maltster', { retryMode: 'resume' }), brewmaster] });
    const found = loaded(loadRecipes(files)).find('pale');
    assert.equal(found?.firstStep, 'maltster');
  });

  it('loads requiresCommits: a done of every brewer that produces commits needs a commit (ADR 0074)', () => {
    const cellarman = brewer('cellarman', {
      access: 'write',
      git: { commit: true },
      produces: 'commits',
      guards: ['requiresOutDoc', 'requiresCommits'],
    });
    const files = brewery({
      recipes: [opened('stout', [brewerStep('brew', 'cellarman')], { testFirst: false })],
      brewers: [maltster, brewmaster, cellarman],
    });
    assert.equal(loaded(loadRecipes(files)).find('stout')?.firstStep, 'brew');
  });
});

describe('loadRecipes: the openPullRequest action (ADR 0071)', () => {
  const opening = (
    steps: readonly unknown[] = [brewerStep(undefined, 'maltster'), { action: 'openPullRequest' }],
  ) => loadRecipes(brewery({ recipes: [recipe('pale', steps)] }));
  const openingRecipe = (): Recipe => {
    const found = loaded(opening()).find('pale');
    assert.ok(found !== undefined);
    return found;
  };

  it('loads, named after the action in kebab case, as an action the engine runs itself', () => {
    const pale = openingRecipe();
    assert.equal(pale.has('open-pull-request'), true);
    assert.deepEqual(
      ['maltster', 'open-pull-request'].map((id) => pale.action(id)),
      [undefined, 'openPullRequest'],
    );
  });

  it('is done after it, naming the step whose pull request the batch goes on tap with', () => {
    const pale = openingRecipe();
    assert.deepEqual(pale.after(batch({ maltster: 1 }), 'maltster'), {
      kind: 'step',
      stepId: 'open-pull-request',
    });
    assert.deepEqual(
      pale.after(batch({ maltster: 1, 'open-pull-request': 1 }), 'open-pull-request'),
      {
        kind: 'done',
        pullRequests: [],
        opens: 'open-pull-request',
      },
    );
  });

  it('gives it a deadline of two hours, no stall limit, and three attempts', () => {
    const pale = openingRecipe();
    assert.equal(pale.deadlineMs('open-pull-request'), 2 * 3_600_000);
    assert.equal(pale.stall('open-pull-request'), undefined);
    assert.deepEqual(
      [2, 3].map((count) =>
        pale.mayRetry(batch({ 'open-pull-request': count }), 'open-pull-request'),
      ),
      [true, false],
    );
    assert.equal(
      pale.loopBack(batch({ 'open-pull-request': 1 }), 'open-pull-request', 'failed'),
      undefined,
    );
  });

  it("skips it by a when that reads the recipe's settings, as any step", () => {
    const pale = loaded(
      opening([
        brewerStep(undefined, 'maltster'),
        { action: 'openPullRequest', when: 'recipe.testFirst' },
      ]),
    ).find('pale');
    assert.equal(pale?.skip(batch({}), 'open-pull-request'), 'recipe.testFirst');
  });

  it('refuses it anywhere but last: the pull request holds the commits of every step', () => {
    assert.deepEqual(
      problemsOf(
        brewery({
          recipes: [
            recipe('pale', [{ action: 'openPullRequest' }, brewerStep(undefined, 'maltster')]),
          ],
        }),
      ),
      [
        'recipes/pale.jsonc: step "open-pull-request" opens the pull request, so it must be the last step of the recipe',
      ],
    );
  });

  it('gives a recipe without it no action and nothing it opens', () => {
    const pale = paleRecipe();
    assert.equal(pale.action('maltster'), undefined);
    assert.deepEqual(pale.after(batch({ maltster: 1, plan: 1 }), 'plan'), {
      kind: 'done',
      pullRequests: [],
    });
  });
});

describe('loadRecipes: commits end in a pull request (ADR 0084)', () => {
  const cellarman = brewer('cellarman', {
    access: 'write',
    git: { commit: true },
    produces: 'commits',
  });
  const withCellarman = (steps: readonly unknown[]): BreweryFiles =>
    brewery({
      recipes: [recipe('stout', steps, { testFirst: false })],
      brewers: [maltster, cellarman],
    });

  it("counts a nested step's brewer that commits, such as a loop's (review of #230)", () => {
    const fix = brewerStep('fix', 'cellarman');
    assert.deepEqual(
      problemsOf(
        withCellarman([
          { id: 'review', loop: { maxRounds: 1, until: 'fix.status', steps: [fix] } },
        ]),
      ),
      [
        'recipes/stout.jsonc: step "review" is a loop step, which the engine does not brew yet',
        'recipes/stout.jsonc: step "fix" has the brewer "cellarman", which produces commits, and no step opens a pull request with them: end the recipe with { "action": "openPullRequest" }',
      ],
    );
  });

  it('refuses the action before another step by its place only: it does open the pull request (review of #230)', () => {
    assert.deepEqual(
      problemsOf(
        withCellarman([
          brewerStep('brew', 'cellarman'),
          { action: 'openPullRequest' },
          brewerStep('plan', 'maltster'),
        ]),
      ),
      [
        'recipes/stout.jsonc: step "open-pull-request" opens the pull request, so it must be the last step of the recipe',
      ],
    );
  });

  it('refuses a recipe whose brewer commits and that does not end by opening the pull request', () => {
    assert.deepEqual(problemsOf(withCellarman([brewerStep('brew', 'cellarman')])), [
      'recipes/stout.jsonc: step "brew" has the brewer "cellarman", which produces commits, and no step opens a pull request with them: end the recipe with { "action": "openPullRequest" }',
    ]);
  });

  it('names every step that commits', () => {
    assert.deepEqual(
      problemsOf(
        withCellarman([
          brewerStep('brew', 'cellarman'),
          brewerStep('plan', 'maltster'),
          brewerStep('polish', 'cellarman'),
        ]),
      ),
      ['brew', 'polish'].map(
        (id) =>
          `recipes/stout.jsonc: step "${id}" has the brewer "cellarman", which produces commits, and no step opens a pull request with them: end the recipe with { "action": "openPullRequest" }`,
      ),
    );
  });

  it('loads it when it ends with the openPullRequest action', () => {
    const stout = loaded(
      loadRecipes(withCellarman([brewerStep('brew', 'cellarman'), { action: 'openPullRequest' }])),
    ).find('stout');
    assert.deepEqual(stout?.steps, ['brew', 'open-pull-request']);
  });

  it('still puts a recipe that commits nothing on tap without a pull request', () => {
    const pale = loaded(loadRecipes(brewery())).find('pale');
    assert.deepEqual(pale?.after(batch({ maltster: 1, plan: 1 }), 'plan'), {
      kind: 'done',
      pullRequests: [],
    });
  });
});

describe("loadRecipes: Foedrum's defaults under the Brewery's files (ADR 0098)", () => {
  const fromDefaults = (file: BreweryFile): BreweryFile => ({
    ...file,
    path: `defaults/${file.path}`,
  });
  const lens = (name: string, text: string, folder = 'lenses/diff'): BreweryFile => ({
    path: `${folder}/${name}.md`,
    text,
  });
  const defaults = {
    recipes: [fromDefaults(pale)],
    brewers: [fromDefaults(maltster), fromDefaults(brewmaster)],
  };
  const valid = (files: BreweryFiles) => {
    const result = loadRecipes(files);
    assert.equal(result.valid, true, result.valid ? '' : result.problems.join('\n'));
    return result as Extract<LoadedRecipes, { valid: true }>;
  };

  it('gives a Brewery with no files of its own the default recipes and brewers, and says which are in use', () => {
    const result = valid({ recipes: [], brewers: [], defaults });
    assert.deepEqual(result.recipes.find('pale')?.steps, ['maltster', 'plan']);
    assert.equal(result.brewers.find('pale', 'plan')?.brewer.maxAttempts, 3);
    assert.deepEqual(result.defaults, [
      'defaults/recipes/pale.jsonc',
      'defaults/brewers/maltster.md',
      'defaults/brewers/brewmaster.md',
    ]);
  });

  it("loads the Brewery's own file instead of the default of the same name, even a broken default", () => {
    const own = brewer('brewmaster', { maxAttempts: 1 });
    const broken = { path: 'defaults/brewers/brewmaster.md', text: 'not a brewer' };
    const result = valid({
      recipes: [],
      brewers: [own],
      defaults: { ...defaults, brewers: [fromDefaults(maltster), broken] },
    });
    assert.equal(result.brewers.find('pale', 'plan')?.brewer.maxAttempts, 1);
    assert.deepEqual(result.defaults, [
      'defaults/recipes/pale.jsonc',
      'defaults/brewers/maltster.md',
    ]);
    // The Brewery's own recipe replaces the default recipe too.
    const ownPale = recipe('pale', [brewerStep(undefined, 'maltster')]);
    const replaced = valid({ recipes: [ownPale], brewers: [], defaults });
    assert.deepEqual(replaced.recipes.find('pale')?.steps, ['maltster']);
    assert.deepEqual(replaced.defaults, [
      'defaults/brewers/maltster.md',
      'defaults/brewers/brewmaster.md',
    ]);
  });

  it('fails the load on a broken default the Brewery does not replace, naming its file', () => {
    const broken = { path: 'defaults/brewers/brewmaster.md', text: 'not a brewer' };
    const problems = problemsOf({
      recipes: [],
      brewers: [],
      defaults: { ...defaults, brewers: [fromDefaults(maltster), broken] },
    });
    assert.ok(
      problems.some((line) => line.startsWith('defaults/brewers/brewmaster.md: ')),
      problems.join('\n'),
    );
  });

  const taster = (from: string) => brewer('taster', { inputs: [{ name: 'focus', from }] });

  it("gives a lens input the Brewery's lens of that name, else the default lens", () => {
    const tasting = recipe('tasting', [brewerStep('taste', 'taster')]);
    const files = (lenses: BreweryFile[]): BreweryFiles => ({
      recipes: [tasting],
      brewers: [taster('lens:diff/test-design')],
      lenses,
      defaults: { lenses: [lens('test-design', 'Look at the tests.', 'defaults/lenses/diff')] },
    });
    const lensOf = (result: Extract<LoadedRecipes, { valid: true }>) =>
      result.brewers.find('tasting', 'taste')?.lenses?.get('diff/test-design');
    const fromDefault = valid(files([]));
    assert.deepEqual(lensOf(fromDefault), {
      name: 'diff/test-design',
      path: 'defaults/lenses/diff/test-design.md',
      text: 'Look at the tests.',
    });
    assert.deepEqual(fromDefault.defaults, ['defaults/lenses/diff/test-design.md']);
    const own = valid(files([lens('test-design', 'Look at our tests.')]));
    assert.deepEqual(lensOf(own), {
      name: 'diff/test-design',
      path: 'lenses/diff/test-design.md',
      text: 'Look at our tests.',
    });
    assert.deepEqual(own.defaults, []);
  });

  it('refuses a brewer whose lens input names a lens neither the Brewery nor the defaults have, naming the brewer and the lens', () => {
    assert.deepEqual(
      problemsOf({
        recipes: [],
        brewers: [taster('lens:diff/sparkle')],
        defaults: { lenses: [lens('test-design', 'Look at the tests.', 'defaults/lenses/diff')] },
      }),
      [
        'brewers/taster.md: the brewer "taster" has the input "focus" from the lens "diff/sparkle", which neither the Brewery\'s lenses/ nor Foedrum\'s defaults have',
      ],
    );
  });

  it('fails the load on a lens file it could not read', () => {
    assert.deepEqual(
      problemsOf({
        recipes: [],
        brewers: [],
        lenses: [{ path: 'lenses/diff/security.md', unreadable: 'EACCES: permission denied' }],
      }),
      ['lenses/diff/security.md: EACCES: permission denied'],
    );
  });

  it('names an unreadable lens once, not also as a lens its brewer lacks', () => {
    assert.deepEqual(
      problemsOf({
        recipes: [],
        brewers: [taster('lens:diff/security')],
        lenses: [{ path: 'lenses/diff/security.md', unreadable: 'EACCES: permission denied' }],
        defaults: { lenses: [lens('security', 'Look for secrets.', 'defaults/lenses/diff')] },
      }),
      ['lenses/diff/security.md: EACCES: permission denied'],
    );
  });

  it("refuses a lens larger than a brewer's input may be, and loads one at the limit", () => {
    const atLimit = 'é'.repeat(512 * 1024);
    assert.deepEqual(
      problemsOf({ recipes: [], brewers: [], lenses: [lens('security', `${atLimit}x`)] }),
      ["lenses/diff/security.md: it is larger than 1048576 bytes, the limit of a brewer's input"],
    );
    valid({ recipes: [], brewers: [], lenses: [lens('security', atLimit)] });
  });

  it('keeps an unreadable defaults folder even when a Brewery file has its name', () => {
    const folder = { path: 'defaults/brewers', unreadable: 'ENOTDIR: not a directory' };
    const problems = problemsOf({
      recipes: [],
      brewers: [brewer('brewers')],
      defaults: { brewers: [folder] },
    });
    assert.ok(problems.includes('defaults/brewers: ENOTDIR: not a directory'), problems.join('\n'));
  });

  it('names an unreadable lenses/ folder once, not also every lens its brewers name', () => {
    assert.deepEqual(
      problemsOf({
        recipes: [],
        brewers: [taster('lens:diff/mine')],
        lenses: [{ path: 'lenses', unreadable: 'EACCES: permission denied' }],
      }),
      ['lenses: EACCES: permission denied'],
    );
  });

  it('names a lens too large once, not also as a lens its brewer lacks', () => {
    const tooLarge = lens('security', 'x'.repeat(1024 * 1024 + 1));
    assert.deepEqual(
      problemsOf({ recipes: [], brewers: [taster('lens:diff/security')], lenses: [tooLarge] }),
      ["lenses/diff/security.md: it is larger than 1048576 bytes, the limit of a brewer's input"],
    );
  });
});

describe('loadRecipes: lenses in two folders, lenses/diff/ and lenses/plan/ (ADR 0143)', () => {
  const lensFile = (path: string, text = '# Lens\n'): BreweryFile => ({ path, text });
  const committer = brewer('cellarman', {
    access: 'write',
    git: { commit: true },
    produces: 'commits',
  });
  const reviewing = (steps: readonly unknown[]): BreweryFiles => ({
    recipes: [recipe('amber', steps, { testFirst: false })],
    brewers: [maltster, committer],
  });

  it('fails a step that reviews a plan, since no step before it commits, and names a diff/ lens', () => {
    const problems = problemsOf(
      reviewing([
        brewerStep(undefined, 'maltster'),
        brewerStep('taste', 'maltster', { lens: 'diff/security' }),
      ]),
    );
    assert.ok(
      problems.includes(
        'recipes/amber.jsonc: step "taste" reviews a plan, since no step before it commits, and names the lens "diff/security", which reviews a diff: name a lens of lenses/plan/',
      ),
      problems.join('\n'),
    );
  });

  it('fails a step that reviews a diff, since a step before it commits, and names a plan/ lens', () => {
    const problems = problemsOf(
      reviewing([
        brewerStep(undefined, 'cellarman'),
        brewerStep('taste', 'maltster', { lens: 'plan/coverage' }),
        { action: 'openPullRequest' },
      ]),
    );
    assert.ok(
      problems.includes(
        'recipes/amber.jsonc: step "taste" reviews a diff, since step "cellarman" before it commits, and names the lens "plan/coverage", which reviews a plan: name a lens of lenses/diff/',
      ),
      problems.join('\n'),
    );
  });

  it('gives no folder line for a lens of the folder its step reviews', () => {
    const plan = problemsOf(
      reviewing([brewerStep('taste', 'maltster', { lens: 'plan/coverage' })]),
    );
    const diff = problemsOf(
      reviewing([
        brewerStep(undefined, 'cellarman'),
        { id: 'taste', parallel: [brewerStep(undefined, 'maltster', { lens: 'diff/security' })] },
        { action: 'openPullRequest' },
      ]),
    );
    for (const line of [...plan, ...diff]) assert.ok(!line.includes('ADR 0143'), line);
  });

  it('reads nested steps too: a lens step in a parallel group, and a step in a loop that commits', () => {
    const nestedLens = problemsOf(
      reviewing([
        brewerStep(undefined, 'cellarman'),
        { id: 'tasting', parallel: [brewerStep('taste', 'maltster', { lens: 'plan/coverage' })] },
        { action: 'openPullRequest' },
      ]),
    );
    assert.ok(
      nestedLens.includes(
        'recipes/amber.jsonc: step "taste" reviews a diff, since step "cellarman" before it commits, and names the lens "plan/coverage", which reviews a plan: name a lens of lenses/diff/',
      ),
      nestedLens.join('\n'),
    );
    const nestedCommit = problemsOf(
      reviewing([
        {
          id: 'fixing',
          loop: { maxRounds: 1, until: 'fix.status', steps: [brewerStep('fix', 'cellarman')] },
        },
        brewerStep('taste', 'maltster', { lens: 'plan/coverage' }),
        { action: 'openPullRequest' },
      ]),
    );
    assert.ok(
      nestedCommit.includes(
        'recipes/amber.jsonc: step "taste" reviews a diff, since step "fix" before it commits, and names the lens "plan/coverage", which reviews a plan: name a lens of lenses/diff/',
      ),
      nestedCommit.join('\n'),
    );
  });

  it('counts only a step before the lens step as the one that commits, not the step itself or one after it', () => {
    const after = problemsOf(
      reviewing([
        brewerStep('taste', 'maltster', { lens: 'plan/coverage' }),
        brewerStep(undefined, 'cellarman'),
        { action: 'openPullRequest' },
      ]),
    );
    const itself = problemsOf(
      reviewing([
        brewerStep('taste', 'cellarman', { lens: 'plan/coverage' }),
        { action: 'openPullRequest' },
      ]),
    );
    for (const line of [...after, ...itself]) assert.ok(!line.includes('ADR 0143'), line);
  });

  it('says where a lens directly in lenses/ belongs even when it cannot be read or is too large', () => {
    const misplaced =
      'lenses/security.md: a lens belongs in lenses/diff/, to review a diff, or lenses/plan/, to review a plan';
    for (const file of [
      { path: 'lenses/security.md', unreadable: 'EACCES: permission denied' },
      lensFile('lenses/security.md', 'x'.repeat(1024 * 1024 + 1)),
    ]) {
      assert.deepEqual(problemsOf({ recipes: [], brewers: [], lenses: [file] }), [misplaced]);
    }
  });

  it('fails a lens file directly in lenses/, saying where it belongs, in the Brewery and in the defaults', () => {
    assert.deepEqual(
      problemsOf({
        recipes: [],
        brewers: [],
        lenses: [lensFile('lenses/security.md')],
        defaults: { lenses: [lensFile('defaults/lenses/style.md')] },
      }),
      [
        'lenses/security.md: a lens belongs in lenses/diff/, to review a diff, or lenses/plan/, to review a plan',
        'defaults/lenses/style.md: a lens belongs in defaults/lenses/diff/, to review a diff, or defaults/lenses/plan/, to review a plan',
      ],
    );
  });

  it('replaces only the default of the same folder and name', () => {
    const result = loadRecipes({
      recipes: [],
      brewers: [],
      lenses: [lensFile('lenses/plan/security.md')],
      defaults: {
        lenses: [
          lensFile('defaults/lenses/diff/security.md'),
          lensFile('defaults/lenses/plan/security.md'),
        ],
      },
    });
    assert.equal(result.valid, true, result.valid ? '' : result.problems.join('\n'));
    assert.deepEqual(result.valid && result.defaults, ['defaults/lenses/diff/security.md']);
  });

  it('gives a brewer input the lens of the folder it names', () => {
    const result = loadRecipes({
      recipes: [recipe('amber', [brewerStep('taste', 'taster')])],
      brewers: [brewer('taster', { inputs: [{ name: 'focus', from: 'lens:plan/security' }] })],
      defaults: {
        lenses: [
          lensFile('defaults/lenses/diff/security.md', 'the diff'),
          lensFile('defaults/lenses/plan/security.md', 'the plan'),
        ],
      },
    });
    assert.equal(result.valid, true, result.valid ? '' : result.problems.join('\n'));
    assert.deepEqual(
      result.valid && result.brewers.find('amber', 'taste')?.lenses,
      new Map([
        [
          'plan/security',
          { name: 'plan/security', path: 'defaults/lenses/plan/security.md', text: 'the plan' },
        ],
      ]),
    );
  });
});

describe('loadRecipes: lens steps with a Taster (ADR 0161)', () => {
  const taster = brewer('taster', { output: { doc: 'taste.md', schema: 'tasting' } });
  const committer = brewer('cellarman', {
    access: 'write',
    git: { commit: true },
    produces: 'commits',
  });
  const security = { path: 'defaults/lenses/diff/security.md', text: 'Look for secrets.' };
  // Every Taster's findings go back to cellarman.
  const routed = (step: unknown) =>
    typeof step === 'object' && step !== null && 'brewer' in step && step.brewer === 'taster'
      ? { ...step, onFindings: { goto: 'cellarman', maxRounds: 1 } }
      : step;
  const tasting = (steps: readonly unknown[], brewers = [committer, taster]): BreweryFiles => ({
    recipes: [
      opened('amber', [brewerStep(undefined, 'cellarman'), ...steps.map(routed)], {
        testFirst: false,
      }),
    ],
    brewers,
    defaults: { lenses: [security] },
  });
  const valid = (files: BreweryFiles) => {
    const result = loadRecipes(files);
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    return result;
  };

  it("gives a Taster's step its lens as the input lens, with the lens's text and path", () => {
    const result = valid(tasting([brewerStep('taste', 'taster', { lens: 'diff/security' })]));
    const found = result.brewers.find('amber', 'taste');
    assert.deepEqual(found?.brewer.inputs, [
      { name: 'lens', from: 'lens:diff/security', trusted: false },
    ]);
    assert.deepEqual(found?.lenses?.get('diff/security'), {
      name: 'diff/security',
      path: 'defaults/lenses/diff/security.md',
      text: 'Look for secrets.',
    });
    // Its findings route makes it block on any of them.
    assert.equal(found?.blocking, true);
    // The lens is in use, so doctor does not report it as unused.
    assert.ok(result.catalog.named.lenses.has('diff/security'));
  });

  it('gives each lens step of one Taster its own lens', () => {
    const correctness = { path: 'defaults/lenses/diff/correctness.md', text: 'Look at logic.' };
    const result = valid({
      ...tasting([
        brewerStep('security', 'taster', { lens: 'diff/security' }),
        brewerStep('correctness', 'taster', { lens: 'diff/correctness' }),
      ]),
      defaults: { lenses: [security, correctness] },
    });
    const lensesOf = (id: string) => [...(result.brewers.find('amber', id)?.lenses?.keys() ?? [])];
    assert.deepEqual(lensesOf('security'), ['diff/security']);
    assert.deepEqual(lensesOf('correctness'), ['diff/correctness']);
  });

  it("says which lenses a Taster's step reviews through, in its order, and none for another step", () => {
    const correctness = { path: 'defaults/lenses/diff/correctness.md', text: 'Look at logic.' };
    const files = {
      ...tasting([
        brewerStep('taste', 'taster', { lens: 'diff/security' }),
        brewerStep('both', 'taster', { lenses: ['diff/security', 'diff/correctness'] }),
      ]),
      defaults: { lenses: [security, correctness] },
    };
    const amber = loaded(loadRecipes(files)).find('amber');
    assert.ok(amber !== undefined);
    assert.deepEqual(
      ['taste', 'both', 'cellarman'].map((id) => amber.lenses(id)),
      [['diff/security'], ['diff/security', 'diff/correctness'], []],
    );
  });

  it('a recipe with a blocking Brett step loads', () => {
    const brett = brewer('brett', { output: { doc: 'mutants.md', schema: 'mutants' } });
    const step = brewerStep('mutants', 'brett', {
      blocking: true,
      onBlocked: { findings: { goto: 'cellarman', maxRounds: 1 } },
    });
    const result = valid(tasting([step], [committer, taster, brett]));
    assert.equal(result.brewers.find('amber', 'mutants')?.blocking, true);
  });

  it('refuses a Taster without a lens', () => {
    assert.deepEqual(problemsOf(tasting([brewerStep('taste', 'taster')])), [
      'recipes/amber.jsonc: step "taste" has the Taster "taster" and no "lens": name the lens it reviews through',
    ]);
  });

  it('refuses a lens step whose lens neither the Brewery nor the defaults have', () => {
    assert.deepEqual(
      problemsOf(tasting([brewerStep('taste', 'taster', { lens: 'diff/sparkle' })])),
      [
        'recipes/amber.jsonc: step "taste" names the lens "diff/sparkle", which neither the Brewery\'s lenses/ nor Foedrum\'s defaults have',
      ],
    );
  });

  it('refuses a lens step whose Taster has an input named lens already', () => {
    const own = brewer('taster', {
      output: { doc: 'taste.md', schema: 'tasting' },
      inputs: [{ name: 'lens', from: 'order' }],
    });
    assert.deepEqual(
      problemsOf(
        tasting([brewerStep('taste', 'taster', { lens: 'diff/security' })], [committer, own]),
      ),
      [
        'recipes/amber.jsonc: step "taste" gives the Taster "taster" its lens as the input "lens", which the brewer has already',
      ],
    );
  });
});

describe('loadRecipes: a parallel group of lens steps', () => {
  const taster = brewer('taster', { output: { doc: 'taste.md', schema: 'tasting' } });
  const committer = brewer('cellarman', {
    access: 'write',
    git: { commit: true },
    produces: 'commits',
  });
  const lenses = ['correctness', 'security'].map((name) => ({
    path: `defaults/lenses/diff/${name}.md`,
    text: `Look at ${name}.`,
  }));
  const correctness = brewerStep('correctness', 'taster', { lens: 'diff/correctness' });
  const security = brewerStep('security', 'taster', { lens: 'diff/security' });
  // Its Tasters' findings go back to cellarman.
  const onFindings = { goto: 'cellarman', maxRounds: 1 };
  const grouped = (children: readonly unknown[], brewers = [committer, taster]): BreweryFiles => ({
    recipes: [
      opened(
        'amber',
        [brewerStep(undefined, 'cellarman'), { id: 'tasting', parallel: children, onFindings }],
        { testFirst: false },
      ),
    ],
    brewers,
    defaults: { lenses },
  });
  const batch = { steps: new Map() } as unknown as Batch;

  it('loads a group of Tasters, whose children stand in its place among the steps', () => {
    const result = loadRecipes(grouped([correctness, security]));
    const amber = loaded(result).find('amber');
    assert.ok(amber !== undefined);
    assert.deepEqual(amber.steps, ['cellarman', 'correctness', 'security', 'open-pull-request']);
    assert.ok(amber.has('tasting'));
    assert.deepEqual(amber.children('tasting'), ['correctness', 'security']);
    assert.equal(amber.children('cellarman'), undefined);
    assert.equal(amber.group('security'), 'tasting');
    assert.equal(amber.group('cellarman'), undefined);
    assert.equal(amber.deadlineMs('security'), 30 * 60_000);
    assert.deepEqual(amber.after(batch, 'tasting'), { kind: 'step', stepId: 'open-pull-request' });
    assert.deepEqual(amber.after(batch, 'cellarman'), { kind: 'step', stepId: 'tasting' });
    assert.equal(amber.loopBack(batch, 'correctness', 'findings'), 'cellarman');
    assert.ok(result.valid);
    assert.equal(result.brewers.find('amber', 'security')?.lens, 'diff/security');
    assert.equal(result.brewers.find('amber', 'correctness')?.blocking, true);
  });

  describe('with Brett', () => {
    const brett = brewer('brett', { output: { doc: 'mutants.md', schema: 'mutants' } });
    const mutants = brewerStep('mutants', 'brett', {
      blocking: true,
      onBlocked: { findings: { goto: 'cellarman', maxRounds: 2 } },
    });
    const files = (children: readonly unknown[]) => grouped(children, [committer, taster, brett]);

    it('loads him beside one Taster, whatever their order', () => {
      for (const children of [
        [mutants, correctness],
        [correctness, mutants],
      ]) {
        const amber = loaded(loadRecipes(files(children))).find('amber');
        assert.deepEqual(amber?.reviews('tasting'), { brett: 'mutants', taster: 'correctness' });
      }
    });

    it('names no such pair for a group of Tasters or a step', () => {
      const amber = loaded(loadRecipes(grouped([correctness, security]))).find('amber');
      assert.equal(amber?.reviews('tasting'), undefined);
      assert.equal(amber?.reviews('cellarman'), undefined);
    });

    it("counts each one's own rounds of a route that goes to the same step", () => {
      const amber = loaded(loadRecipes(files([mutants, correctness]))).find('amber');
      assert.ok(amber !== undefined);
      const round = (attempt: number, from: string): [number, Attempt] => [
        attempt,
        { phase: 'scheduled', attempt, deadlineAt: D, route: { from, why: 'findings' } },
      ];
      const sent: Batch = {
        ...batch,
        steps: new Map([
          [
            'cellarman',
            {
              id: 'cellarman',
              inputs: [],
              attempts: new Map([
                round(1, 'mutants'),
                round(2, 'mutants'),
                round(3, 'correctness'),
              ]),
            },
          ],
        ]),
      };
      assert.equal(amber.rounds(sent, 'mutants', 'findings'), 2);
      assert.equal(amber.rounds(sent, 'correctness', 'findings'), 1);
    });

    it('gives the Taster beside him no group, so it reads its own round alone', () => {
      const result = loadRecipes(files([mutants, correctness]));
      assert.ok(result.valid);
      assert.equal(result.brewers.find('amber', 'correctness')?.group, undefined);
      const tasters = loadRecipes(grouped([correctness, security]));
      assert.ok(tasters.valid);
      assert.equal(tasters.brewers.find('amber', 'correctness')?.group, 'tasting');
    });

    const refusal =
      'recipes/amber.jsonc: step "mutants" in the parallel group "tasting" has the brewer "brett", whose mutants run in a parallel group only beside one Taster: give the group that step and one Taster\'s step, and nothing else';

    it('refuses him beside two Tasters, or alone', () => {
      assert.deepEqual(problemsOf(files([mutants, correctness, security])), [refusal]);
      assert.deepEqual(problemsOf(files([mutants])), [refusal]);
    });

    it('refuses him beside another Brett step, each of the two named', () => {
      const again = { ...mutants, id: 'again' };
      assert.deepEqual(problemsOf(files([mutants, again])), [
        refusal,
        refusal.replace('step "mutants"', 'step "again"'),
      ]);
    });
  });

  it('refuses a child whose brewer is no Taster', () => {
    const scribe = brewer('scribe');
    assert.deepEqual(
      problemsOf(grouped([security, brewerStep('notes', 'scribe')], [committer, taster, scribe])),
      [
        'recipes/amber.jsonc: step "notes" in the parallel group "tasting" has the brewer "scribe", which is no Taster: a parallel group runs Tasters\' lens steps',
      ],
    );
  });

  it('refuses a child whose Taster produces commits', () => {
    const writer = brewer('writer', {
      output: { doc: 'taste.md', schema: 'tasting' },
      access: 'write',
      git: { commit: true },
      produces: 'commits',
    });
    assert.deepEqual(
      problemsOf(
        grouped(
          [security, brewerStep('rewrite', 'writer', { lens: 'diff/correctness' })],
          [committer, taster, writer],
        ),
      ),
      [
        'recipes/amber.jsonc: step "rewrite" in the parallel group "tasting" has the Taster "writer", which produces commits: no child of a parallel group writes the task tree',
      ],
    );
  });

  it('refuses a child with a when', () => {
    assert.deepEqual(problemsOf(grouped([{ ...security, when: 'recipe.testFirst' }])), [
      'recipes/amber.jsonc: step "security" in the parallel group "tasting" has a "when", which the engine does not follow in a parallel group yet',
    ]);
  });

  it("skips the group by its own when, which reads the recipe's settings", () => {
    const files = grouped([security]);
    const amber = loaded(
      loadRecipes({
        ...files,
        recipes: [
          opened(
            'amber',
            [
              brewerStep(undefined, 'cellarman'),
              { id: 'tasting', parallel: [security], onFindings, when: 'recipe.testFirst' },
            ],
            { testFirst: false },
          ),
        ],
      }),
    ).find('amber');
    assert.equal(amber?.skip(batch, 'tasting'), 'recipe.testFirst');
  });

  it("refuses a group whose when reads something other than the recipe's settings", () => {
    const files = grouped([security]);
    assert.deepEqual(
      problemsOf({
        ...files,
        recipes: [
          opened(
            'amber',
            [
              brewerStep(undefined, 'cellarman'),
              { id: 'tasting', parallel: [security], onFindings, when: 'cellarman.status' },
            ],
            { testFirst: false },
          ),
        ],
      }),
      [
        'recipes/amber.jsonc: step "tasting" has a "when" that reads step "cellarman", which the engine does not follow yet',
      ],
    );
  });

  it('refuses a route back to a group, which no attempt runs', () => {
    const route = { findings: { goto: 'tasting', maxRounds: 1 } };
    const reviewer = brewer('reviewer');
    const steps = [
      brewerStep(undefined, 'cellarman'),
      { id: 'tasting', parallel: [correctness, security], onFindings },
      brewerStep('review', 'reviewer', { onBlocked: route }),
    ];
    assert.deepEqual(
      problemsOf({
        recipes: [opened('amber', steps, { testFirst: false })],
        brewers: [committer, taster, reviewer],
        defaults: { lenses },
      }),
      [
        'recipes/amber.jsonc: step "review" routes back to the parallel group "tasting": route to one of the steps before it',
      ],
    );
  });

  it("refuses a check's route back to a group too", () => {
    const steps = [
      brewerStep(undefined, 'cellarman'),
      { id: 'tasting', parallel: [security], onFindings },
      checkStep('recheck', 'test', { onFail: { goto: 'tasting', maxRounds: 1 } }),
    ];
    assert.deepEqual(
      problemsOf({
        recipes: [opened('amber', steps, { testFirst: false })],
        brewers: [committer, taster],
        defaults: { lenses },
      }),
      [
        'recipes/amber.jsonc: step "recheck" routes back to the parallel group "tasting": route to one of the steps before it',
      ],
    );
  });

  it("refuses the pull request's route back to a group too (ADR 0219)", () => {
    const steps = [
      brewerStep(undefined, 'cellarman'),
      { id: 'tasting', parallel: [security], onFindings },
      { action: 'openPullRequest', onPullRequestFail: { goto: 'tasting', maxRounds: 1 } },
    ];
    assert.deepEqual(
      problemsOf({
        recipes: [recipe('amber', steps, { testFirst: false })],
        brewers: [committer, taster],
        defaults: { lenses },
      }),
      [
        'recipes/amber.jsonc: step "open-pull-request" routes back to the parallel group "tasting": route to one of the steps before it',
      ],
    );
  });
});

describe('loadRecipes: an interactive brewer step (ADR 0222)', () => {
  const lauter = brewerStep('lauter', 'maltster', {
    interactive: true,
    prompt: 'Plan it with me.',
  });
  const files = brewery({
    recipes: [recipe('pale', [lauter, brewerStep('plan', 'brewmaster')])],
  });

  it('loads it: the recipe says which step is interactive, and its brewer carries the prompt', () => {
    const result = loadRecipes(files);
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const pale = result.recipes.find('pale');
    assert.equal(pale?.interactive('lauter'), true);
    assert.equal(pale?.interactive('plan'), false);
    assert.deepEqual(result.brewers.find('pale', 'lauter')?.interactive, {
      prompt: 'Plan it with me.',
    });
    assert.equal(result.brewers.find('pale', 'plan')?.interactive, undefined);
  });

  const taster = brewer('taster', { output: { doc: 'taste.md', schema: 'tasting' } });
  const security = { path: 'defaults/lenses/diff/security.md', text: 'Look for secrets.' };
  const committer = brewer('cellarman', {
    access: 'write',
    git: { commit: true },
    produces: 'commits',
  });
  const tasting = (steps: readonly unknown[]): BreweryFiles => ({
    recipes: [
      opened('amber', [brewerStep(undefined, 'cellarman'), ...steps], { testFirst: false }),
    ],
    brewers: [committer, taster],
    defaults: { lenses: [security] },
  });
  const talking = { interactive: true, prompt: 'Talk it through.' } as const;

  it('refuses one in a parallel group: its children run side by side, and a session needs the terminal', () => {
    const child = brewerStep('security', 'taster', { lens: 'diff/security', ...talking });
    const onFindings = { goto: 'cellarman', maxRounds: 1 };
    assert.deepEqual(problemsOf(tasting([{ id: 'taste', parallel: [child], onFindings }])), [
      'recipes/amber.jsonc: step "security" in the parallel group "taste" is interactive: a parallel group runs its children side by side, and a session needs the terminal to itself',
    ]);
  });

  it("refuses one with a lens: a lens step is a Taster's headless review", () => {
    const step = brewerStep('taste', 'taster', { lens: 'diff/security', ...talking });
    assert.deepEqual(problemsOf(tasting([step])), [
      'recipes/amber.jsonc: step "taste" is interactive and has a "lens": a lens step is a Taster\'s headless review',
    ]);
  });

  it('refuses one with lenses together, as with one lens (ADR 0220)', () => {
    const lenses = ['diff/security', 'diff/correctness'];
    const step = brewerStep('taste', 'taster', { lenses, ...talking });
    assert.deepEqual(problemsOf(tasting([step])), [
      'recipes/amber.jsonc: step "taste" is interactive and has a "lenses": a lens step is a Taster\'s headless review',
    ]);
  });
});

describe('loadRecipes: a step a person chooses at gate 1 (ADR 0286, #589)', () => {
  const lauter = (id: string) =>
    brewerStep(id, 'brewmaster', {
      interactive: true,
      prompt: 'Walk the plan through with me.',
      chosenBy: 'lauter',
    });

  it('loads a step chosen by lauter, which no step before it continues to (#589)', () => {
    const result = loadRecipes(
      brewery({ recipes: [recipe('pale', [brewerStep('plan', 'brewmaster'), lauter('fix')])] }),
    );
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const pale = result.recipes.find('pale') ?? assert.fail('no recipe pale');
    assert.equal(pale.chosen('lauter'), 'fix');
    assert.deepEqual(pale.after(batch({ plan: 1 }), 'plan'), { kind: 'done', pullRequests: [] });
    assert.deepEqual(pale.after(batch({ plan: 1, fix: 1 }), 'fix'), {
      kind: 'done',
      pullRequests: [],
    });
  });

  /** Batch 12-1 whose step `stepId` ended each attempt as `outcomes` say, in order. */
  const ended = (stepId: string, outcomes: readonly ('ok' | 'failed')[]): Batch => ({
    ...batch({}),
    steps: new Map([
      [
        stepId,
        {
          id: stepId,
          inputs: [],
          attempts: new Map(
            outcomes.map((outcome, i): [number, Attempt] => [
              i + 1,
              {
                phase: 'finished',
                finishedAt: '2026-10-15T12:00:00.000Z',
                startedAt: '2026-10-15T12:00:00.000Z',
                attempt: i + 1,
                deadlineAt: D,
                outcome:
                  outcome === 'ok'
                    ? { kind: 'succeeded', output: null }
                    : { kind: 'failed', retryable: true, reason: 'the plan is invalid' },
              },
            ]),
          ),
        },
      ],
    ]),
  });
  // The brewmaster has three attempts.
  const pale = () => {
    const steps = [brewerStep('plan', 'brewmaster'), lauter('fix')];
    const result = loadRecipes(brewery({ recipes: [recipe('pale', steps)] }));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    return result.recipes.find('pale') ?? assert.fail('no recipe pale');
  };

  it('counts the attempts of a chosen step since its latest success, not over the batch (#589)', () => {
    const recipe = pale();
    assert.equal(recipe.mayRetry(ended('fix', ['ok', 'ok', 'failed']), 'fix'), true);
    assert.equal(recipe.mayRetry(ended('fix', ['ok', 'failed', 'failed']), 'fix'), true);
    assert.equal(recipe.mayRetry(ended('fix', ['ok', 'failed', 'failed', 'failed']), 'fix'), false);
  });

  it("counts a step's attempts since its latest success when no choice schedules it (#849)", () => {
    assert.equal(pale().mayRetry(ended('plan', ['ok', 'ok', 'failed']), 'plan'), true);
  });

  it('goes past a chosen step to the step after it: regression test (#589)', () => {
    const steps = [
      brewerStep('plan', 'brewmaster'),
      lauter('fix'),
      brewerStep('tail', 'brewmaster'),
    ];
    const result = loadRecipes(brewery({ recipes: [recipe('pale', steps)] }));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const pale = result.recipes.find('pale') ?? assert.fail('no recipe pale');
    assert.deepEqual(pale.after(batch({ plan: 1 }), 'plan'), { kind: 'step', stepId: 'tail' });
  });

  it('chooses no step in a recipe without one (#589)', () => {
    const result = loadRecipes(
      brewery({ recipes: [recipe('pale', [brewerStep('plan', 'brewmaster')])] }),
    );
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    assert.equal(result.recipes.find('pale')?.chosen('lauter'), undefined);
  });

  it('refuses two steps chosen by the same option (#589)', () => {
    const steps = [brewerStep('plan', 'brewmaster'), lauter('fix'), lauter('mend')];
    assert.deepEqual(problemsOf(brewery({ recipes: [recipe('pale', steps)] })), [
      'recipes/pale.jsonc: steps "fix" and "mend" are both chosen by lauter: a person\'s choice schedules one step',
    ]);
  });
});

describe('loadRecipes: a plan step counts its attempts since its latest plan (ADR 0289, #731)', () => {
  /** Batch 12-1 whose step `stepId` ended each attempt as `outcomes` say, in order. */
  const ended = (stepId: string, outcomes: readonly ('ok' | 'reviewed' | 'failed')[]): Batch => ({
    ...batch({}),
    steps: new Map([
      [
        stepId,
        {
          id: stepId,
          inputs: [],
          attempts: new Map(
            outcomes.map((outcome, i): [number, Attempt] => [
              i + 1,
              {
                phase: 'finished',
                finishedAt: '2026-10-15T12:00:00.000Z',
                startedAt: '2026-10-15T12:00:00.000Z',
                attempt: i + 1,
                deadlineAt: D,
                outcome:
                  outcome === 'failed'
                    ? { kind: 'failed', retryable: true, reason: 'the plan is invalid' }
                    : {
                        kind: 'succeeded',
                        output: outcome === 'ok' ? null : { verdict: 'approve' },
                      },
              },
            ]),
          ),
        },
      ],
    ]),
  });
  // Both brewers have two attempts; the planner writes a plan, the scribe does not.
  const mash = (steps: readonly unknown[]) => {
    const brewers = [
      brewer('planner', { output: { doc: 'plan.md', schema: 'plan' } }),
      brewer('scribe'),
    ];
    const result = loadRecipes({ recipes: [recipe('mash', steps)], brewers });
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    return result.recipes.find('mash') ?? assert.fail('no recipe mash');
  };
  const planning = () => mash([brewerStep('plan', 'planner')]);

  it('a retry from plan_review after two successful plans still has its attempts', () => {
    assert.equal(planning().mayRetry(ended('plan', ['ok', 'ok', 'failed']), 'plan'), true);
  });

  it('gives up on a plan step that fails maxAttempts times from its first attempt: regression test (#731)', () => {
    assert.equal(planning().mayRetry(ended('plan', ['failed']), 'plan'), true);
    assert.equal(planning().mayRetry(ended('plan', ['failed', 'failed']), 'plan'), false);
  });

  it('counts a step that writes no plan since its latest success (#849)', () => {
    const recipe = mash([brewerStep('notes', 'scribe')]);
    assert.equal(recipe.mayRetry(ended('notes', ['ok', 'ok', 'failed']), 'notes'), true);
    assert.equal(recipe.mayRetry(ended('notes', ['ok', 'failed', 'failed']), 'notes'), false);
  });

  it("keeps a lauter's count since its latest success: regression test (#731)", () => {
    const lauter = brewerStep('fix', 'planner', {
      interactive: true,
      prompt: 'Walk the plan through with me.',
      chosenBy: 'lauter',
    });
    const recipe = mash([brewerStep('plan', 'planner'), lauter]);
    assert.equal(recipe.mayRetry(ended('fix', ['ok', 'ok', 'failed']), 'fix'), true);
    assert.equal(recipe.mayRetry(ended('fix', ['ok', 'failed', 'failed']), 'fix'), false);
  });

  describe('a lens step (ADR 0321)', () => {
    const tasting = (step: Record<string, unknown>, id = 'taste') => {
      const committing = 'diff' in step;
      const { diff: _diff, ...fields } = step;
      const before = committing ? 'build' : 'plan';
      const steps = [
        committing ? brewerStep('build', 'coder') : brewerStep('plan', 'planner'),
        brewerStep(id, 'taster', { onFindings: { goto: before, maxRounds: 1 }, ...fields }),
        ...(committing ? [{ action: 'openPullRequest' }] : []),
      ];
      const result = loadRecipes({
        recipes: [recipe('kettle', steps, { testFirst: false })],
        brewers: [
          brewer('planner', { output: { doc: 'plan.md', schema: 'plan' } }),
          brewer('coder', { produces: 'commits', access: 'write', git: { commit: true } }),
          brewer('taster', { output: { doc: 'taste.md', schema: 'tasting' } }),
        ],
        lenses: [
          { path: 'lenses/plan/a.md', text: 'A.\n' },
          { path: 'lenses/plan/b.md', text: 'B.\n' },
          { path: 'lenses/diff/a.md', text: 'A.\n' },
        ],
      });
      assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
      return result.recipes.find('kettle') ?? assert.fail('no recipe kettle');
    };

    it('that reviews a plan counts its attempts since its latest review: regression test', () => {
      const lens = tasting({ lens: 'plan/a' });
      assert.equal(
        lens.mayRetry(ended('taste', ['reviewed', 'reviewed', 'failed']), 'taste'),
        true,
      );
      assert.equal(lens.mayRetry(ended('taste', ['reviewed', 'failed', 'failed']), 'taste'), false);
    });

    it('that reviews a plan gives up when it fails from its first attempt: regression test', () => {
      const lens = tasting({ lens: 'plan/a' });
      assert.equal(lens.mayRetry(ended('taste', ['failed']), 'taste'), true);
      assert.equal(lens.mayRetry(ended('taste', ['failed', 'failed']), 'taste'), false);
    });

    it('of several plan lenses together counts as one lens does: regression test', () => {
      const lens = tasting({ lenses: ['plan/a', 'plan/b'] });
      assert.equal(
        lens.mayRetry(ended('taste', ['reviewed', 'reviewed', 'failed']), 'taste'),
        true,
      );
    });

    it('that reviews a diff counts its attempts since its latest review (ADR 0324)', () => {
      const lens = tasting({ lens: 'diff/a', diff: true });
      assert.equal(lens.mayRetry(ended('taste', ['reviewed', 'failed']), 'taste'), true);
      assert.equal(lens.mayRetry(ended('taste', ['reviewed', 'failed', 'failed']), 'taste'), false);
    });
  });
});

describe('loadRecipes: onPullRequestFail (ADR 0219)', () => {
  const open = 'open-pull-request';
  const fixing = (onPullRequestFail?: unknown) =>
    loadRecipes(
      brewery({
        recipes: [
          recipe('pale', [
            brewerStep('implement', 'maltster'),
            {
              action: 'openPullRequest',
              ...(onPullRequestFail === undefined ? {} : { onPullRequestFail }),
            },
          ]),
        ],
      }),
    );
  const pale = (onPullRequestFail?: unknown): Recipe => {
    const found = loaded(fixing(onPullRequestFail)).find('pale');
    assert.ok(found !== undefined);
    return found;
  };
  const head = 'c'.repeat(40);
  const pullRequest = 'https://github.com/acme/api/pull/12';
  // `implement` scheduled first, then `rounds` times along the pull request's route.
  const sentBack = (rounds: number): Batch => ({
    ...batch({}),
    steps: new Map([
      [
        'implement',
        {
          id: 'implement',
          inputs: [],
          attempts: new Map(
            Array.from({ length: rounds + 1 }, (_, i): [number, Attempt] => [
              i + 1,
              {
                phase: 'finished',
                finishedAt: '2026-10-15T12:00:00.000Z',
                startedAt: '2026-10-15T12:00:00.000Z',
                attempt: i + 1,
                deadlineAt: D,
                outcome: { kind: 'succeeded', output: null },
                ...(i === 0
                  ? {}
                  : { route: { from: open, why: 'pull_request', pullRequest, head } }),
              },
            ]),
          ),
        },
      ],
    ]),
  });

  it('goes back to its goto until its rounds are used, and counts them', () => {
    const recipe = pale({ goto: 'implement', maxRounds: 2 });
    assert.equal(recipe.routesTo(open, 'pull_request'), 'implement');
    assert.deepEqual(
      [0, 1, 2].map((rounds) => recipe.rounds(sentBack(rounds), open, 'pull_request')),
      [0, 1, 2],
    );
    assert.deepEqual(
      [0, 1, 2].map((rounds) => recipe.loopBack(sentBack(rounds), open, 'pull_request')),
      ['implement', 'implement', undefined],
    );
    assert.equal(recipe.loopBack(sentBack(0), open, 'failed'), undefined);
  });

  it("names its maxRounds for the pull request's route only (ADR 0226)", () => {
    const recipe = pale({ goto: 'implement', maxRounds: 3 });
    assert.equal(recipe.maxRounds(open, 'pull_request'), 3);
    assert.equal(recipe.maxRounds(open, 'failed'), undefined);
    assert.equal(pale().maxRounds(open, 'pull_request'), undefined);
  });

  it('has no route without it', () => {
    const recipe = pale();
    assert.equal(recipe.routesTo(open, 'pull_request'), undefined);
    assert.equal(recipe.rounds(sentBack(0), open, 'pull_request'), undefined);
    assert.equal(recipe.loopBack(sentBack(0), open, 'pull_request'), undefined);
  });

  it('gives the action three attempts in each round, counted after its latest that succeeded', () => {
    const recipe = pale({ goto: 'implement', maxRounds: 2 });
    const succeeded = { kind: 'succeeded', output: null } as const;
    const failed = { kind: 'failed', retryable: true, reason: 'GitHub is down' } as const;
    const actionWith = (outcomes: readonly StepOutcome[]): Batch => ({
      ...batch({}),
      steps: new Map([
        [
          open,
          {
            id: open,
            inputs: [],
            attempts: new Map(
              outcomes.map((outcome, i): [number, Attempt] => [
                i + 1,
                {
                  phase: 'finished',
                  finishedAt: '2026-10-15T12:00:00.000Z',
                  startedAt: '2026-10-15T12:00:00.000Z',
                  attempt: i + 1,
                  deadlineAt: D,
                  outcome,
                },
              ]),
            ),
          },
        ],
      ]),
    });
    assert.equal(recipe.mayRetry(actionWith([succeeded, failed, failed]), open), true);
    assert.equal(recipe.mayRetry(actionWith([succeeded, failed, failed, failed]), open), false);
  });
});

describe('loadRecipes: a Taster step that names several lenses together (#560, ADR 0220)', () => {
  const taster = brewer('taster', { output: { doc: 'taste.md', schema: 'tasting' } });
  const committer = brewer('cellarman', {
    access: 'write',
    git: { commit: true },
    produces: 'commits',
  });
  const lensFiles = ['correctness', 'security', 'acceptance'].map((name) => ({
    path: `defaults/lenses/diff/${name}.md`,
    text: `Look at ${name}.`,
  }));
  const onFindings = { goto: 'cellarman', maxRounds: 1 };
  const together = brewerStep('taste', 'taster', {
    lenses: ['diff/security', 'diff/correctness'],
    onFindings,
  });
  const tasting = (steps: readonly unknown[], brewers = [committer, taster]): BreweryFiles => ({
    recipes: [
      opened('amber', [brewerStep(undefined, 'cellarman'), ...steps], { testFirst: false }),
    ],
    brewers,
    defaults: { lenses: lensFiles },
  });
  const valid = (files: BreweryFiles) => {
    const result = loadRecipes(files);
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    return result;
  };

  it("gives the step's Taster every lens, in the step's order, as its one input lens", () => {
    const result = valid(tasting([together]));
    const found = result.brewers.find('amber', 'taste');
    assert.deepEqual(found?.brewer.inputs, [
      { name: 'lens', from: 'lens:diff/security,diff/correctness', trusted: false },
    ]);
    assert.deepEqual([...(found?.lenses?.keys() ?? [])], ['diff/security', 'diff/correctness']);
    assert.deepEqual(found?.together, ['diff/security', 'diff/correctness']);
    assert.equal(found?.lens, undefined);
    // Its findings route makes it block on any of them.
    assert.equal(found?.blocking, true);
    // Each lens is in use, so doctor does not report it as unused.
    assert.ok(result.catalog.named.lenses.has('diff/security'));
    assert.ok(result.catalog.named.lenses.has('diff/correctness'));
    assert.ok(!result.catalog.named.lenses.has('diff/acceptance'));
  });

  it('follows the findings route of a lenses step, and blocks on its findings (ADR 0354)', () => {
    const result = valid(tasting([together]));
    assert.equal(result.brewers.find('amber', 'taste')?.blocking, true);
    const amber = result.recipes.find('amber');
    assert.equal(
      amber?.loopBack({ steps: new Map() } as unknown as Batch, 'taste', 'findings'),
      'cellarman',
    );
  });

  it('loads a lenses step as a child of a parallel group, beside a lens step apart', () => {
    const security = brewerStep('security', 'taster', { lens: 'diff/security' });
    const rest = brewerStep('rest', 'taster', { lenses: ['diff/correctness', 'diff/acceptance'] });
    const result = valid(tasting([{ id: 'tasting', parallel: [security, rest], onFindings }]));
    const amber = result.recipes.find('amber');
    assert.deepEqual(amber?.children('tasting'), ['security', 'rest']);
    assert.equal(amber?.group('rest'), 'tasting');
    assert.deepEqual(result.brewers.find('amber', 'rest')?.together, [
      'diff/correctness',
      'diff/acceptance',
    ]);
    assert.equal(result.brewers.find('amber', 'security')?.lens, 'diff/security');
  });

  it('refuses lenses on a brewer that is no Taster, as it refuses a lens', () => {
    const { onFindings: _route, ...unrouted } = together;
    assert.deepEqual(problemsOf(tasting([{ ...unrouted, brewer: 'cellarman' }])), [
      'recipes/amber.jsonc: step "taste" has "lenses", but its brewer "cellarman" is no Taster: a lens step\'s brewer answers with the out doc schema "tasting"',
    ]);
  });

  it('refuses each lens of the list that neither the Brewery nor the defaults have, naming it', () => {
    const unknown = { ...together, lenses: ['diff/sparkle', 'diff/security', 'diff/glitter'] };
    assert.deepEqual(problemsOf(tasting([unknown])), [
      'recipes/amber.jsonc: step "taste" names the lens "diff/sparkle", which neither the Brewery\'s lenses/ nor Foedrum\'s defaults have',
      'recipes/amber.jsonc: step "taste" names the lens "diff/glitter", which neither the Brewery\'s lenses/ nor Foedrum\'s defaults have',
    ]);
  });

  it('refuses a lens of the list from the folder the step does not review', () => {
    const mixed = { ...together, lenses: ['diff/security', 'plan/coverage'] };
    const files = tasting([mixed]);
    const problems = problemsOf({
      ...files,
      defaults: { lenses: [...lensFiles, { path: 'defaults/lenses/plan/coverage.md', text: 'x' }] },
    });
    assert.deepEqual(problems, [
      'recipes/amber.jsonc: step "taste" reviews a diff, since step "cellarman" before it commits, and names the lens "plan/coverage", which reviews a plan: name a lens of lenses/diff/',
    ]);
  });
});

describe('loadRecipes: a step whose answer chooses the recipe (ADR 0232)', () => {
  const innkeeper = brewer('innkeeper', {
    inputs: [{ name: 'recipes', from: 'recipes' }],
    output: { doc: 'mash-in.md', schema: 'recipeChoice' },
  });
  const mashIn = (step: Record<string, unknown> = { chooses: 'recipe' }) =>
    recipe('mash-in', [brewerStep('innkeep', 'innkeeper', step)]);
  const files = (step?: Record<string, unknown>) =>
    brewery({ recipes: [pale, mashIn(step)], brewers: [maltster, brewmaster, innkeeper] });

  it('gives the choices to a step that chooses and to one whose brewer names them, and to no other (ADR 0234)', () => {
    // A recipe choice that names no input, and a brewer that names the recipes without choosing.
    const silent = brewer('innkeeper', { output: { doc: 'mash-in.md', schema: 'recipeChoice' } });
    const planner = brewer('planner', { inputs: [{ name: 'recipes', from: 'recipes' }] });
    const result = loadRecipes(
      brewery({
        recipes: [pale, mashIn(), recipe('plans', [brewerStep(undefined, 'planner')])],
        brewers: [maltster, brewmaster, silent, planner],
      }),
    );
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const offered = (recipe: string, step: string) =>
      result.brewers.find(recipe, step)?.choices?.map(({ name }) => name);
    assert.deepEqual(offered('mash-in', 'innkeep'), ['pale', 'plans']);
    assert.deepEqual(offered('plans', 'planner'), ['pale', 'plans']);
    assert.equal(offered('pale', 'maltster'), undefined);
  });

  it("marks the step, and gives its brewer the Brewery's other recipes to offer, in order", () => {
    const result = loadRecipes(files());
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    assert.equal(result.recipes.find('mash-in')?.choosesRecipe('innkeep'), true);
    assert.equal(result.recipes.find('pale')?.choosesRecipe('plan'), false);
    assert.deepEqual(result.brewers.find('mash-in', 'innkeep')?.choices, [
      {
        name: 'pale',
        type: 'brew',
        description: 'The pale.',
        guidance: {
          chooseWhen: 'An order a test brews',
          notWhen: 'An order no test brews',
          bestUsed: 'In a test',
        },
      },
    ]);
  });

  it('refuses the step without "chooses", whose answer nothing would act on', () => {
    assert.deepEqual(problemsOf(files({})), [
      'recipes/mash-in.jsonc: step "innkeep" has the brewer "innkeeper", which answers with the out doc schema "recipeChoice": give the step "chooses": "recipe"',
    ]);
  });

  it('refuses "chooses" on a step whose brewer does not answer with recipeChoice', () => {
    const files = brewery({
      recipes: [recipe('pale', [brewerStep(undefined, 'maltster', { chooses: 'recipe' })])],
    });
    assert.deepEqual(problemsOf(files), [
      'recipes/pale.jsonc: step "maltster" has "chooses", but its brewer "maltster" does not answer with the out doc schema "recipeChoice"',
    ]);
  });
});

describe('loadRecipes: a step whose answer accepts proposals (ADR 0908a)', () => {
  const cropper = brewer('cropper', { output: { doc: 'crop.md', schema: 'learningList' } });
  const learn = (step: Record<string, unknown> = { chooses: 'proposals' }) =>
    recipe('learn', [{ id: 'crop', brewer: 'cropper', ...step }]);
  const files = (step?: Record<string, unknown>) =>
    brewery({ recipes: [pale, learn(step)], brewers: [maltster, brewmaster, cropper] });

  it('marks the step, and no other, as one whose answer accepts proposals', () => {
    const result = loadRecipes(files());
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    assert.equal(result.recipes.find('learn')?.choosesProposals('crop'), true);
    assert.equal(result.recipes.find('learn')?.choosesRecipe('crop'), false);
    assert.equal(result.recipes.find('pale')?.choosesProposals('plan'), false);
  });

  it("gives its brewer the Brewery's recipes, the names a proposal's recipe is among", () => {
    const result = loadRecipes(files());
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const names = result.brewers.find('learn', 'crop')?.choices?.map(({ name }) => name);
    assert.ok(names?.includes('pale'), JSON.stringify(names));
  });

  it('refuses a learningList step without "chooses", whose answer nothing would act on', () => {
    assert.match(
      problemsOf(files({})).join('\n'),
      /step "crop" has the brewer "cropper", which answers with the out doc schema "learningList": give the step "chooses": "proposals"/,
    );
  });

  it('refuses "chooses": "proposals" on a step whose brewer does not answer with learningList', () => {
    const wrong = brewery({
      recipes: [recipe('pale', [{ id: 'maltster', brewer: 'maltster', chooses: 'proposals' }])],
    });
    assert.match(
      problemsOf(wrong).join('\n'),
      /step "maltster" has "chooses", but its brewer "maltster" does not answer with the out doc schema "learningList"/,
    );
  });

  it('refuses "chooses": "recipe" on a brewer that answers with learningList, saying what to give', () => {
    assert.match(
      problemsOf(files({ chooses: 'recipe' })).join('\n'),
      /give the step "chooses": "proposals"/,
    );
  });
});

describe('loadRecipes: a prove step proves the rules of a list before it is asked (ADR 1192e)', () => {
  const cropper = brewer('cropper', { output: { doc: 'crop.md', schema: 'learningList' } });
  const learn = (steps: readonly unknown[]) =>
    brewery({ recipes: [pale, recipe('learn', steps)], brewers: [maltster, brewmaster, cropper] });
  const crop = { id: 'crop', brewer: 'cropper', chooses: 'proposals' };

  it('loads the step in its line and names it as the prove step of the step whose list it proves', () => {
    const recipes = loaded(loadRecipes(learn([crop, { id: 'prove', prove: 'crop' }])));
    const found = recipes.find('learn');
    assert.ok(found !== undefined);
    assert.deepEqual(found.steps, ['crop', 'prove']);
    assert.equal(found.has('prove'), true);
    assert.equal(found.proveStep('crop'), 'prove');
    assert.equal(found.proveStep('prove'), undefined);
    assert.equal(recipes.find('pale')?.proveStep('plan'), undefined);
  });

  it('refuses a prove step whose step does not choose proposals, naming both', () => {
    const wrong = brewery({
      recipes: [
        recipe('pale', [brewerStep('maltster', 'maltster'), { id: 'prove', prove: 'maltster' }]),
      ],
    });
    assert.match(
      problemsOf(wrong).join('\n'),
      /"prove"[\s\S]*"maltster"[\s\S]*"chooses": "proposals"/,
    );
  });
});

describe('loadRecipes: a step whose answer a person gives is no child of a parallel group', () => {
  const taster = brewer('taster', { output: { doc: 'taste.md', schema: 'tasting' } });
  const committer = brewer('cellarman', {
    access: 'write',
    git: { commit: true },
    produces: 'commits',
  });
  const cropper = brewer('cropper', { output: { doc: 'crop.md', schema: 'learningList' } });
  const innkeeper = brewer('innkeeper', {
    inputs: [{ name: 'recipes', from: 'recipes' }],
    output: { doc: 'mash-in.md', schema: 'recipeChoice' },
  });
  const lenses = ['correctness', 'security'].map((name) => ({
    path: `defaults/lenses/diff/${name}.md`,
    text: `Look at ${name}.`,
  }));
  const security = brewerStep('security', 'taster', { lens: 'diff/security' });
  const crop = brewerStep('crop', 'cropper', { chooses: 'proposals' });
  const innkeep = brewerStep('innkeep', 'innkeeper', { chooses: 'recipe' });
  const onFindings = { goto: 'cellarman', maxRounds: 1 };
  const said = /a step whose answer a person gives cannot be a child of a (parallel )?group/;

  // The step beside a Taster, as a child of a group that sends its findings back to cellarman.
  const inGroup = (child: unknown): BreweryFiles => ({
    recipes: [
      opened(
        'amber',
        [
          brewerStep(undefined, 'cellarman'),
          { id: 'tasting', parallel: [security, child], onFindings },
        ],
        { testFirst: false },
      ),
    ],
    brewers: [committer, taster, cropper, innkeeper],
    defaults: { lenses },
  });
  // The same step on its own in the recipe, beside the other recipe the choice offers.
  const outside = (step: unknown): BreweryFiles => ({
    recipes: [
      pale,
      opened('amber', [brewerStep(undefined, 'cellarman'), step], { testFirst: false }),
    ],
    brewers: [maltster, brewmaster, committer, cropper, innkeeper],
  });
  const refusal = (child: unknown, id: string): string => {
    const problems = problemsOf(inGroup(child));
    assert.equal(problems.length, 1, problems.join('\n'));
    const problem = problems[0] ?? '';
    assert.ok(problem.startsWith(`recipes/amber.jsonc: step "${id}" `), problem);
    return problem;
  };

  it('refuses a step that chooses proposals, saying that a step a person answers is no child of a group', () => {
    assert.match(refusal(crop, 'crop'), said);
  });

  it('refuses a step that chooses the recipe, saying that a step a person answers is no child of a group', () => {
    assert.match(refusal(innkeep, 'innkeep'), said);
  });

  it('loads the step that chooses proposals outside a group', () => {
    const result = loadRecipes(outside(crop));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    assert.equal(result.recipes.find('amber')?.choosesProposals('crop'), true);
  });

  it('loads the step that chooses the recipe outside a group', () => {
    const result = loadRecipes(outside(innkeep));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    assert.equal(result.recipes.find('amber')?.choosesRecipe('innkeep'), true);
  });
});

describe('loadRecipes: a step whose answer is the verdict of a check of a bug report (ADR 1730)', () => {
  const inspector = brewer('inspector', {
    output: { doc: 'verdict.md', schema: 'infectionVerdict' },
  });
  const innkeeper = brewer('innkeeper', {
    inputs: [{ name: 'recipes', from: 'recipes' }],
    output: { doc: 'mash-in.md', schema: 'recipeChoice' },
  });
  const report = (step: Record<string, unknown> = { chooses: 'verdict' }) =>
    recipe('report', [
      { id: 'check', brewer: 'inspector', ...step },
      brewerStep('plan', 'brewmaster'),
    ]);
  const files = (step?: Record<string, unknown>) =>
    brewery({
      recipes: [pale, report(step)],
      brewers: [maltster, brewmaster, inspector, innkeeper],
    });

  it('marks the step, and no other, as one whose answer is a verdict', () => {
    const result = loadRecipes(files());
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const found = result.recipes.find('report');
    assert.equal(found?.choosesVerdict('check'), true);
    assert.equal(found?.choosesVerdict('plan'), false);
    assert.equal(found?.choosesRecipe('check'), false);
    assert.equal(found?.choosesProposals('check'), false);
    assert.equal(result.recipes.find('pale')?.choosesVerdict('plan'), false);
  });

  it('refuses an infectionVerdict step without "chooses", whose answer nothing would act on', () => {
    assert.match(
      problemsOf(files({})).join('\n'),
      /step "check" has the brewer "inspector", which answers with the out doc schema "infectionVerdict": give the step "chooses": "verdict"/,
    );
  });

  it('refuses "chooses": "recipe" on a brewer that answers with infectionVerdict, saying what to give', () => {
    assert.match(
      problemsOf(files({ chooses: 'recipe' })).join('\n'),
      /give the step "chooses": "verdict"/,
    );
  });

  it('refuses "chooses": "verdict" on a step whose brewer does not answer with infectionVerdict', () => {
    const wrong = brewery({
      recipes: [recipe('pale', [{ brewer: 'maltster', chooses: 'verdict' }])],
    });
    assert.match(
      problemsOf(wrong).join('\n'),
      /step "maltster" has "chooses", but its brewer "maltster" does not answer with the out doc schema "infectionVerdict"/,
    );
  });

  it('refuses "chooses": "verdict" on a brewer that answers with recipeChoice, saying what to give', () => {
    const wrong = brewery({
      recipes: [
        pale,
        recipe('mash-in', [{ id: 'innkeep', brewer: 'innkeeper', chooses: 'verdict' }]),
      ],
      brewers: [maltster, brewmaster, innkeeper],
    });
    assert.match(problemsOf(wrong).join('\n'), /give the step "chooses": "recipe"/);
  });

  it('refuses the step as a child of a parallel group, saying that a step a person answers is no child of a group', () => {
    const taster = brewer('taster', { output: { doc: 'taste.md', schema: 'tasting' } });
    const committer = brewer('cellarman', {
      access: 'write',
      git: { commit: true },
      produces: 'commits',
    });
    const lenses = ['correctness', 'security'].map((name) => ({
      path: `defaults/lenses/diff/${name}.md`,
      text: `Look at ${name}.`,
    }));
    const problems = problemsOf({
      recipes: [
        opened(
          'amber',
          [
            brewerStep(undefined, 'cellarman'),
            {
              id: 'tasting',
              parallel: [
                brewerStep('security', 'taster', { lens: 'diff/security' }),
                { id: 'check', brewer: 'inspector', chooses: 'verdict' },
              ],
              onFindings: { goto: 'cellarman', maxRounds: 1 },
            },
          ],
          { testFirst: false },
        ),
      ],
      brewers: [committer, taster, inspector],
      defaults: { lenses },
    });
    assert.match(
      problems.join('\n'),
      /step "check" .*a step whose answer a person gives cannot be a child of a (parallel )?group/,
    );
  });
});

describe("loadRecipes: a check that reads a survey's test map (ADR 0298)", () => {
  const committing = { access: 'write', tree: 'task', git: { commit: true }, produces: 'commits' };
  const surveyor = brewer('surveyor', {
    ...committing,
    output: { doc: 'survey.md', schema: 'survey' },
  });
  // A survey that commits the test map only, as the default Maltster does.
  const mapOnly = brewer('surveyor', {
    ...committing,
    output: { doc: 'survey.md', schema: 'survey' },
    guards: ['testMapOnly'],
  });
  const cellarman = brewer('cellarman', committing);
  const files = (check: CheckRef, fields: { onFail?: { goto: string; maxRounds: number } } = {}) =>
    brewery({
      recipes: [
        opened(
          'stout',
          [
            brewerStep('survey', 'surveyor'),
            checkStep('survey-check', check, { of: 'survey', ...fields }),
            brewerStep('gauge', 'cellarman'),
            checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
          ],
          { testFirst: true },
        ),
      ],
      brewers: [mapOnly, cellarman],
    });

  it('gives a survey check whose onFail goes to another step no round back to its survey: regression test', () => {
    const result = loadRecipes(
      brewery({
        recipes: [
          opened(
            'stout',
            [
              brewerStep('warm', 'cellarman'),
              brewerStep('survey', 'surveyor'),
              checkStep('survey-check', 'test', {
                of: 'survey',
                onFail: { goto: 'warm', maxRounds: 2 },
              }),
            ],
            { testFirst: false },
          ),
        ],
        brewers: [mapOnly, cellarman],
      }),
    );
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    assert.deepEqual(result.checks.surveys?.('stout', 'survey-check'), {
      of: 'survey',
      maxRounds: 0,
    });
  });

  it("loads a survey's check, the rounds of its route back to the survey its own, and no red proof", () => {
    const result = loadRecipes(files('test', { onFail: { goto: 'survey', maxRounds: 1 } }));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    assert.deepEqual(result.checks.surveys?.('stout', 'survey-check'), {
      of: 'survey',
      maxRounds: 1,
    });
    assert.deepEqual(result.checks.surveyCheck?.('stout'), { id: 'survey-check', of: 'survey' });
    assert.equal(result.checks.proves('stout', 'survey-check'), undefined);
    // The survey commits the test map only: the red proof still proves the Gauger's tests.
    assert.deepEqual(result.checks.redProof('stout'), { id: 'red', of: 'gauge' });
  });

  it('refuses a passing check whose of names a step whose brewer answers with no survey', () => {
    const refused = brewery({
      ...files('test'),
      brewers: [brewer('surveyor', committing), cellarman],
    });
    assert.ok(
      problemsOf(refused).includes(
        'recipes/stout.jsonc: step "survey-check" reads the test map of step "survey", which is no earlier step whose brewer answers with the out doc schema "survey"',
      ),
      problemsOf(refused).join('\n'),
    );
  });

  it('counts a survey whose brewer lacks testMapOnly as a step that commits before the red proof', () => {
    const unguarded = brewery({
      ...files('test'),
      brewers: [surveyor, cellarman],
    });
    assert.ok(
      problemsOf(unguarded).includes(
        'recipes/stout.jsonc: it is a test-first recipe without a red proof: add a check step with "expect": "fail" whose "of" names the step that commits the failing tests, or set testFirst: false',
      ),
      problemsOf(unguarded).join('\n'),
    );
  });

  it("refuses a survey's check that runs no test check", () => {
    assert.deepEqual(problemsOf(files('lint')), [
      'recipes/stout.jsonc: step "survey-check" reads the test map of survey "survey" against one run, so its checks must include "test"',
    ]);
  });
});

describe("loadRecipes: a Taster's findings always have a route, onFindings (ADR 0354)", () => {
  const taster = brewer('taster', { output: { doc: 'taste.md', schema: 'tasting' } });
  const committer = brewer('cellarman', {
    access: 'write',
    git: { commit: true },
    produces: 'commits',
  });
  const lenses = ['correctness', 'security'].map((name) => ({
    path: `defaults/lenses/diff/${name}.md`,
    text: `Look at ${name}.`,
  }));
  const correctness = brewerStep('correctness', 'taster', { lens: 'diff/correctness' });
  const security = brewerStep('security', 'taster', { lens: 'diff/security' });
  const back = { goto: 'cellarman', maxRounds: 2 };
  const amber = (steps: readonly unknown[], brewers = [committer, taster]): BreweryFiles => ({
    recipes: [
      opened('amber', [brewerStep(undefined, 'cellarman'), ...steps], { testFirst: false }),
    ],
    brewers,
    defaults: { lenses },
  });
  const group = (fields = {}) => ({
    id: 'tasting',
    parallel: [correctness, security],
    onFindings: back,
    ...fields,
  });

  it('refuses a group of Tasters without onFindings, naming the fix', () => {
    assert.deepEqual(problemsOf(amber([{ id: 'tasting', parallel: [correctness, security] }])), [
      'recipes/amber.jsonc: step "tasting" is a parallel group of Tasters without "onFindings": add "onFindings": { "goto": <a step before the group>, "maxRounds": 2 }, where their findings send the batch back',
    ]);
  });

  it("refuses a Taster's step on its own without onFindings, naming the fix", () => {
    assert.deepEqual(problemsOf(amber([security])), [
      'recipes/amber.jsonc: step "security" is a Taster\'s step without "onFindings": add "onFindings": { "goto": <a step before it>, "maxRounds": 2 }, where its findings send the batch back',
    ]);
  });

  it('refuses blocking on a Taster in a group, whose findings go back along the group', () => {
    const blocking = { ...correctness, blocking: true };
    assert.deepEqual(problemsOf(amber([group({ parallel: [blocking, security] })])), [
      'recipes/amber.jsonc: step "correctness" has "blocking": a Taster\'s findings always go back, along "onFindings" on its parallel group',
    ]);
  });

  it("refuses onBlocked on a Taster's step on its own, naming onFindings", () => {
    const routed = { ...security, onBlocked: { findings: back } };
    assert.deepEqual(problemsOf(amber([routed])), [
      'recipes/amber.jsonc: step "security" has "onBlocked": a Taster\'s findings go back along "onFindings" on its step',
    ]);
  });

  it("refuses onFindings on a child of a group, which is the group's", () => {
    const child = { ...security, onFindings: back };
    assert.deepEqual(problemsOf(amber([group({ parallel: [correctness, child] })])), [
      'recipes/amber.jsonc: step "security" in the parallel group "tasting" has "onFindings": put it on the group, whose children share its rounds',
    ]);
  });

  it('refuses onFindings on a brewer that is no Taster', () => {
    const scribe = brewer('scribe');
    const notes = brewerStep('notes', 'scribe', { onFindings: back });
    assert.deepEqual(problemsOf(amber([notes], [committer, taster, scribe])), [
      'recipes/amber.jsonc: step "notes" has "onFindings", but its brewer "scribe" is no Taster: only a Taster\'s findings take that route',
    ]);
  });

  it("refuses a group's onFindings that goes forward, past the group", () => {
    const steps = [
      group({ onFindings: { goto: 'polish', maxRounds: 1 } }),
      brewerStep('polish', 'cellarman'),
    ];
    assert.deepEqual(problemsOf(amber(steps)), [
      'recipes/amber.jsonc: ✖ A route goes back to an earlier step at the same level or in an enclosing loop → at steps[1].onFindings.goto',
    ]);
  });

  it("refuses a group's onFindings that goes back to another group, which no attempt runs: regression test", () => {
    const steps = [
      { id: 'first', parallel: [correctness], onFindings: back },
      { id: 'second', parallel: [security], onFindings: { goto: 'first', maxRounds: 1 } },
    ];
    assert.deepEqual(problemsOf(amber(steps)), [
      'recipes/amber.jsonc: step "second" routes back to the parallel group "first": route to one of the steps before it',
    ]);
  });

  it('counts no round a step outside the group sent back to the same step: regression test', () => {
    const solo = brewerStep('solo', 'taster', { lens: 'diff/correctness', onFindings: back });
    const found = loaded(loadRecipes(amber([solo, group()]))).find('amber');
    assert.ok(found !== undefined);
    const attempts = new Map<number, Attempt>(
      ['', 'solo', 'solo', 'security'].map((from, i): [number, Attempt] => [
        i + 1,
        {
          phase: 'finished',
          finishedAt: '2026-10-15T12:00:00.000Z',
          startedAt: '2026-10-15T12:00:00.000Z',
          attempt: i + 1,
          deadlineAt: D,
          outcome: { kind: 'succeeded', output: null },
          ...(from === '' ? {} : { route: { from, why: 'findings' } }),
        },
      ]),
    );
    const routed: Batch = {
      ...batch({}),
      steps: new Map([['cellarman', { id: 'cellarman', inputs: [], attempts }]]),
    };
    assert.equal(found.rounds(routed, 'correctness', 'findings'), 1);
    assert.equal(found.rounds(routed, 'solo', 'findings'), 2);
  });

  it("gives every child of a group the group's route, blocking on its findings", () => {
    const result = loadRecipes(amber([group()]));
    const found = loaded(result).find('amber');
    assert.ok(found !== undefined);
    assert.equal(found.routesTo('security', 'findings'), 'cellarman');
    assert.equal(found.maxRounds('correctness', 'findings'), 2);
    assert.ok(result.valid);
    assert.equal(result.brewers.find('amber', 'security')?.blocking, true);
  });

  it("routes a Taster's step on its own along its onFindings", () => {
    const result = loadRecipes(amber([{ ...security, onFindings: back }]));
    assert.equal(loaded(result).find('amber')?.routesTo('security', 'findings'), 'cellarman');
    assert.ok(result.valid);
    assert.equal(result.brewers.find('amber', 'security')?.blocking, true);
  });

  it("shares a group's rounds among its children, whichever child sent the batch back", () => {
    const found = loaded(loadRecipes(amber([group()]))).find('amber');
    assert.ok(found !== undefined);
    const attempt = (n: number, from: string): [number, Attempt] => [
      n,
      {
        phase: 'finished',
        finishedAt: '2026-10-15T12:00:00.000Z',
        startedAt: '2026-10-15T12:00:00.000Z',
        attempt: n,
        deadlineAt: D,
        outcome: { kind: 'succeeded', output: null },
        ...(from === '' ? {} : { route: { from, why: 'findings' } }),
      },
    ];
    const routed = (...froms: string[]): Batch => ({
      ...batch({}),
      steps: new Map([
        [
          'cellarman',
          {
            id: 'cellarman',
            inputs: [],
            attempts: new Map(froms.map((from, i) => attempt(i + 1, from))),
          },
        ],
      ]),
    });
    // A round from correctness, as an older log records it, is security's too.
    assert.equal(found.rounds(routed('', 'correctness'), 'security', 'findings'), 1);
    assert.equal(found.loopBack(routed('', 'correctness'), 'security', 'findings'), 'cellarman');
    const both = routed('', 'correctness', 'security');
    assert.equal(found.rounds(both, 'correctness', 'findings'), 2);
    assert.equal(found.loopBack(both, 'correctness', 'findings'), undefined);
  });

  it('loads everyRound on a child of a group with onFindings, which runs again every round (ADR 0357)', () => {
    const always = { ...correctness, everyRound: true };
    const result = loadRecipes(amber([group({ parallel: [always, security] })]));
    const found = loaded(result).find('amber');
    assert.ok(result.valid);
    assert.equal(found?.everyRound('correctness'), true);
    assert.equal(found?.everyRound('security'), false);
  });

  it('loads everyRound false as everyRound left out (ADR 0357)', () => {
    const never = { ...correctness, everyRound: false };
    const result = loadRecipes(amber([group({ parallel: [never, security] })]));
    assert.ok(result.valid);
    assert.equal(loaded(result).find('amber')?.everyRound('correctness'), false);
  });

  it("refuses everyRound on a Taster's step on its own, naming the fix (ADR 0357)", () => {
    const alone = { ...security, onFindings: back, everyRound: true };
    assert.deepEqual(problemsOf(amber([alone])), [
      'recipes/amber.jsonc: step "security" has "everyRound", but is in no parallel group: a Taster\'s step on its own runs again after every round back; take "everyRound" off',
    ]);
  });

  it('refuses everyRound on a brewer that is no Taster, naming the fix (ADR 0357)', () => {
    const scribe = brewer('scribe');
    const notes = brewerStep('notes', 'scribe', { everyRound: true });
    assert.deepEqual(problemsOf(amber([notes], [committer, taster, scribe])), [
      'recipes/amber.jsonc: step "notes" has "everyRound", but its brewer "scribe" is no Taster: only a Taster\'s step in a parallel group with "onFindings" runs again every round; take "everyRound" off',
    ]);
  });
});

describe('loadRecipes: a group of Stocktakers reads through diff/ lenses and has no route (ADR 0143)', () => {
  const stocktaker = brewer('stocktaker', { output: { doc: 'stock.md', schema: 'stocktaking' } });
  const sceptic = brewer('sceptic', {
    output: { doc: 'refute.md', schema: 'refutation' },
    inputs: [
      { name: 'security', from: 'step:security' },
      { name: 'necessity', from: 'step:necessity' },
    ],
  });
  const taster = brewer('taster', { output: { doc: 'taste.md', schema: 'tasting' } });
  const committer = brewer('cellarman', {
    access: 'write',
    git: { commit: true },
    produces: 'commits',
  });
  const lenses = ['necessity', 'security'].map((name) => ({
    path: `defaults/lenses/diff/${name}.md`,
    text: `Look for ${name}.`,
  }));
  const security = brewerStep('security', 'stocktaker', { lens: 'diff/security' });
  const necessity = brewerStep('necessity', 'stocktaker', { lens: 'diff/necessity' });
  const group = (fields = {}) => ({
    id: 'stocktaking',
    parallel: [security, necessity],
    ...fields,
  });
  const refute = brewerStep('refute', 'sceptic');
  const scribe = brewer('scribe');
  const brewers = [committer, stocktaker, sceptic, taster, scribe];
  const amber = (steps: readonly unknown[], files: Partial<BreweryFiles> = {}): BreweryFiles => ({
    recipes: [recipe('amber', steps, { testFirst: false })],
    brewers,
    defaults: { lenses },
    ...files,
  });
  // A recipe whose step commits ends in its pull request.
  const opening = (steps: readonly unknown[], files: Partial<BreweryFiles> = {}): BreweryFiles =>
    amber([], { recipes: [opened('amber', steps, { testFirst: false })], ...files });
  const toCellarman = { goto: 'cellarman', maxRounds: 1 };
  const valid = (files: BreweryFiles) => {
    const result = loadRecipes(files);
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    return result;
  };
  const found = (files: BreweryFiles) => {
    const result = valid(files);
    const recipeOf = result.recipes.find('amber');
    assert.ok(recipeOf !== undefined);
    return { result, recipeOf };
  };

  it('loads a group of Stocktakers with no onFindings, its children standing in its place', () => {
    const { recipeOf } = found(amber([group(), refute]));
    assert.deepEqual(recipeOf.steps, ['security', 'necessity', 'refute']);
    assert.deepEqual(recipeOf.children('stocktaking'), ['security', 'necessity']);
    assert.equal(recipeOf.group('necessity'), 'stocktaking');
  });

  it("gives a Stocktaker's findings no route: nothing goes back, and no step blocks on them", () => {
    const { result, recipeOf } = found(amber([group(), refute]));
    for (const id of ['security', 'necessity']) {
      assert.equal(recipeOf.routesTo(id, 'findings'), undefined, id);
      assert.equal(recipeOf.loopBack(batch({}), id, 'findings'), undefined, id);
      assert.notEqual(result.brewers.find('amber', id)?.blocking, true, id);
    }
  });

  it('ends the run: the sceptic follows the group, and the recipe is done after the sceptic', () => {
    const { recipeOf } = found(amber([group(), refute]));
    assert.deepEqual(recipeOf.after(batch({}), 'stocktaking'), { kind: 'step', stepId: 'refute' });
    assert.deepEqual(recipeOf.after(batch({ security: 1, necessity: 1, refute: 1 }), 'refute'), {
      kind: 'done',
      pullRequests: [],
    });
  });

  it('ends the run when the group is the last step, with nothing to follow it', () => {
    const { recipeOf } = found(amber([group()]));
    assert.deepEqual(recipeOf.after(batch({}), 'stocktaking'), { kind: 'done', pullRequests: [] });
  });

  it('gives each Stocktaker its diff/ lens as the input lens, with its text and path', () => {
    const { result } = found(amber([group(), refute]));
    const step = result.brewers.find('amber', 'security');
    assert.deepEqual(step?.brewer.inputs, [
      { name: 'lens', from: 'lens:diff/security', trusted: false },
    ]);
    assert.equal(step?.lens, 'diff/security');
    assert.deepEqual(step?.lenses?.get('diff/security'), {
      name: 'diff/security',
      path: 'defaults/lenses/diff/security.md',
      text: 'Look for security.',
    });
    assert.deepEqual(
      [...(result.brewers.find('amber', 'necessity')?.lenses?.keys() ?? [])],
      ['diff/necessity'],
    );
    // Both lenses are in use, so doctor does not report them as unused.
    assert.ok(result.catalog.named.lenses.has('diff/security'));
    assert.ok(result.catalog.named.lenses.has('diff/necessity'));
  });

  it("reads a Stocktaker's lens from the Brewery's lenses/diff/ before the default of the same name", () => {
    const own = { path: 'lenses/diff/security.md', text: 'Our security.' };
    const { result } = found(amber([group(), refute], { lenses: [own] }));
    assert.deepEqual(result.brewers.find('amber', 'security')?.lenses?.get('diff/security'), {
      name: 'diff/security',
      path: 'lenses/diff/security.md',
      text: 'Our security.',
    });
    // The other default stays, and the one the Brewery replaced is not reported as one in use.
    assert.deepEqual(result.valid && result.defaults, ['defaults/lenses/diff/necessity.md']);
  });

  it('replaces only the default of the same folder: a plan/ lens of the name keeps its default', () => {
    const own = { path: 'lenses/diff/security.md', text: 'Our security.' };
    const result = valid({
      ...amber([group(), refute], { lenses: [own] }),
      defaults: {
        lenses: [...lenses, { path: 'defaults/lenses/plan/security.md', text: 'The plan.' }],
      },
    });
    assert.deepEqual(result.defaults, [
      'defaults/lenses/diff/necessity.md',
      'defaults/lenses/plan/security.md',
    ]);
  });

  it("loads a Stocktaker's step on its own with no onFindings", () => {
    const { result, recipeOf } = found(amber([security, refute]));
    assert.equal(recipeOf.routesTo('security', 'findings'), undefined);
    assert.equal(result.brewers.find('amber', 'security')?.lens, 'diff/security');
  });

  it('loads a group of Stocktakers after a step that commits, with the diff/ lenses of a change', () => {
    const { recipeOf } = found(opening([brewerStep(undefined, 'cellarman'), group(), refute]));
    assert.deepEqual(recipeOf.steps, [
      'cellarman',
      'security',
      'necessity',
      'refute',
      'open-pull-request',
    ]);
  });

  it('loads a group of Stocktakers where no step before it commits, though diff/ lenses review a diff', () => {
    const { recipeOf } = found(amber([brewerStep(undefined, 'scribe'), group(), refute]));
    assert.deepEqual(recipeOf.steps, ['scribe', 'security', 'necessity', 'refute']);
  });

  it('refuses a Taster where no step before it commits and its lens is a diff/ one, which a Stocktaker loads with', () => {
    const tasting = brewerStep('taste', 'taster', { lens: 'diff/security' });
    const problems = problemsOf(amber([brewerStep(undefined, 'scribe'), tasting]));
    assert.ok(
      problems.includes(
        'recipes/amber.jsonc: step "taste" reviews a plan, since no step before it commits, and names the lens "diff/security", which reviews a diff: name a lens of lenses/plan/',
      ),
      problems.join('\n'),
    );
  });

  it('refuses a diff/ lens that neither the Brewery nor the defaults have, naming the lens', () => {
    const ghost = brewerStep('ghost', 'stocktaker', { lens: 'diff/ghost' });
    assert.deepEqual(problemsOf(amber([group({ parallel: [security, ghost] }), refute])), [
      'recipes/amber.jsonc: step "ghost" names the lens "diff/ghost", which neither the Brewery\'s lenses/ nor Foedrum\'s defaults have',
    ]);
  });

  it('refuses a group of Stocktakers and a Taster with no onFindings, for the Taster, once', () => {
    const tasting = brewerStep('taste', 'taster', { lens: 'diff/security' });
    const files = opening([
      brewerStep(undefined, 'cellarman'),
      group({ parallel: [security, tasting] }),
    ]);
    assert.deepEqual(problemsOf(files), [
      'recipes/amber.jsonc: step "stocktaking" is a parallel group of Tasters without "onFindings": add "onFindings": { "goto": <a step before the group>, "maxRounds": 2 }, where their findings send the batch back',
    ]);
  });

  it('refuses a child of a group that is neither a Taster nor a Stocktaker', () => {
    const files = amber([group({ parallel: [security, brewerStep('notes', 'scribe')] })]);
    assert.deepEqual(problemsOf(files), [
      'recipes/amber.jsonc: step "notes" in the parallel group "stocktaking" has the brewer "scribe", which is no Taster: a parallel group runs Tasters\' lens steps',
    ]);
  });

  it('refuses a Stocktaker that is interactive, as any child of a group', () => {
    const asking = { ...necessity, interactive: true, prompt: 'Talk it through.' };
    const problems = problemsOf(amber([group({ parallel: [security, asking] }), refute]));
    assert.ok(
      problems.some((line) =>
        line.startsWith(
          'recipes/amber.jsonc: step "necessity" in the parallel group "stocktaking" is interactive',
        ),
      ),
      problems.join('\n'),
    );
  });

  // Regression tests: what the Taster's steps and groups do stays as it is.
  it("still loads a Taster's group with a diff/ lens and onFindings, and gives its children the route: regression test", () => {
    const tasting = brewerStep('taste', 'taster', { lens: 'diff/security' });
    const { result, recipeOf } = found(
      opening([
        brewerStep(undefined, 'cellarman'),
        { id: 'tasting', parallel: [tasting], onFindings: toCellarman },
      ]),
    );
    assert.equal(recipeOf.routesTo('taste', 'findings'), 'cellarman');
    assert.equal(result.brewers.find('amber', 'taste')?.blocking, true);
  });
});
