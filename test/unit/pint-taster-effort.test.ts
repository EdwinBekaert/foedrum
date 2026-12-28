// Pint's correctness and acceptance Tasters run at high effort and its security Taster at medium,
// all three without the default Taster's read of the instruction file; design conformance asks for
// the rules through its lens.
// A step's effort overrides its brewer's as its model does. Planned with
// createAttemptPlans.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  type BreweryFiles,
  type LoadedRecipes,
  loadRecipes,
} from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Agent } from '../../src/schemas/models.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { CLAUDE_EFFORTS, claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const valid = (result: LoadedRecipes) => {
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

/** Pint's two Tasters that run at high effort. */
const HIGH = new Set(['pint/correctness', 'pint/acceptance']);

describe("the default recipes' Taster steps (#935)", () => {
  it("every Taster step of the default recipes but pint's correctness and acceptance runs at moderate effort", () => {
    const { recipes, brewers } = valid(loadRecipes(noFiles));
    const others: string[] = [];
    for (const name of ['pint', 'mash', 'deep-mash', 'mash-in']) {
      for (const stepId of recipes.find(name)?.steps ?? []) {
        const found = brewers.find(name, stepId);
        if (found?.brewer.output.schema !== 'tasting') continue;
        if (HIGH.has(`${name}/${stepId}`)) continue;
        others.push(`${name}/${stepId}`);
        assert.equal(found.brewer.effort, 'moderate', `${name}/${stepId}`);
      }
    }
    // The plan Tasters of mash and deep-mash, and pint's other two, are among them.
    assert.ok(others.includes('pint/security'), others.join(', '));
    assert.ok(others.includes('pint/design-conformance'), others.join(', '));
    assert.ok(others.includes('mash/coverage'), others.join(', '));
    assert.ok(others.includes('deep-mash/security'), others.join(', '));
  });
});

/** The text only the design-conformance lens writes into a Taster's prompt. */
const FIRST_READ = /Your first tool call reads the repository's instruction file/;
/** The read of the instruction file in any case, which pint's Tasters but design conformance lack. */
const TASTER_READ = /your first tool call reads the repository's instruction file/i;

/** Batch 12-1 brewing `recipe` with `stepId`'s first attempt started in its worktree. */
const eventsOf = (recipe: string, stepId: string): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: 1 };
  const path = join('/work', `${stepId}-1`);
  return [
    eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: '2026-11-08T13:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: '12-1', recipe, reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-11-08T13:00:00.000Z' }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      session: { id: '0f8fad5b-d9cb-469f-a165-70867728950e', agent: 'claude_sub', worktree: path },
      worktree: {
        repo: 'acme/api',
        path,
        branch: `foedrum/12-1/${stepId}/1`,
        commit: 'c'.repeat(40),
      },
    }),
  ];
};

const MODELS: Agent = claudeModels({
  standard: 'claude-sonnet-5-5',
  strong: 'claude-opus-5-5',
});

/** The prompt and the `claude` call of `stepId`'s first attempt in `recipe`, as an attempt plans them. */
const planOf = async (
  stepId: string,
  { files = noFiles, recipe = 'pint', models = MODELS } = {},
): Promise<{ prompt: string; call: { model: string; effort: string } }> => {
  const plans = createAttemptPlans({
    state: () => fold(eventsOf(recipe, stepId)),
    brewers: valid(loadRecipes(files)).brewers,
    models,
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag to status.',
    orderComments: async () => [],
    git: async (_cwd, args) => ({
      code: 0,
      stdout: args[0] === 'log' ? 'f00dfee Add a --json flag\n' : 'diff --git a/x b/x\n',
      stderr: '',
    }),
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    // Sixteen bytes, written as a repeated run so no hexadecimal literal of key length stands here.
    random: () => Buffer.from('0123456789abcdef'.repeat(2), 'hex'),
  });
  const ref = { batchId: '12-1', stepId, attempt: 1 };
  const { prompt, call } = await plans.plan({ ref, limits: plans.limits(ref) });
  return { prompt, call };
};

