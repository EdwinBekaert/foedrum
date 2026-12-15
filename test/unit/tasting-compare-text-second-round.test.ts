// The round after the brewer tightened the text, when the brewer also edited a lens the first round
// did not measure, or undid the edit that steered the first round's cases (ADR 1770). Pure: the
// tasting comparison is a fake that answers with scripted findings.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type MeasuredText, measureText } from '../../scripts/tasting-compare/text.ts';
import {
  ACCEPTANCE,
  ANSWER,
  BRIEF,
  CORRECTNESS,
  fake,
  KEYS,
  NEVER,
  ROUTE,
  type Script,
} from '../helpers/text-comparison.ts';

const input = (changed: readonly string[], before?: MeasuredText) => ({
  changed,
  keys: KEYS,
  runs: 3,
  ...(before === undefined ? {} : { before }),
});

/** The first round changed the correctness lens only, and the new text missed one of its defects. */
const firstRound = async (): Promise<MeasuredText> => {
  const result = await measureText(
    input([CORRECTNESS]),
    fake({
      old: { 'stale-list': [[ROUTE], [], []] },
      new: { 'stale-list': [[ROUTE], [ROUTE], []] },
    }).compare,
  );
  assert.ok(result.kind === 'measured', JSON.stringify(result));
  return result;
};

describe('measureText: a lens the brewer edited in its round', () => {
  const SECOND: Script = {
    old: { 'answer-refusal': [[ANSWER], [], []] },
    new: { 'stale-list': [[ROUTE, BRIEF], [], []], 'answer-refusal': [[ANSWER], [ANSWER], []] },
  };

  it("measures the cases of the new lens with both versions, and the first round's missed case with the new text", async () => {
    const before = await firstRound();
    assert.deepEqual(before.missed, ['stale-list']);
    const { compare, calls } = fake(SECOND);
    const result = await measureText(input([CORRECTNESS, ACCEPTANCE], before), compare);
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(calls, [
      { version: 'old', cases: ['answer-refusal'], runs: 3, blinded: true },
      { version: 'new', cases: ['stale-list', 'answer-refusal'], runs: 3, blinded: true },
    ]);
    assert.deepEqual(result.cases, ['stale-list', 'answer-refusal']);
    assert.equal(result.defects, 3);
    assert.equal(result.records.old.filter(({ setup }) => setup === 'stale-list').length, 3);
    assert.equal(result.records.old.filter(({ setup }) => setup === 'answer-refusal').length, 3);
    assert.deepEqual(result.old, { perRun: [2, 0, 0], lowest: 0, highest: 2 });
    assert.deepEqual(result.new, { perRun: [3, 1, 0], lowest: 0, highest: 3 });
    assert.match(result.report, /^Measured stale-list, answer-refusal:/);
  });

  it('measures the old text of no case the first round measured', async () => {
    const before = await firstRound();
    const { compare, calls } = fake(NEVER);
    await measureText(input([CORRECTNESS], before), compare);
    assert.deepEqual(
      calls.map(({ version }) => version),
      ['new'],
    );
  });

  it('reports no case of a lens the brewer no longer edits, and keeps no missed one of it', async () => {
    const before = await firstRound();
    const { compare, calls } = fake(NEVER);
    const result = await measureText(input([ACCEPTANCE], before), compare);
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(result.cases, ['answer-refusal']);
    assert.deepEqual(result.missed, ['answer-refusal']);
    assert.deepEqual(
      calls.map(({ version, cases }) => [version, ...cases]),
      [
        ['old', 'answer-refusal'],
        ['new', 'answer-refusal'],
      ],
    );
  });

  it('is skipped when the brewer undid every edit that steered a case', async () => {
    const before = await firstRound();
    const { compare, calls } = fake(NEVER);
    const result = await measureText(input(['defaults/brewers/scribe.md'], before), compare);
    assert.equal(result.kind, 'skipped');
    assert.equal(calls.length, 0);
  });
});
