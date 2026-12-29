// A label that names a version starts nothing new on a brewer or lens the Brewery turned off, though
// the closest recipes, which the setup checks, need neither.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { projectReads, projectShelf } from '../../src/engine/project-shelf.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import type { Asked } from '../../src/engine/recipes.ts';
import type { TurnedOff } from '../../src/schemas/brewery-config.ts';
import { writerFile } from '../helpers/brewery-files.ts';
import { ownFiles } from '../helpers/project-files.ts';
import { SITE } from '../helpers/project-plans.ts';
import { brewery, defaultSanitizer } from '../helpers/project-serve.ts';
import { lensFile, loadedFrom, tastedRecipe, tasterFile } from '../helpers/shelf.ts';

const AT = '7'.repeat(40);

const inDefaults = <T extends { path: string }>(file: T): T => ({
  ...file,
  path: `defaults/${file.path}`,
});

/** The Brewery's `mild` over a default one, which brews with `idler` and tastes through `diff/malt`. */
const layered = (): BreweryFiles => ({
  ...brewery({
    recipes: [tastedRecipe('mild', 'cellarman', 'diff/hops')],
    brewers: [tasterFile],
    lenses: [lensFile('diff/hops', 'Mind the hops.\n'), lensFile('diff/malt', 'Mind the malt.\n')],
  }),
  defaults: {
    brewers: [defaultSanitizer, inDefaults(writerFile('idler'))],
    recipes: [inDefaults(tastedRecipe('mild', 'idler', 'diff/malt'))],
  },
});

/** The shelf over `layered` with `turnedOff`, beside the files of SITE when `asked` names them. */
const shelfOff = (turnedOff: TurnedOff) => {
  const files = layered();
  const reads = projectReads();
  reads.set(SITE, AT, ownFiles({}));
  return projectShelf(loadedFrom(files, turnedOff), {
    brewery: files,
    turnedOff,
    unsandboxed: false,
    counts: () => true,
    reads,
  });
};

describe('a version named by a label, needing what the Brewery turned off', () => {
  const needs: [TurnedOff, RegExp][] = [
    [{ brewers: ['idler'] }, /default\/mild at step "brew" needs the brewer idler, which/],
    [{ lenses: ['diff/malt'] }, /default\/mild at step "taste" needs the lens diff\/malt, which/],
  ];
  const ways: [string, Asked][] = [
    ['read from the Brewery alone', {}],
    ["read beside a repository's files", { repo: SITE, commit: AT }],
  ];

  for (const [way, asked] of ways) {
    for (const [turnedOff, why] of needs) {
      it(`starts nothing new, ${way}, with ${JSON.stringify(turnedOff)} turned off`, () => {
        const { recipes } = shelfOff(turnedOff);

        assert.match(String(recipes.turnedOff?.('default/mild', asked)), why);
        assert.equal(recipes.turnedOff?.('brewery/mild', asked), undefined);
        // A batch already on that version goes on.
        assert.ok(recipes.find('default/mild', asked));
      });
    }
  }
});
