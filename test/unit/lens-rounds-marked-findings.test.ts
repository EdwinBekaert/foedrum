// How many marks of a Taster's step are filed across its rounds (`markedFindings`): the merge brief
// lists ten findings of a step, the latest round's first and then the marks of the others, and a
// step files no more marks than it lists (ADR 1755). Pure: events folded into a batch.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { markedFindings } from '../../src/engine/lens-rounds.ts';
import {
  approved,
  attempt,
  blocked,
  type Found,
  finding,
  kept,
  ordered,
} from '../helpers/lens-events.ts';

/** `count` findings marked as there before the change, in `src/<prefix><n>.ts`. */
const marks = (prefix: string, count: number): Found[] =>
  Array.from({ length: count }, (_, at) => ({
    ...finding(`src/${prefix}${at + 1}.ts`, 9),
    introduced: false,
  }));

/** The marks filed of step `taste` of batch b1, whose attempts ran `outcomes` in turn. */
const filedOf = (
  ...outcomes: { outcome: Parameters<typeof attempt>[3]; found?: Found[] }[]
): boolean[][] => {
  const events = outcomes.flatMap(({ outcome, found }, at) =>
    attempt(
      'b1',
      'taste',
      at + 1,
      outcome,
      found === undefined ? {} : { findings: kept(0, ...found) },
    ),
  );
  const batch = fold([...ordered('b1', 7, 'plain'), ...events]).batches.get('b1');
  assert.ok(batch !== undefined);
  return markedFindings(batch, 'taste').filed;
};

const count = (round: boolean[] | undefined): number => round?.filter(Boolean).length ?? 0;

describe('markedFindings: the marks a step files across its rounds', () => {
  it('files the latest round’s mark and nine of an earlier round’s ten', () => {
    const filed = filedOf(
      { outcome: approved(marks('old', 10)) },
      { outcome: approved(marks('new', 1)) },
    );
    assert.equal(count(filed[1]), 1);
    assert.deepEqual(filed[0], [...Array.from({ length: 9 }, () => true), false]);
  });

  it('files none of an earlier round when the latest round lists ten findings', () => {
    const filed = filedOf(
      { outcome: approved(marks('old', 1)) },
      { outcome: approved(marks('new', 12)) },
    );
    assert.deepEqual(filed[0], [false]);
    assert.deepEqual(filed[1], [
      ...Array.from({ length: 10 }, () => true),
      ...Array.from({ length: 2 }, () => false),
    ]);
  });

  it('files up to ten marks of the earlier rounds when the latest attempt left no approval', () => {
    const filed = filedOf(
      { outcome: approved(marks('old', 11)) },
      { outcome: blocked, found: marks('new', 3) },
    );
    assert.equal(count(filed[0]), 10);
    assert.equal(filed[0]?.[10], false);
    assert.deepEqual(filed[1], [false, false, false]);
  });
});
