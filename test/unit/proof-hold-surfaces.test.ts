// A proof held because its source issue changed since its approval (ADR 1192f) asks the engineer
// through the surfaces a question already uses: `foedrum stuck`, `foedrum status`, the status comment,
// the label and the answer forms. Each says which issue changed and what changed, links the issue, and
// offers continue or skip, never stop. Pure: states and batches built by hand, no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeLane, statusRow } from '../../src/cli/status.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { laneLabel } from '../../src/engine/lane-labels.ts';
import { PROOF_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { answerFormsOf } from '../../src/engine/stuck-text.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const reason = {
  kind: 'proof_changed',
  stepId: 'prove',
  attempt: 2,
  repo: 'acme/web',
  issue: 908,
  changes: [
    { what: 'title', by: 'stranger', at: '2026-11-10T11:00:00Z' },
    { what: 'comment', comment: 501, at: '2026-11-10T11:30:00Z' },
  ],
  more: 2,
  upTo: '2026-11-10T11:30:00Z',
} as unknown as StuckReason;
const held: Batch = stuckBatch(reason, ['answer', 'cancel']);
const what =
  'the title by stranger at 2026-11-10 11:00 UTC, comment 501 by a deleted account at 2026-11-10 11:30 UTC and 2 more';

describe('a proof held because its source issue changed, as people see it (ADR 1192f)', () => {
  it('foedrum stuck says what changed, links the source issue and asks continue or skip', () => {
    const text = formatStuck(stateOf(held));
    assert.ok(text.includes(`acme/web#908 changed after its approval: ${what}`), text);
    assert.ok(text.includes('https://github.com/acme/web/issues/908'), text);
    assert.ok(text.includes(`  1. ${PROOF_CHANGED_QUESTION} (continue, skip)`), text);
  });

  it('foedrum status says it on the batch line, with the proof it holds', () => {
    const { detail } = describeLane(held, '41-1');
    assert.ok(detail.includes('acme/web#908 changed after its approval'), detail);
    assert.ok(detail.includes(what), detail);
    assert.ok(detail.includes('prove'), detail);
  });

  it('the status comment and foedrum status say it waits for an answer, not a look at a failure', () => {
    const line = renderStatus(held).split('\n')[2] ?? '';
    assert.ok(line.startsWith('🔔 **Waiting for you**: answer a question: '), line);
    const [, , state] = statusRow(stateOf(held), held);
    assert.equal(state, 'waiting for you');
  });

  it('the status comment links the source issue and names continue and skip, not stop', () => {
    const text = renderStatus(held);
    assert.ok(text.includes('https://github.com/acme/web/issues/908'), text);
    assert.ok(text.includes(what), text);
    assert.match(text, /foedrum answer \S+ continue/);
    assert.match(text, /foedrum answer \S+ skip/);
    assert.doesNotMatch(text, /foedrum answer \S+ stop/);
  });

  it('types continue or skip as the forms of answer', () => {
    assert.deepStrictEqual(answerFormsOf(reason), ['continue', 'skip']);
  });

  it('carries the label of a batch that waits for an answer', () => {
    assert.equal(laneLabel(held), 'foedrum:awaiting-answer');
  });
});
