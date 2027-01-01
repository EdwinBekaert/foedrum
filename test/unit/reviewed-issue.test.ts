// What a review reads of the issue its batch brews: its text only as it was approved. On fake reads;
// serve-review.test.ts holds that serve asks this way.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Batch } from '../../src/engine/fold.ts';
import type { OrderChanges, ProofReads } from '../../src/engine/order-changes.ts';
import { reviewedIssue } from '../../src/engine/reviewed-issue.ts';

const batch = { id: 'web-21', repo: 'acme/web', issue: 21 } as Batch;
const edited: OrderChanges = {
  changes: [{ what: 'body', by: 'mallory', at: '2026-10-17T13:00:00Z' }],
  more: 0,
  upTo: '2026-10-17T13:00:00Z',
};

describe('the issue a review reads', () => {
  /** Reads the issue where the order check answers `check`; `asked` keeps the reads in order. */
  const read = async (check: () => Promise<OrderChanges | undefined>) => {
    const asked: string[] = [];
    const proofs: (ProofReads | undefined)[] = [];
    const { signal } = new AbortController();
    const text = await reviewedIssue({
      orderText: async (of, stopped) => {
        assert.deepStrictEqual([of, stopped === signal], [batch, true]);
        asked.push('text');
        return 'Dark theme, please.';
      },
      orderCheck: async (of, stopped, proof) => {
        assert.deepStrictEqual([of, stopped === signal], [batch, true]);
        asked.push('check');
        proofs.push(proof);
        return check();
      },
    })(batch, signal);
    return { text, asked, proofs };
  };

  it('is its text when nothing changed since the approval, checked after the text was read and with no comment', async () => {
    const { text, asked, proofs } = await read(async () => undefined);
    assert.equal(text, 'Dark theme, please.');
    assert.deepStrictEqual(asked, ['text', 'check']);
    assert.deepStrictEqual(proofs, [{ heardUpTo: 0, approvedUpTo: undefined }]);
  });

  it('is a line that says so when it changed since the approval', async () => {
    const { text } = await read(async () => edited);
    assert.match(text, /the issue changed after it was approved/);
    assert.doesNotMatch(text, /Dark theme/);
  });

  it('fails when the check cannot read the issue, instead of giving the text unchecked', async () => {
    const refused = read(async () => {
      throw new Error('GitHub answered 502 to the events of acme/web#21');
    });
    await assert.rejects(refused, { message: 'GitHub answered 502 to the events of acme/web#21' });
  });
});
