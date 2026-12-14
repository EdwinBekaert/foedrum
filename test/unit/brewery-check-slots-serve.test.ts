// The slots `breweryCheckSlots` builds beside a serve that runs, or none (#1753): a serve with no cap
// counts every check and says the cap foedrum.jsonc names applies at its next tick (#1758), and only
// a serve runs the check of a merged tree.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { breweryCheckSlots } from '../../src/cli/commands.ts';
import { uncappedLine } from '../../src/cli/status.ts';
import { mergedTreeRef } from '../../src/engine/check-slots.ts';
import { emptyState } from '../../src/engine/fold.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { checkRecipes } from '../helpers/check-batches.ts';

const slotsOf = (
  fields: object,
  servedCheckConcurrency: (() => number | 'none' | undefined) | undefined,
) =>
  breweryCheckSlots(
    {
      config: () =>
        BreweryConfig.parse(
          breweryConfig({ brewery: 'acme/brewery', users: ['ada'], repositories: {}, ...fields }),
        ),
      recipes: () => checkRecipes,
      now: () => new Date('2026-12-05T10:00:00.000Z'),
      ...(servedCheckConcurrency === undefined ? {} : { servedCheckConcurrency }),
    },
    { state: emptyState, leased: new Set(['21-1']) },
  );

describe('breweryCheckSlots beside a serve (#1753)', () => {
  it('counts no cap for a serve that read none, and names the cap foedrum.jsonc sets now', () => {
    const slots = slotsOf({ checkConcurrency: 2 }, () => 'none');
    assert.equal(slots?.cap, Number.POSITIVE_INFINITY);
    assert.equal(slots?.nextCap, 2);
    assert.equal(
      uncappedLine(slots),
      "serve runs with no checkConcurrency; checkConcurrency 2 takes effect at serve's next tick",
    );
  });

  it('says nothing of a next cap when the serve that read none finds none in foedrum.jsonc', () => {
    const slots = slotsOf({}, () => 'none');
    assert.equal(slots?.cap, Number.POSITIVE_INFINITY);
    assert.equal(slots?.nextCap, undefined);
    assert.equal(uncappedLine(slots), undefined);
  });

  it('says no uncapped line for a serve that counts under a cap', () => {
    assert.equal(uncappedLine(slotsOf({ checkConcurrency: 4 }, () => 3)), undefined);
  });

  it('says no uncapped line where there are no slots', () => {
    assert.equal(uncappedLine(undefined), undefined);
  });

  it('starts the check of a merged tree while a serve runs, and none while none does', () => {
    const merged = mergedTreeRef('22-1');
    assert.equal(slotsOf({ checkConcurrency: 2 }, () => 3)?.starts?.(merged), true);
    assert.equal(slotsOf({ checkConcurrency: 2 }, () => 'none')?.starts?.(merged), true);
    assert.equal(slotsOf({ checkConcurrency: 2 }, () => undefined)?.starts?.(merged), false);
    assert.equal(slotsOf({ checkConcurrency: 2 }, undefined)?.starts?.(merged), false);
  });
});
