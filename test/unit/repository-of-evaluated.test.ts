// The repository of the batch of an evaluation issue (#1949): the one of the batch whose handover
// opened the issue, read from the ledger alone. Any other Brewery issue has none, and an issue of a
// target repository keeps its own.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import {
  changesKey,
  evaluateKey,
  handedOverBy,
  waitKey,
} from '../../src/engine/evaluate-effects.ts';
import { fold } from '../../src/engine/fold.ts';
import { ownRepoOf } from '../../src/engine/repository-of.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const REVISION = 'refs/heads/foedrum/12-1/implement/1';

const applied = (key: Parameters<typeof effectKey.encode>[0], result: unknown): Event =>
  eventBuilders['effect.applied']({ key: effectKey.encode(key), result });

/** The batch 12-1 of a claimed issue of acme/web, which handed its text to the Brewery issue 31. */
const handedOver = (...later: Event[]) =>
  fold([
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12, repo: 'acme/web' } }),
    applied(changesKey('12-1', REVISION), {
      since: 'a'.repeat(40),
      commit: 'b'.repeat(40),
      files: [],
    }),
    applied(waitKey('12-1', REVISION), null),
    applied(evaluateKey('12-1', REVISION), { issue: 31 }),
    eventBuilders['batch.ordered']({ batchId: '31-1', order: { issue: 31 } }),
    eventBuilders['batch.ordered']({ batchId: '32-1', order: { issue: 32 } }),
    ...later,
  ]);

describe('the repository of the batch of an evaluation issue', () => {
  it('is the repository of the batch whose handover opened the issue', () => {
    assert.equal(ownRepoOf(handedOver(), '31-1'), 'acme/web');
  });

  it('is none for another Brewery issue, though the ledger holds a handover of its neighbour', () => {
    assert.equal(ownRepoOf(handedOver(), '32-1'), undefined);
  });

  it('is none before the handover is recorded', () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12, repo: 'acme/web' } }),
      eventBuilders['batch.ordered']({ batchId: '31-1', order: { issue: 31 } }),
    ]);
    assert.equal(ownRepoOf(state, '31-1'), undefined);
  });

  it('leaves an issue of a target repository with the number of the evaluation issue in its own', () => {
    const state = handedOver(
      eventBuilders['batch.ordered']({ batchId: '31-2', order: { issue: 31, repo: 'acme/api' } }),
    );
    assert.equal(ownRepoOf(state, '31-2'), 'acme/api');
  });

  it('follows a handover of a batch that is itself the batch of an evaluation issue', () => {
    const state = handedOver(applied(evaluateKey('31-1', REVISION), { issue: 32 }));
    assert.equal(ownRepoOf(state, '32-1'), 'acme/web');
  });
});

describe('the batch whose handover opened an evaluation issue', () => {
  it('is named by the effect that handed the text over, and by no other effect of the ledger', () => {
    const state = handedOver();
    assert.equal(handedOverBy(state, 31), '12-1');
    assert.equal(handedOverBy(state, 32), undefined);
  });
});
