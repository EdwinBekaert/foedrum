// The shelf, the one object that answers for recipes, brewers and lenses: what it gives, what it
// offers, and what a batch asks it with. Files held as text and events held as data.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { describe, it, mock } from 'node:test';
import { decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import { askedOf, askedWhen, type ShelfKind, shelfOf } from '../../src/engine/shelf.ts';
import { recordedKey } from '../../src/engine/stocktake-record.ts';
import { turnedOffReason } from '../../src/engine/turned-off.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import {
  assertAllAsked,
  type Lookup,
  lensFile,
  loadedFrom,
  recordedRecipes,
  stoutOff,
  twoRecipes,
} from '../helpers/shelf.ts';

const COMMIT = 'a'.repeat(40);

/** A recipe of one committing step `step` of `brewer`, then its pull request. */
const oneStep = (name: string, step: string, brewer: string, root = '') => ({
  path: `${root}recipes/${name}.jsonc`,
  text: recipeText(name, [brewerStep(step, brewer), { action: 'openPullRequest' }], {
    testFirst: false,
  }),
});

/** A committing brewer whose instructions are `words`, its file under `root`. */
const saying = (name: string, words: string, root = '') => {
  const { path, text } = writerFile(name);
  return { path: `${root}${path}`, text: text.replace(`Do the work of the ${name}.`, words) };
};

/** A Brewery file and a default of each kind with one name, and a default of another beside each. */
const layered: BreweryFiles = {
  recipes: [oneStep('pale', 'own-brew', 'brewmaster')],
  brewers: [saying('brewmaster', 'Brew it our way.')],
  lenses: [lensFile('diff/malt', 'Mind our malt.\n')],
  defaults: {
    recipes: [
      oneStep('pale', 'default-brew', 'brewmaster', 'defaults/'),
      oneStep('porter', 'boil', 'roaster', 'defaults/'),
    ],
    brewers: [
      saying('brewmaster', 'Brew it as shipped.', 'defaults/'),
      saying('roaster', 'Roast it as shipped.', 'defaults/'),
    ],
    lenses: [
      lensFile('diff/malt', 'Mind the shipped malt.\n', 'defaults/'),
      lensFile('diff/hops', 'Mind the shipped hops.\n', 'defaults/'),
    ],
  },
};

describe('shelfOf: what the one object gives', () => {
  it('gives a recipe, a brewer and a lens, each asked with a repository and a commit, or with neither', () => {
    const shelf = shelfOf(loadedFrom(twoRecipes));
    for (const asked of [{ repo: 'acme/api', commit: COMMIT }, {}, undefined]) {
      assert.equal(shelf.recipes.find('pale', asked)?.has('taste'), true);
      assert.match(
        shelf.brewers.find('pale', 'brew', asked)?.instructions ?? '',
        /Do the work of the brewmaster\./,
      );
      assert.equal(shelf.brewers.has('pale', 'taste', asked), true);
      assert.equal(shelf.brewers.lens('diff/malt', asked)?.text, 'Mind the malt.\n');
    }
  });

  it("gives the Brewery's recipe before the default of its name", () => {
    const { recipes } = shelfOf(loadedFrom(layered));
    assert.equal(recipes.find('pale')?.firstStep, 'own-brew');
    assert.equal(recipes.find('porter')?.firstStep, 'boil');
  });

  it("gives the Brewery's brewer before the default of its name", () => {
    const { brewers } = shelfOf(loadedFrom(layered));
    assert.match(brewers.find('pale', 'own-brew')?.instructions ?? '', /Brew it our way\./);
    assert.match(brewers.find('porter', 'boil')?.instructions ?? '', /Roast it as shipped\./);
  });

  it("gives the Brewery's lens before the default of its name", () => {
    const { brewers } = shelfOf(loadedFrom(layered));
    assert.equal(brewers.lens('diff/malt')?.text, 'Mind our malt.\n');
    assert.equal(brewers.lens('diff/hops')?.text, 'Mind the shipped hops.\n');
  });
});

