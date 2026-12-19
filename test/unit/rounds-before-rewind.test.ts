// The taste round a rewound Cellarman is given the findings of (#1935): the latest one that ended
// with findings before the rewind, with the children of its parallel group.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { roundsBeforeRewind } from '../../src/brewers/attempt-rounds.ts';
import { ASKS_CHANGES, blockedBy } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { eventBuilders } from '../helpers/events.ts';
import { attemptOf, batchOf, deadlineAt, rewoundTo } from '../helpers/rewind-events.ts';

const finding = (why: string): TastingFinding => ({
  file: 'src/wait.ts',
  line: 12,
  severity: 'major',
  why,
  introduced: true,
  confidence: 0.9,
});

/** An attempt of the Taster `stepId` that asked for changes, with its findings. */
const asksChanges = (stepId: string, attempt: number, whys: readonly string[]): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started'](ref),
    eventBuilders['step.finished']({
      ...ref,
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: `${blockedBy('findings')}${ASKS_CHANGES}`,
      },
      findings: { kept: whys.map(finding), more: 0 },
    }),
  ];
};

describe('roundsBeforeRewind (#1935)', () => {
  // Fed with the steps out of the order they ran in.
  const tasters = ['taste-b', 'taste-a'];

  it('gives the children of the group that ran together, not the round before them, of a rewound attempt that has not started', () => {
    const batch = batchOf([
      ...asksChanges('taste-a', 1, ['Old finding of a']),
      ...attemptOf('implement', 1),
      ...asksChanges('taste-a', 2, ['Finding of a']),
      ...asksChanges('taste-b', 2, ['Finding of b']),
      rewoundTo('implement'),
    ]);
    const tasted = roundsBeforeRewind(batch, tasters);
    assert.equal(tasted?.from, 'taste-b');
    assert.deepStrictEqual(
      tasted?.rounds.map(({ step }) => step),
      ['taste-a#2', 'taste-b#2'],
    );
  });

  it('finds no round in a batch no attempt of which started: its path is empty', () => {
    const batch = batchOf([
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'taste-a',
        attempt: 1,
        deadlineAt,
      }),
    ]);
    assert.ok(batch.path === undefined);
    assert.equal(roundsBeforeRewind(batch, tasters), undefined);
  });

  it('gives nothing when no round before the rewind asked for changes', () => {
    const batch = batchOf([...attemptOf('implement', 1), rewoundTo('implement')]);
    assert.equal(roundsBeforeRewind(batch, tasters), undefined);
  });
});
