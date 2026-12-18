// The stocktake report action refuses a key `due` never gave (#1888): the driver asks `due` before
// it finds or applies a key, so a key nothing made due is a bug of the caller, not an effect to run.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stocktakeActions } from '../../src/engine/stocktake-actions.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';

describe('the stocktake report action: a key `due` never gave (#1888)', () => {
  const actions = stocktakeActions({
    audits: {
      worktree: {
        open: async () => '/audits',
        write: async () => {},
        read: async () => undefined,
        commit: async () => '8'.repeat(40),
      },
      push: fakeBranchPush(),
      base: 'main',
    },
    marks: { findComment: async () => undefined, comment: async () => 1 },
    brewery: 'acme/brewery',
    isCommit: () => false,
    plan: () => {
      throw new Error('the steps cannot be read');
    },
  });
  const signal = new AbortController().signal;

  it('finds nothing for it and names the key', async () => {
    await assert.rejects(
      actions.target.find('12-1/report/1/stocktake.push', signal),
      /No stocktake effect 12-1\/report\/1\/stocktake\.push is due/,
    );
  });

  it('applies nothing for it and names the key', async () => {
    await assert.rejects(
      actions.target.apply('12-1/report/1/stocktake.push', signal),
      /No stocktake effect 12-1\/report\/1\/stocktake\.push is due/,
    );
  });
});
