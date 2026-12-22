// The default security stocktake recipe (#1987): the Watchman drafts the threat model, a group of
// five hunters reads the code through the security lens, each for its own attack classes and gated
// by its own field of the threat model, then one sceptic, the report and the walk-through
// (docs/design/recipes/defaults.md). These pin the recipe's shape, its grouping of the lens's
// classes and what the sceptic is given; no test can show a model finds a bug.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { AttemptStart } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { finishedAttempt } from '../helpers/finished-attempt.ts';
import { BATCH, filedIn, madeBy, SECURITY, takeStock } from '../helpers/security-stocktake.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { blocksOf, type Docs, inputsNamed, promptOf } from '../helpers/stocktake-prompts.ts';

// A Brewery with no files of its own: only Foedrum's defaults load.
const loaded = () => {
  const result = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

const recipeOf = () =>
  loaded().recipes.find(SECURITY) ?? assert.fail(`the defaults hold no recipe ${SECURITY}`);

const brewerOf = (stepId: string) =>
  loaded().brewers.find(SECURITY, stepId) ?? assert.fail(`step ${stepId} has no brewer`);

/** The shipped grouping of the security lens's classes, in the recipe's order. */
const GROUPING: Record<string, readonly string[]> = {
  commands: ['Command execution', 'Prompt injection', 'Unsafe deserialization', 'Validation'],
  paths: ['Paths', 'Races an attacker can reach', 'Resource exhaustion from untrusted input'],
  secrets: ['Secrets', 'Data exposure', 'Model or person text on its way out'],
  'supply-chain': ['Supply chain', 'Injection into GitHub Actions workflows'],
  web: [
    'Access control',
    'Server-side request forgery',
    'Cross-site scripting',
    'Cross-site request forgery',
  ],
};
const HUNTERS = Object.keys(GROUPING);
const CLASSES = Object.values(GROUPING).flat();

/** The bold headings under `## Look for` in the shipped security lens. */
const lensHeadings = (): string[] => {
  const text = readFileSync(join(FOEDRUM_DEFAULTS, 'lenses', 'diff', 'security.md'), 'utf8');
  const section = text.split(/^## /m).find((part) => part.startsWith('Look for')) ?? '';
  return [...section.matchAll(/^\*\*(.+?)\.\*\*/gm)].map((match) => match[1] ?? '');
};

const done = { status: 'done', summary: 'Done', assumptions: [] };

/** Every threat-model field is yes, each hunter finds one thing and the sceptic refutes none. */
const answer = ({ ref: { stepId } }: AttemptStart): Ending => {
  const succeeded = (more: object): Ending => ({
    kind: 'succeeded',
    output: { ...done, ...more },
  });
  if (stepId === 'threat-model') {
    return succeeded({ fields: Object.fromEntries(HUNTERS.map((id) => [id, true])) });
  }
  if (stepId === 'refute') {
    const findings = HUNTERS.map((id) => ({
      ...madeBy(id),
      refuted: false,
      reason: 'nothing rules it out',
    }));
    return succeeded({ findings });
  }
  return succeeded({ findings: [madeBy(stepId)] });
};

describe('the default security stocktake recipe (#1987)', () => {
  it('is a recipe of type brew: the Watchman, the group stocktaking of five hunters, the sceptic, the report and the walk-through', () => {
    const recipe = recipeOf();
    assert.equal(recipe.type, 'brew');
    assert.deepEqual(recipe.steps, [
      'threat-model',
      ...HUNTERS,
      'refute',
      'report',
      'walk-through',
    ]);
    assert.deepEqual(recipe.children('stocktaking'), HUNTERS);
    assert.equal(brewerOf('threat-model').brewer.name, 'watchman');
    assert.equal(brewerOf('refute').brewer.name, 'stocktaker-refute');
    assert.equal(recipe.action('report'), 'writeReport');
  });

  it('runs each hunter step with the hunter brewer through diff/security', () => {
    for (const id of HUNTERS) {
      const step = brewerOf(id);
      assert.equal(step.brewer.name, 'stocktaker-hunter', id);
      assert.equal(step.lens, 'diff/security', id);
    }
  });

  it('gates each hunter by its own field of the threat model', () => {
    const recipe = recipeOf();
    const fields = Object.fromEntries(HUNTERS.map((id) => [id, false]));
    const batch = fold([
      eventBuilders['batch.ordered']({ batchId: BATCH, order: { issue: 12 } }),
      recipeChosenBy.label({ batchId: BATCH, recipe: SECURITY, reason: 'label' }),
      ...finishedAttempt(BATCH, 'threat-model', 1, {
        outcome: { kind: 'succeeded', output: { ...done, fields } },
      }),
    ]).batches.get(BATCH);
    assert.ok(batch !== undefined);
    assert.deepEqual(
      HUNTERS.map((id) => recipe.skip(batch, id)),
      HUNTERS.map((id) => `threat-model.${id}`),
    );
  });

  it("gives the steps that read the repository's rules every file's, as the stocktake does", () => {
    for (const id of [...HUNTERS, 'refute', 'walk-through']) {
      const step = brewerOf(id);
      assert.equal(step.brewer.houseYeast, 'everywhere', id);
      assert.match(step.instructions, /\{houseYeast\}/, id);
    }
  });

  it('walks the findings through in the interactive walk-through after the report', () => {
    assert.equal(recipeOf().interactive('walk-through'), true);
    assert.equal(brewerOf('walk-through').brewer.name, 'stocktaker-walkthrough');
  });

  it('is never offered to the Innkeeper as a recipe to brew an order, a person labels it', () => {
    assert.ok(recipeOf().steps.length > 0);
    const offered = loaded()
      .brewers.find('mash-in', 'innkeep')
      ?.choices?.map(({ name }) => name);
    assert.ok(offered !== undefined && !offered.includes(SECURITY), String(offered));
  });
});

describe('a security stocktake run with the shipped recipe (#1987)', () => {
  const f = serveFixture();

  it('hunts each class under Look for in one hunter, grouped as shipped', async () => {
    const shipped = loaded();
    const taken = await takeStock(f, { recipe: SECURITY, loaded: shipped, answer });
    assert.deepEqual([...CLASSES].sort(), lensHeadings().sort());
    for (const [id, classes] of Object.entries(GROUPING)) {
      const prompt = await promptOf(taken, shipped, id, { 'threat-model': done });
      const given = inputsNamed(prompt, 'classes');
      assert.equal(given.length, 1, id);
      assert.deepEqual(
        CLASSES.filter((name) => given[0]?.includes(name)),
        classes,
        id,
      );
    }
  });

  it("the security stocktake runs one sceptic for every hunter's findings", async () => {
    const shipped = loaded();
    const taken = await takeStock(f, { recipe: SECURITY, loaded: shipped, answer });
    assert.deepEqual(taken.started.slice(0, 7), ['threat-model', ...HUNTERS, 'refute']);
    assert.equal(taken.started.filter((id) => id === 'refute').length, 1);
    const docs: Docs = Object.fromEntries(
      HUNTERS.map((id) => [id, { ...done, findings: [{ ...madeBy(id), what: `FINDING-${id}` }] }]),
    );
    const prompt = await promptOf(taken, shipped, 'refute', docs);
    for (const id of HUNTERS) {
      const holding = blocksOf(prompt).filter((block) => block.includes(`FINDING-${id}`));
      assert.equal(holding.length, 1, `${id} is in ${holding.length} inputs`);
    }
    assert.deepEqual(
      filedIn(taken.written).findings.map((each) => (each as { step?: string }).step),
      HUNTERS,
    );
  });
});
