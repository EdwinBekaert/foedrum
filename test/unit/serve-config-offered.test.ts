import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { offered } from '../../src/cli/serve-config.ts';
import { defaultInputs, readySetup } from '../helpers/turned-off.ts';

describe('offered: the recipes a step offers a person to choose from (ADR 0232)', () => {
  it('does not offer a recipe the Brewery turned off', () => {
    // The Innkeeper's list, then the Brewmaster's.
    const lists = (fields: Record<string, unknown> = {}): string[][] => {
      const setup = readySetup(defaultInputs(fields));
      return [
        offered(setup, 'mash-in', 'innkeep').map(({ name }) => name),
        offered(setup, 'mash', 'plan').map(({ name }) => name),
      ];
    };
    const all = lists();
    for (const list of all) assert.ok(list.includes('dry-hop'), list.join(', '));
    assert.deepEqual(
      lists({ turnedOff: { recipes: ['dry-hop'] } }),
      all.map((list) => list.filter((name) => name !== 'dry-hop')),
    );
  });

  it('offers none for a step that has no brewer', () => {
    const brewers = { find: () => undefined, has: () => true };
    assert.deepEqual(offered({ brewers }, 'mash-in', 'innkeep'), []);
  });
});
