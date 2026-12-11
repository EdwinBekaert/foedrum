// Whether a blend that found nothing to change has nothing wrong (#316): each condition alone
// keeps it from succeeding, and the worktree is read only when the others hold.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nothingToBlend } from '../../src/engine/base-merge.ts';
import type { MergeResult } from '../../src/schemas/store.ts';

const TIP = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const inHead: MergeResult = { base: TIP };

/** What `nothingToBlend` answers, and how often it read the worktree. */
const asked = async (options: {
  sentOnly?: boolean;
  start?: MergeResult | undefined;
  clean?: boolean;
}) => {
  let reads = 0;
  const answer = await nothingToBlend({
    sentOnly: options.sentOnly ?? true,
    start: 'start' in options ? options.start : inHead,
    clean: async () => {
      reads += 1;
      return options.clean ?? true;
    },
  });
  return { answer, reads };
};

describe('nothingToBlend (#316)', () => {
  it('holds for a step that runs only when sent, whose start found the base in HEAD, on a clean tree', async () => {
    assert.deepStrictEqual(await asked({}), { answer: true, reads: 1 });
  });

  it('fails for a step that runs in the normal order, without reading the worktree', async () => {
    assert.deepStrictEqual(await asked({ sentOnly: false }), { answer: false, reads: 0 });
  });

  it('fails when the start merged nothing the ledger records, without reading the worktree', async () => {
    assert.deepStrictEqual(await asked({ start: undefined }), { answer: false, reads: 0 });
  });

  it('fails when the start kept a conflict in progress, without reading the worktree', async () => {
    const kept: MergeResult = {
      base: TIP,
      kept: { files: [{ path: 'a.ts', status: 'both modified' }], more: 0 },
    };
    assert.deepStrictEqual(await asked({ start: kept }), { answer: false, reads: 0 });
  });

  it('fails when the start merged the base itself, without reading the worktree', async () => {
    const merged: MergeResult = { base: TIP, merged: MERGED };
    assert.deepStrictEqual(await asked({ start: merged }), { answer: false, reads: 0 });
  });

  it('fails when the worktree holds a change', async () => {
    assert.deepStrictEqual(await asked({ clean: false }), { answer: false, reads: 1 });
  });
});
