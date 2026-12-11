// Whether a Brewery issue can be the one an opening claim makes (ADR 1381): created no earlier than
// the claim, give or take the difference of two clocks, and titled as the claim's target issue.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mayBeOpenedBy } from '../../src/engine/claim-orders.ts';

const claim = { repo: 'acme/web', issue: 7, at: '2026-10-23T09:00:00.000Z' };
const title = 'Add a --json flag';
const at = (seconds: number): string =>
  new Date(Date.parse(claim.at) + seconds * 1000).toISOString();

describe('mayBeOpenedBy: the clock of the code host and the driver', () => {
  it('takes an issue created a few seconds before the claim for its own', () => {
    assert.equal(mayBeOpenedBy(claim, { created: at(-10), title }, title), true);
  });

  it('takes an issue created a minute before the claim for another', () => {
    assert.equal(mayBeOpenedBy(claim, { created: at(-60), title }, title), false);
  });

  it('takes an issue created after the claim with another title for another', () => {
    assert.equal(mayBeOpenedBy(claim, { created: at(5), title: 'Plan the release' }, title), false);
  });
});