describe('shelfOf: what the Brewery turns off', () => {
  const offered = (kind: ShelfKind, off = stoutOff): string[] =>
    [...shelfOf(loadedFrom(twoRecipes, off), off).offers(kind, { repo: 'acme/api' })].sort();

  it('says which recipes a repository can use, never one turned off', () => {
    assert.deepStrictEqual(offered('recipe', {}), ['pale', 'stout']);
    assert.deepStrictEqual(offered('recipe'), ['pale']);
    const { recipes } = shelfOf(loadedFrom(twoRecipes, stoutOff), stoutOff);
    assert.equal(recipes.turnedOff?.('stout'), turnedOffReason('stout'));
    assert.equal(recipes.turnedOff?.('pale'), undefined);
  });

  it('never offers a new choice a brewer turned off', () => {
    assert.deepStrictEqual(offered('brewer'), ['brewmaster', 'taster']);
  });

  it('never offers a new choice a lens turned off', () => {
    assert.deepStrictEqual(offered('lens'), ['diff/malt']);
  });

  it('still gives the recipe, brewer and lens turned off to the batches already on them', () => {
    const shelf = shelfOf(loadedFrom(twoRecipes, stoutOff), stoutOff);
    assert.equal(shelf.recipes.find('stout')?.firstStep, 'brew');
    assert.match(
      shelf.brewers.find('stout', 'brew')?.instructions ?? '',
      /Do the work of the packager\./,
    );
    assert.equal(shelf.brewers.lens('diff/hops')?.text, 'Mind the hops.\n');
  });
});

/** The batch `batchId` of `issue`, in `repo` when it is a claimed target issue's. */
const ordered = (batchId: string, issue: number, repo?: string): Event =>
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue, ...(repo === undefined ? {} : { repo }) },
  });

// The batch's own repository is never the first, so the first of the list cannot answer for it.
const several = [{ repo: 'acme/web' }, { repo: 'acme/api' }];

describe('askedOf: the repository and commit a batch asks with', () => {
  it('asks a claimed issue with its own repository and no commit, though an attempt of it started at one', () => {
    const state = fold([
      ordered('b1', 12, 'acme/api'),
      recipeChosenBy.label({ recipe: 'pale' }),
      eventBuilders['step.scheduled']({}),
      eventBuilders['step.started']({
        worktree: {
          repo: 'acme/api',
          path: '/work/brew',
          branch: 'foedrum/b1/brew/1',
          commit: COMMIT,
        },
      }),
    ]);
    assert.deepStrictEqual(askedOf(state, 'b1', several), { repo: 'acme/api' });
  });

  it('asks a sub-order with its own repository', () => {
    const state = fold([
      ordered('b1', 1),
      eventBuilders['order.decomposed']({ subOrders: [{ issue: 2, repo: 'acme/api' }] }),
      eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 2 }, parentBatchId: 'b1' }),
    ]);
    assert.deepStrictEqual(askedOf(state, 'b2', several), { repo: 'acme/api' });
  });

  it('asks a claimed pull request with its own repository and the head it recorded', () => {
    const state = fold([
      eventBuilders['batch.ordered']({
        order: { issue: 7, repo: 'acme/api' },
        claimedPullRequest: { head: 'd'.repeat(40), base: 'main', author: 'ada' },
      }),
    ]);
    assert.deepStrictEqual(askedOf(state, 'b1', several), {
      repo: 'acme/api',
      commit: 'd'.repeat(40),
    });
  });

  it('asks a stocktake with the repository and the commit it recorded', () => {
    const state = fold([
      ordered('b1', 1),
      recipeChosenBy.label({ recipe: 'stocktake' }),
      eventBuilders['effect.applied']({
        key: effectKey.encode(recordedKey('b1')),
        result: {
          repo: 'acme/api',
          commit: 'e'.repeat(40),
          steps: [{ step: 'hunt', lens: 'diff/security' }],
          earlier: { commit: 'f'.repeat(40), findings: [] },
        },
      }),
    ]);
    assert.deepStrictEqual(askedOf(state, 'b1', several), {
      repo: 'acme/api',
      commit: 'e'.repeat(40),
    });
  });

  it('asks a claimed pull request that also has a recorded base with its head, not the base', () => {
    const state = fold([
      eventBuilders['batch.ordered']({
        order: { issue: 7, repo: 'acme/api' },
        claimedPullRequest: { head: 'd'.repeat(40), base: 'main', author: 'ada' },
      }),
      recipeChosenBy.label({ recipe: 'pale', base: '9'.repeat(40) }),
    ]);
    assert.equal(state.batches.get('b1')?.base, '9'.repeat(40));
    assert.deepStrictEqual(askedOf(state, 'b1', several), {
      repo: 'acme/api',
      commit: 'd'.repeat(40),
    });
  });

  it('asks a stocktake that also has a recorded base with its own commit, not the base', () => {
    const state = fold([
      ordered('b1', 1),
      recipeChosenBy.label({ recipe: 'stocktake', base: '9'.repeat(40) }),
      eventBuilders['effect.applied']({
        key: effectKey.encode(recordedKey('b1')),
        result: {
          repo: 'acme/api',
          commit: 'e'.repeat(40),
          steps: [{ step: 'hunt', lens: 'diff/security' }],
          earlier: { commit: 'f'.repeat(40), findings: [] },
        },
      }),
    ]);
    assert.equal(state.batches.get('b1')?.base, '9'.repeat(40));
    assert.deepStrictEqual(askedOf(state, 'b1', several), {
      repo: 'acme/api',
      commit: 'e'.repeat(40),
    });
  });

  it('asks a Brewery order in a Brewery of one repository with that repository', () => {
    const state = fold([ordered('b1', 12)]);
    assert.deepStrictEqual(askedOf(state, 'b1', [{ repo: 'acme/api' }]), { repo: 'acme/api' });
  });

  it('asks a Brewery order in a Brewery of several repositories with no repository', () => {
    const state = fold([ordered('b1', 12)]);
    assert.deepStrictEqual(askedOf(state, 'b1', several), {});
  });

  it('asks for a stocktake attempt that recorded that no files count with no commit', () => {
    const state = fold([
      ordered('b1', 12, 'acme/api'),
      recipeChosenBy.label({ recipe: 'stocktake', base: COMMIT, projectFiles: false }),
      eventBuilders['effect.applied']({
        key: effectKey.encode(recordedKey('b1')),
        result: {
          repo: 'acme/api',
          commit: 'e'.repeat(40),
          steps: [{ step: 'brew', lens: 'diff/security' }],
          earlier: null,
        },
      }),
      eventBuilders['step.scheduled']({}),
    ]);
    const ran = state.batches.get('b1')?.steps.get('brew')?.attempts.get(1);
    assert.equal(ran?.projectFiles, false);

    assert.deepStrictEqual(askedWhen(state, 'b1', several, ran), { repo: 'acme/api' });
  });

  it('asks for an earlier attempt without the files that were replaced when it was scheduled', () => {
    const path = '.foedrum/recipes/pale.jsonc';
    const state = fold([
      ordered('b1', 12, 'acme/api'),
      recipeChosenBy.label({
        recipe: 'pale',
        base: COMMIT,
        projectFiles: true,
        replaced: { files: [{ path, instead: 'brewery' }], via: 'terminal' },
      }),
      eventBuilders['step.scheduled']({}),
      recipeChosenBy.label({ recipe: 'pale', base: '9'.repeat(40), projectFiles: true }),
    ]);
    const ran = state.batches.get('b1')?.steps.get('brew')?.attempts.get(1);

    assert.deepStrictEqual(askedWhen(state, 'b1', several, ran), {
      repo: 'acme/api',
      commit: COMMIT,
      counted: true,
      replaced: [path],
    });
  });
});

