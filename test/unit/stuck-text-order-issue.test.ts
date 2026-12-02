// What a stop of a changed order says to read when its batch has no repository (ADR 0467): an order
// of the Brewery's own issues has no link the engine can build, so it names the issue alone, while
// one of a target repository links it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStuck } from '../../src/cli/stuck.ts';
import { calledAs } from '../../src/engine/claim-orders.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { statusCommentOf } from '../helpers/status-comment.ts';
import { blockOf, caseOf, partsOf, stateOf } from '../helpers/stuck-reasons.ts';

const withRepo = caseOf('order_changed').batch;
const { repo: _repo, ...ofTheBrewery } = withRepo;
const breweryOrder: Batch = { ...ofTheBrewery, id: '7-1', issue: 7 };

describe('the line that says Foedrum cannot tell, at a changed order (ADR 0467)', () => {
  it('names the issue of an order of the Brewery without a link, in foedrum stuck', () => {
    const { cannotTell } = partsOf(blockOf(formatStuck(stateOf(breweryOrder)), breweryOrder.id));
    assert.ok(cannotTell?.endsWith("read the order's issue."), cannotTell);
    assert.ok(!cannotTell?.includes('https://'), cannotTell);
  });

  it('names the issue of an order of the Brewery without a link, in the status comment', () => {
    const called = calledAs(stateOf(breweryOrder), breweryOrder);
    const { cannotTell } = partsOf(statusCommentOf(breweryOrder, { called }).split('\n'));
    assert.ok(cannotTell?.endsWith("read the order's issue."), cannotTell);
  });

  it('links the issue of an order of a target repository: the other kind', () => {
    const { cannotTell } = partsOf(blockOf(formatStuck(stateOf(withRepo)), withRepo.id));
    assert.ok(cannotTell?.includes('https://github.com/acme/app/issues/7'), cannotTell);
  });
});