describe("pint's Tasters' efforts, without the Taster's read of the rules", () => {
  it("a pint brew's correctness and acceptance sessions start at high effort and security's at medium, none told to read the instruction file first; design conformance's still is", async () => {
    for (const [stepId, effort] of [
      ['correctness', 'high'],
      ['acceptance', 'high'],
      ['security', 'medium'],
    ] as const) {
      const { prompt, call } = await planOf(stepId);
      assert.equal(call.effort, effort, stepId);
      assert.equal(call.model, 'claude-sonnet-5-5', stepId);
      assert.doesNotMatch(prompt, TASTER_READ, stepId);
      assert.doesNotMatch(
        prompt,
        /read the instruction file at the root of your working directory/,
      );
    }
    const { prompt, call } = await planOf('design-conformance');
    assert.equal(call.effort, 'medium');
    assert.match(prompt, FIRST_READ);
  });

  it("a step's effort overrides its brewer's on that step alone", async () => {
    const files: BreweryFiles = {
      ...noFiles,
      recipes: [
        {
          path: 'recipes/amber.jsonc',
          text: recipeText(
            'amber',
            [
              brewerStep('implement', 'cellarman'),
              brewerStep('deep', 'taster', {
                lens: 'diff/correctness',
                effort: 'full',
                onFindings: { goto: 'implement', maxRounds: 1 },
              }),
              brewerStep('plain', 'taster', {
                lens: 'diff/correctness',
                onFindings: { goto: 'implement', maxRounds: 1 },
              }),
              { action: 'openPullRequest' },
            ],
            { testFirst: false },
          ),
        },
      ],
    };
    assert.equal((await planOf('deep', { files, recipe: 'amber' })).call.effort, 'xhigh');
    assert.equal((await planOf('plain', { files, recipe: 'amber' })).call.effort, 'medium');
  });

  it("refuses a step's effort that is not a brewer's effort: regression test", () => {
    const files = (effort: string): BreweryFiles => ({
      ...noFiles,
      recipes: [
        {
          path: 'recipes/amber.jsonc',
          text: recipeText(
            'amber',
            [
              brewerStep('implement', 'cellarman'),
              // The effort is any string, so it goes on top of the step the helper builds.
              {
                ...brewerStep('deep', 'taster', {
                  lens: 'diff/correctness',
                  onFindings: { goto: 'implement', maxRounds: 1 },
                }),
                effort,
              },
              { action: 'openPullRequest' },
            ],
            { testFirst: false },
          ),
        },
      ],
    });
    const refused = loadRecipes(files('ultra'));
    assert.equal(refused.valid, false);
    assert.match(
      refused.valid ? '' : refused.problems.join('\n'),
      /recipes\/amber\.jsonc: .* at steps\[1\]/,
    );
    assert.ok(loadRecipes(files('larger')).valid);
  });

  it("a Brewery's models.jsonc that maps larger to xhigh starts a larger step at --effort xhigh (ADR 0397)", async () => {
    const models: Agent = { ...MODELS, efforts: { ...CLAUDE_EFFORTS, larger: 'xhigh' } };
    const files: BreweryFiles = {
      ...noFiles,
      recipes: [
        {
          path: 'recipes/amber.jsonc',
          text: recipeText(
            'amber',
            [
              brewerStep('implement', 'cellarman'),
              ...(['larger', 'moderate'] as const).map((effort) =>
                brewerStep(effort, 'taster', {
                  lens: 'diff/correctness',
                  effort,
                  onFindings: { goto: 'implement', maxRounds: 1 },
                }),
              ),
              { action: 'openPullRequest' },
            ],
            { testFirst: false },
          ),
        },
      ],
    };
    const amber = { files, recipe: 'amber', models };
    assert.equal((await planOf('larger', amber)).call.effort, 'xhigh');
    assert.equal((await planOf('moderate', amber)).call.effort, 'medium');
  });
});
