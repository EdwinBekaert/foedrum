// The recipe names of an issue's labels: every `recipe:<name>` label, the prefix in any case. The
// callers apply the one-label rule (docs/design/intake/routing.md); this is the list they count.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { recipeLabels } from '../../src/engine/recipe-labels.ts';

describe('recipeLabels', () => {
  it('returns the name of each recipe label, in the order of the labels', () => {
    assert.deepEqual(recipeLabels(['bug', 'recipe:nip', 'foedrum:stuck', 'recipe:stout']), [
      'nip',
      'stout',
    ]);
  });

  it('matches the prefix in any case, and keeps the name as written', () => {
    assert.deepEqual(recipeLabels(['Recipe:NIP', 'RECIPE:Stout']), ['NIP', 'Stout']);
  });

  it('returns no name for an issue with no recipe label, or with no label at all', () => {
    assert.deepEqual(recipeLabels(['bug', 'foedrum:stuck']), []);
    assert.deepEqual(recipeLabels([]), []);
  });

  it('takes no name from `recipe:` alone, nor from a label that only holds it further on', () => {
    assert.deepEqual(recipeLabels(['recipe:', 'old-recipe:x', ' recipe:nip']), []);
  });

  it('keeps all of what follows the prefix, a colon too', () => {
    assert.deepEqual(recipeLabels(['recipe:nip:v2']), ['nip:v2']);
  });
});
