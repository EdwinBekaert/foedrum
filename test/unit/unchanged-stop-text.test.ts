// What a person reads of a batch that is Stuck because a brewer ended with nothing to change
// (#1689): the sentence leads with the brewer's reason, as `foedrum stuck` and serve's lasting line
// show it, and not as a divergence, which reads as a brewer that claims work it did not do. The
// reason is the brewer's text: a line break or a control character in it never breaks the line.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lastingLines } from '../../src/cli/serve-lines.ts';
import { stuckOn } from '../../src/cli/status.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import { calledAs, orderName } from '../../src/engine/claim-orders.ts';
import type { Batch, State } from '../../src/engine/fold.ts';
import { StuckReason } from '../../src/schemas/events.ts';
import { blockOf, isOneLineOf, partsOf, stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const OPTIONS = ['retry', 'skip', 'recipe', 'rewind', 'cancel'] as const;
const REASON = 'the tests already pass on the committed code';

/** The Stuck reason of a brewer that ended with nothing to change at `stepId`, as the schema reads it. */
const unchangedAt = (stepId: string, summary: string): StuckReason =>
  StuckReason.parse({ kind: 'blocked', stepId, blockerKind: 'unchanged', summary });

const batchOf = (reason: StuckReason): Batch => stuckBatch(reason, OPTIONS);

const none: State = stateOf();

/** Any control character, a line break among them. */
const CONTROL = /\p{Cc}/u;

/** The sentence of what happened that `foedrum stuck` gives the batch. */
const happenedOf = (batch: Batch): string => {
  const { happened } = partsOf(blockOf(formatStuck(stateOf(batch)), batch.id));
  assert.ok(happened !== undefined && happened.length > 0, 'foedrum stuck says no what happened');
  return happened;
};

describe('the Stuck reason of a brewer that ended with nothing to change (#1689)', () => {
  it('is a blocked reason of the kind `unchanged`, which the event schema accepts with the reason as its summary', () => {
    assert.deepStrictEqual(unchangedAt('gauge', REASON), {
      kind: 'blocked',
      stepId: 'gauge',
      blockerKind: 'unchanged',
      summary: REASON,
    });
  });
});

describe('the sentence of a stop with nothing to change (#1689)', () => {
  for (const stepId of ['gauge', 'implement', 'blend']) {
    it(`leads with the stop at ${stepId}, then "nothing to change", then the reason`, () => {
      const reason = unchangedAt(stepId, REASON);
      const batch = batchOf(reason);
      assert.equal(
        stuckOn(reason, calledAs(stateOf(batch), batch), batch),
        `stopped at ${stepId}: nothing to change: ${REASON}`,
      );
    });
  }

  it('is the sentence of what happened in foedrum stuck, with no divergence in the block', () => {
    const batch = batchOf(unchangedAt('gauge', REASON));
    assert.equal(happenedOf(batch), `stopped at gauge: nothing to change: ${REASON}`);
    const block = blockOf(formatStuck(stateOf(batch)), batch.id).join('\n');
    assert.ok(!block.includes('divergence'), block);
  });

  it('keeps the options of a stop: retry, skip, recipe, rewind and cancel, each with its command', () => {
    const batch = batchOf(unchangedAt('gauge', REASON));
    const { options } = partsOf(blockOf(formatStuck(stateOf(batch)), batch.id));
    for (const option of OPTIONS) {
      assert.ok(
        options.some((line) => line.startsWith(`foedrum ${option} 41`)),
        `no ${option} in ${options.join(' | ')}`,
      );
    }
  });

  it("is the line serve logs for the stop, after the order's name and that it is stuck, with (foedrum stuck)", () => {
    const batch = batchOf(unchangedAt('gauge', REASON));
    const state = stateOf(batch);
    const [line, ...more] = lastingLines(none, state);
    assert.equal(more.length, 0, more.join('\n'));
    assert.equal(
      line,
      // The batch's recipe has a column of its own after its name; this batch has none yet (#1970).
      `${orderName(state, batch)}  -  is stuck: stopped at gauge: nothing to change: ${REASON} (foedrum stuck)`,
    );
  });

  it('cuts a long reason as any sentence is cut, at about 120 characters before (foedrum stuck)', () => {
    const batch = batchOf(unchangedAt('gauge', `${REASON} `.repeat(8).trim()));
    const state = stateOf(batch);
    const [line = ''] = lastingLines(none, state);
    const shown = line.slice(`${orderName(state, batch)}  -  is stuck: `.length);
    assert.ok(
      shown.startsWith('stopped at gauge: nothing to change: the tests already pass'),
      shown,
    );
    assert.equal(isOneLineOf(shown, happenedOf(batch)), undefined, shown);
  });

  it('a divergence stop keeps its sentence, with the kind in brackets: regression test', () => {
    const reason: StuckReason = {
      kind: 'blocked',
      stepId: 'gauge',
      blockerKind: 'divergence',
      summary: REASON,
    };
    const batch = batchOf(reason);
    assert.equal(
      stuckOn(reason, calledAs(stateOf(batch), batch), batch),
      `blocked at gauge (divergence): ${REASON}`,
    );
  });
});

describe('the reason of a stop with nothing to change on one line (#1689)', () => {
  // The brewer's text: a line break, a tab, an escape and a bell inside it.
  const messy = 'the tests\nalready pass\t\u001b[31m on\u0007 the code\r\nand more';

  it('is one line in foedrum stuck, with the words of the reason and no control character', () => {
    const batch = batchOf(unchangedAt('gauge', messy));
    const block = blockOf(formatStuck(stateOf(batch)), batch.id);
    const { happened = '' } = partsOf(block);
    assert.ok(
      happened.startsWith('stopped at gauge: nothing to change: the tests already pass'),
      happened,
    );
    assert.ok(happened.includes('the code and more'), happened);
    for (const line of block) assert.ok(!CONTROL.test(line), JSON.stringify(line));
  });

  it("is one line in serve's lasting line, with the words of the reason and no control character", () => {
    const batch = batchOf(unchangedAt('gauge', messy));
    const lines = lastingLines(none, stateOf(batch));
    assert.equal(lines.length, 1, JSON.stringify(lines));
    const [line = ''] = lines;
    assert.ok(line.includes('stopped at gauge: nothing to change: the tests already pass'), line);
    assert.ok(line.includes('the code and more'), line);
    assert.ok(!CONTROL.test(line), JSON.stringify(line));
    assert.ok(line.endsWith('(foedrum stuck)'), line);
  });
});
