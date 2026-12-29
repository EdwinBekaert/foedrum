// The orders a stocktake's walk-through and a pilot's panel file, each held to the recipes of the
// repository it names. The attempt plans run over the shelf of projects' files in memory.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { projectReads, projectShelf } from '../../src/engine/project-shelf.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerFile, recipeFile } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { APP, plansOver, SESSION, SITE } from '../helpers/project-plans.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { loadedFrom } from '../helpers/shelf.ts';
import {
  COMMIT,
  plannedOrder,
  stocked,
  WALK_BATCH,
  walkEvents,
} from '../helpers/stocktake-walk.ts';

/** A recipe `name` of one brew step, of the Brewery's brewer. */
const builds = (name: string) =>
  recipeFile(name, [brewerStep('brew', 'cellarman'), { action: 'openPullRequest' }], {
    testFirst: false,
  });
const own = (path: string, name: string) => ({
  recipes: [{ ...builds(name), path: `.foedrum/${path}` }],
  brewers: [],
  lenses: [],
});

/** The brewers over `recipes`, with the files of each repository of `files` at its commit. */
const brewersOver = (
  recipes: BreweryFiles['recipes'],
  brewers: BreweryFiles['brewers'],
  files: readonly (readonly [repo: string, commit: string, recipe: string])[],
) => {
  const brewery: BreweryFiles = {
    recipes: [...(recipes ?? []), builds('nip')],
    brewers: [...(brewers ?? []), brewerFile('cellarman')],
    lenses: [],
  };
  const reads = projectReads();
  for (const [repo, commit, name] of files) {
    reads.set(repo, commit, own(`recipes/${name}.jsonc`, name));
  }
  const shelf = projectShelf(loadedFrom(brewery), {
    brewery,
    unsandboxed: false,
    counts: () => true,
    reads,
  });
  return shelf.brewers;
};

/** The reasons the recipes of an out doc are refused for, by the attempt's limits. */
const recipeRefusals = (
  plans: ReturnType<typeof plansOver>,
  ref: { batchId: string; stepId: string; attempt: number },
  output: Record<string, unknown>,
): string[] => {
  const read = plans.limits(ref).outDoc.schema.safeParse({
    status: 'done',
    summary: 'Filed',
    assumptions: [],
    ...output,
  });
  return (read.error?.issues ?? [])
    .filter(({ path }) => path.at(-1) === 'recipe')
    .map(({ message }) => message);
};

describe("the recipes a stocktake's walk-through and a pilot's panel hold their orders to", () => {
  it("holds each order of a walk-through to its own repository's recipes: regression test", () => {
    const brewers = brewersOver(
      [recipeFile('stocktake', [brewerStep('walk-through', 'walker')], { testFirst: false })],
      [brewerFile('walker', { output: { doc: 'plan.md', schema: 'stocktake-plan' } })],
      [
        ['acme/api', COMMIT, 'porter'],
        ['acme/web', COMMIT, 'lager'],
      ],
    );
    const plans = plansOver(walkEvents([stocked('a')]), brewers, {
      repositories: [
        { repo: 'acme/api', base: 'origin/main' },
        { repo: 'acme/web', base: 'origin/main' },
      ],
    });
    const ref = { batchId: WALK_BATCH, stepId: 'walk-through', attempt: 1 };
    const filed = (recipe: string) =>
      recipeRefusals(plans, ref, {
        subOrders: [plannedOrder('one', { recipe })],
        decisions: [{ finding: 1, action: 'fix', order: 'one', why: 'it is real' }],
      });

    assert.deepStrictEqual(filed('porter'), []);
    assert.match(filed('lager').join('\n'), /\bporter\b/);
  });

  it("holds each order of a pilot's panel to its own repository's recipes", () => {
    const appAt = 'e'.repeat(40);
    const siteAt = 'f'.repeat(40);
    const brewers = brewersOver(
      [
        recipeFile(
          'pilot',
          [
            brewerStep('trial', 'cellarman'),
            brewerStep('panel', 'panelist', {
              interactive: true,
              prompt: 'Go through them.',
              onSendBack: { goto: 'trial', maxRounds: 2 },
            }),
          ],
          { testFirst: false },
        ),
      ],
      [brewerFile('panelist', { output: { doc: 'panel.md', schema: 'pilotPanel' } })],
      [
        [APP, appAt, 'lager'],
        [SITE, siteAt, 'porter'],
      ],
    );
    const folder = join('/work', 'brewery-orders', '1-1', 'panel', '1');
    const ref = { batchId: 'b1', stepId: 'panel', attempt: 1 };
    const events: Event[] = [
      eventBuilders['batch.ordered']({ order: { issue: 1 } }),
      recipeChosenBy.label({ recipe: 'pilot' }),
      eventBuilders['step.scheduled']({ ...ref }),
      eventBuilders['step.started']({
        ...ref,
        session: { id: SESSION, agent: 'claude_sub', worktree: folder },
        checkouts: [
          { repo: APP, path: join(folder, 'app'), commit: appAt },
          { repo: SITE, path: join(folder, 'site'), commit: siteAt },
        ],
      }),
    ];
    const plans = plansOver(events, brewers);
    const filed = (repo: string) =>
      recipeRefusals(plans, ref, {
        scaleUp: [{ point: 1, order: plannedOrder('one', { repo, recipe: 'lager' }) }],
      });

    assert.deepStrictEqual(filed(APP), []);
    assert.match(filed(SITE).join('\n'), /\bporter\b/);
  });
});