describe("decide: its lookups of a batch's recipe", () => {
  it("asks the object with the batch's repository, and reads it with no wait and no file read", () => {
    const lookups: Lookup[] = [];
    const recipes = recordedRecipes(shelfOf(loadedFrom(twoRecipes)).recipes, lookups);
    const state = fold([ordered('b1', 12, 'acme/api')]);
    const refused = () => {
      throw new Error('decide read a file');
    };
    mock.method(fs, 'readFileSync', refused);
    mock.method(fs, 'readdirSync', refused);
    syncBuiltinESMExports();
    let decision: ReturnType<typeof decide>;
    try {
      decision = decide(
        state,
        { kind: 'route', batchId: 'b1', recipe: 'pale', reason: 'label', source: 'label' },
        {
          now: new Date('2026-10-17T12:00:00.000Z'),
          recipes,
          reminderMs: 60_000,
          routingMs: 60_000,
        },
      );
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    assert.ok(
      decision.kind === 'accepted' &&
        decision.events.some((event) => event.type === 'step.scheduled' && event.stepId === 'brew'),
    );
    assertAllAsked(lookups, { repo: 'acme/api' });
  });
});

describe('shelfOf: a lens by its name', () => {
  it('gives no lens for a name no file has', () => {
    const { brewers } = shelfOf(loadedFrom(twoRecipes));
    assert.equal(brewers.lens('diff/rye'), undefined);
    assert.equal(brewers.lens('diff/malt')?.path, 'lenses/diff/malt.md');
  });

  it('gives the lens of a folder, never one of the same name in the other', () => {
    const { brewers } = shelfOf(
      loadedFrom({
        recipes: [],
        brewers: [{ path: 'brewers/reader.md', text: brewerText('reader') }],
        lenses: [
          lensFile('plan/coverage', 'Cover the plan.\n'),
          lensFile('diff/coverage', 'Cover the diff.\n'),
        ],
      }),
    );
    assert.equal(brewers.lens('diff/coverage')?.text, 'Cover the diff.\n');
    assert.equal(brewers.lens('plan/coverage')?.text, 'Cover the plan.\n');
  });
});
