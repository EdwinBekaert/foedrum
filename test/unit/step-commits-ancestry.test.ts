// The places a rewind can put the batch that the Gauger's rounds tests leave out: on a line no round
// is on, and before any attempt started (ADR 1798a).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stepCommits } from '../../src/checks/step-commits.ts';
import { isAncestorOf, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders } from '../helpers/events.ts';
import { batchOf, deadlineAt } from '../helpers/rewind-events.ts';
import { rewoundAt, succeededAt } from '../helpers/started-attempts.ts';

const sha = (letter: string): string => letter.repeat(40);
const START = sha('a');
const TIP = sha('b');
const ELSEWHERE = sha('c');

describe('stepCommits: rounds a rewind may not place', () => {
  it('leaves out a round that the commit a rewind put the batch at is on no line with', async () => {
    const asked: [string, string][] = [];
    const history = { ...lineOf(START, TIP), [ELSEWHERE]: START };
    const ancestry = isAncestorOf(history);
    const batch = batchOf([...succeededAt('gauge', 1, START, TIP), rewoundAt('gauge', ELSEWHERE)]);
    const rounds = await stepCommits(batch, 'gauge', (commit, of) => {
      asked.push([commit, of]);
      return ancestry(commit, of);
    });
    assert.equal(rounds, undefined);
    // The round starts on the line to the commit, but its tip is neither before nor after it.
    assert.deepEqual(asked, [
      [START, ELSEWHERE],
      [TIP, ELSEWHERE],
      [ELSEWHERE, TIP],
    ]);
  });

  it('asks git nothing about a round of a batch rewound before any attempt started', async () => {
    const batch = batchOf([
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'implement',
        attempt: 1,
        deadlineAt,
      }),
      rewoundAt('implement', START),
      ...succeededAt('gauge', 1, START, TIP),
    ]);
    const rounds = await stepCommits(batch, 'gauge', () => Promise.reject(new Error('asked')));
    assert.deepEqual(rounds, [{ from: START, to: TIP }]);
  });
});
