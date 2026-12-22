// What a stocktake batch recorded is read only while the batch is of the stocktake recipe (#1888): a
// person who moves the batch to another recipe leaves the recorded commit and repository behind, so
// the attempts of the new recipe start where they would for any batch. The record also holds the
// earlier stocktake the batch rechecks: its commit in full and its open findings, or none.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { ownRepoOf } from '../../src/engine/repository-of.ts';
import type { ReportFinding } from '../../src/engine/stocktake.ts';
import {
  earlierRecorded,
  recordedKey,
  recordedStocktake,
} from '../../src/engine/stocktake-record.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const batchId = '12-1';
const commit = 'a'.repeat(40);
const earlierCommit = 'b'.repeat(40);

const open: ReportFinding & { recipe: string; step: string } = {
  recipe: 'stocktake',
  step: 'security',
  lens: 'diff/security',
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what: 'a wait with no deadline',
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
  refuted: false,
  fixed: false,
  reason: 'no check before it',
};

const recordedWith = (earlier: unknown) =>
  eventBuilders['effect.applied']({
    key: effectKey.encode(recordedKey(batchId)),
    result: {
      repo: 'acme/web',
      commit,
      steps: [{ step: 'security', lens: 'diff/security' }],
      earlier,
    },
  });

const stateOf = (earlier: unknown, ...later: Event[]) =>
  fold([
    eventBuilders['batch.ordered']({ batchId, order: { issue: 12 } }),
    recipeChosenBy.label({ batchId, recipe: 'stocktake', reason: 'label' }),
    recordedWith(earlier),
    ...later,
  ]);

describe('what a stocktake batch recorded, read by the recipe the batch is of (#1888)', () => {
  it('gives the commit and the repository while the batch is of the stocktake recipe', () => {
    const state = stateOf(null);
    assert.equal(recordedStocktake(state, batchId)?.commit, commit);
    assert.equal(ownRepoOf(state, batchId), 'acme/web');
  });

  it('gives none once a person moved the batch to another recipe', () => {
    const state = stateOf(null, recipeChosenBy.human({ batchId, recipe: 'pint' }));
    assert.equal(recordedStocktake(state, batchId), undefined);
    assert.equal(ownRepoOf(state, batchId), undefined);
  });

  it('gives none once a person moved the batch to another stocktake recipe, whose record it is not', () => {
    const state = stateOf(null, recipeChosenBy.human({ batchId, recipe: 'security-stocktake' }));
    assert.equal(recordedStocktake(state, batchId), undefined);
    assert.equal(ownRepoOf(state, batchId), undefined);
  });
});

describe('the earlier stocktake a batch recorded (ADR 1881a)', () => {
  it('gives the commit in full and the open findings the batch recorded', () => {
    const state = stateOf({ commit: earlierCommit, findings: [open] });
    assert.deepEqual(earlierRecorded(state, batchId), { commit: earlierCommit, findings: [open] });
    assert.equal(
      recordedStocktake(state, batchId)?.commit,
      commit,
      'the commit it reads is its own',
    );
  });

  it('gives none when the batch recorded no earlier stocktake', () => {
    assert.equal(earlierRecorded(stateOf(null), batchId), undefined);
  });

  it('gives none once a person moved the batch to another recipe', () => {
    const state = stateOf(
      { commit: earlierCommit, findings: [open] },
      recipeChosenBy.human({ batchId, recipe: 'pint' }),
    );
    assert.equal(earlierRecorded(state, batchId), undefined);
  });

  it('gives none for a batch that recorded nothing yet', () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId, order: { issue: 12 } }),
      recipeChosenBy.label({ batchId, recipe: 'stocktake', reason: 'label' }),
    ]);
    assert.equal(earlierRecorded(state, batchId), undefined);
  });

  it('reads a record whose earlier commit is no full sha as none, so nothing odd reaches git', () => {
    const state = stateOf({ commit: 'abcdef012345', findings: [open] });
    assert.equal(earlierRecorded(state, batchId), undefined);
  });
});
