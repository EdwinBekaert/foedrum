// The slots `breweryCheckSlots` builds for the status board and the watch board (ADR 0526, ADR
// 1399): what each reader of them gets from foedrum.jsonc, the recipes and what the driver holds.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { breweryCheckSlots } from '../../src/cli/commands.ts';
import { emptyState } from '../../src/engine/fold.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { checkRecipes } from '../helpers/check-batches.ts';

const config = (fields: object) => () =>
  BreweryConfig.parse(
    breweryConfig({ brewery: 'acme/brewery', users: ['ada'], repositories: {}, ...fields }),
  );
const reads = { state: emptyState, leased: new Set(['21-1']) };
const ref = (batchId: string) => ({ batchId, stepId: 'green', attempt: 1 });
const now = () => new Date('2026-12-05T10:00:00.000Z');

describe('breweryCheckSlots (ADR 1399)', () => {
  it('gives no slots while neither foedrum.jsonc nor the running serve names a cap', () => {
    const slots = breweryCheckSlots(
      {
        config: config({}),
        recipes: () => checkRecipes,
        now,
        servedCheckConcurrency: () => undefined,
      },
      reads,
    );
    assert.equal(slots, undefined);
  });

  it('filters the checks that start by the batches a driver holds a lease of', () => {
    const slots = breweryCheckSlots(
      { config: config({ checkConcurrency: 2 }), recipes: () => checkRecipes, now },
      reads,
    );
    assert.equal(slots?.starts?.(ref('21-1')), true);
    assert.equal(slots?.starts?.(ref('22-1')), false);
  });

  it('lapses the record of a merged tree by the clock it is given, as the driver does', () => {
    const slots = breweryCheckSlots(
      { config: config({ checkConcurrency: 2 }), recipes: () => checkRecipes, now },
      reads,
    );
    assert.equal(slots?.now, now);
  });

  it('counts under the cap serve runs with when foedrum.jsonc sets none now, and says none takes effect', () => {
    const slots = breweryCheckSlots(
      {
        config: config({}),
        recipes: () => checkRecipes,
        now,
        servedCheckConcurrency: () => 3,
      },
      reads,
    );
    assert.equal(slots?.cap, 3);
    assert.equal(slots?.nextCap, 'none');
  });

  it('names the cap foedrum.jsonc sets when serve runs with another', () => {
    const slots = breweryCheckSlots(
      {
        config: config({ checkConcurrency: 4 }),
        recipes: () => checkRecipes,
        now,
        servedCheckConcurrency: () => 3,
      },
      reads,
    );
    assert.equal(slots?.cap, 3);
    assert.equal(slots?.nextCap, 4);
  });

  it('gives no slots when foedrum.jsonc cannot be read', () => {
    const broken = () => {
      throw new Error('foedrum.jsonc is missing');
    };
    assert.equal(
      breweryCheckSlots({ config: broken, recipes: () => checkRecipes, now }, reads),
      undefined,
    );
  });
});
