// Where a rewind puts the batch past commits of a step that no recorded tip ends (#1930), read
// through `stepCommits` itself: the ranges the testsUnchanged guard keeps the step's lines in.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stepCommits } from '../../src/checks/step-commits.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { isAncestorOf, lineOf, type Parents } from '../helpers/commit-history.ts';
import { eventBuilders } from '../helpers/events.ts';
import { batchOf, deadlineAt, rewoundTo } from '../helpers/rewind-events.ts';

const START = 'a'.repeat(40);
const FIRST_TIP = 'b'.repeat(40);
/** The code the Cellarman committed after the Gauger's first round. */
const CODE = 'c'.repeat(40);
/** Where the Gauger's second round left its commits, with no tip recorded. */
const LEFT = 'd'.repeat(40);
const LATER = 'e'.repeat(40);
const FINAL = 'f'.repeat(40);
const SIDE = '9'.repeat(40);
const at = '2026-10-15T12:00:00.000Z';

/** An attempt of `stepId` that started at `commit`; it ends as `outcome` unless it has none. */
const attempt = (
  stepId: string,
  number: number,
  commit: string,
  outcome?: StepOutcome,
  tip?: string,
  how: { retry?: true; answered?: true } = {},
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: number };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt, ...how }),
    eventBuilders['step.started']({
      at,
      ...ref,
      worktree: {
        repo: 'acme/api',
        path: `/work/acme.api/attempts/12-1/${stepId}/${number}`,
        branch: `foedrum/12-1/${stepId}/${number}`,
        commit,
      },
    }),
    ...(outcome === undefined
      ? []
      : [
          eventBuilders['step.finished']({
            at,
            ...ref,
            outcome,
            ...(tip === undefined ? {} : { tip }),
          }),
        ]),
  ];
};

const succeeded: StepOutcome = { kind: 'succeeded', output: null };
const cancelled: StepOutcome = { kind: 'cancelled' };

const commitsAfter = (events: Event[], history: Parents, asked: [string, string][] = []) =>
  stepCommits(batchOf(events), 'gauge', (commit, of) => {
    asked.push([commit, of]);
    return isAncestorOf(history)(commit, of);
  });

describe('stepCommits after a rewind past a round with no tip (#1930)', () => {
  const roundOne = attempt('gauge', 1, START, succeeded, FIRST_TIP);
  /** The Cellarman's attempt, then a person's rewind to it that put the batch at `put`. */
  const rewoundAt = (put: string): Event[] => [
    ...attempt('implement', 1, FIRST_TIP, succeeded),
    rewoundTo('implement', undefined, put),
  ];
  const line = lineOf(START, FIRST_TIP, CODE, LEFT, LATER);

  it('keeps a round a stop cancelled from where it started to where the rewind put the batch, leaving out the code before it', async () => {
    const commits = await commitsAfter(
      [...roundOne, ...attempt('gauge', 2, CODE, cancelled), ...rewoundAt(LEFT)],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LEFT },
    ]);
  });

  it('keeps a round that succeeded but recorded no tip from where it started to where the rewind put the batch', async () => {
    const commits = await commitsAfter(
      [...roundOne, ...attempt('gauge', 2, CODE, succeeded), ...rewoundAt(LEFT)],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LEFT },
    ]);
  });

  it('starts the range at the last round of the step when the round with no tip started at its tip', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('implement', 1, FIRST_TIP, succeeded),
        ...attempt('gauge', 2, FIRST_TIP, cancelled),
        rewoundTo('implement', undefined, LEFT),
      ],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: FIRST_TIP, to: LEFT },
    ]);
  });

  it('keeps one range for a round with no tip whose retry and answer ended with none too', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('gauge', 2, CODE, cancelled),
        ...attempt('gauge', 3, LEFT, cancelled, undefined, { answered: true }),
        ...attempt('gauge', 4, LEFT, cancelled, undefined, { retry: true }),
        ...rewoundAt(LATER),
      ],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LATER },
    ]);
  });

  it('ends a round with no tip at the attempt after its last retry, not at the retry it began', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('gauge', 2, CODE, cancelled),
        ...attempt('gauge', 3, CODE, cancelled, undefined, { retry: true }),
        ...attempt('implement', 1, LEFT, succeeded),
        rewoundTo('implement', undefined, LATER),
      ],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LEFT },
    ]);
  });

  it('keeps no commit of a round with no tip when the next attempt started where the round did', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('implement', 1, FIRST_TIP, succeeded),
        ...attempt('gauge', 2, FIRST_TIP, cancelled),
        ...attempt('implement', 2, FIRST_TIP, succeeded),
        ...attempt('gauge', 3, LEFT, cancelled),
        rewoundTo('implement', undefined, LATER),
      ],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: LEFT, to: LATER },
    ]);
  });

  it('keeps each of two rounds with no tip that follow one another, the first up to where the second started', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('gauge', 2, CODE, cancelled),
        ...attempt('gauge', 3, LEFT, cancelled),
        ...rewoundAt(LATER),
      ],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LEFT },
      { from: LEFT, to: LATER },
    ]);
  });

  it('keeps an earlier round with no tip up to where the next step started, leaving out that step code', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('gauge', 2, CODE, cancelled),
        ...attempt('implement', 1, LEFT, succeeded),
        ...attempt('gauge', 3, LATER, cancelled),
        rewoundTo('implement', undefined, FINAL),
      ],
      lineOf(START, FIRST_TIP, CODE, LEFT, LATER, FINAL),
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LEFT },
      { from: LATER, to: FINAL },
    ]);
  });

  it('keeps a round with no tip up to where the next attempt started when the rewind went to a step the batch never scheduled (#1935)', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('gauge', 2, CODE, cancelled),
        ...attempt('implement', 1, LEFT, succeeded),
        rewoundTo('green', undefined, LATER),
      ],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LEFT },
    ]);
  });

  it('keeps the rounds of the run after a rewind to a step never scheduled, once its first attempt ran (#1935)', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('implement', 1, FIRST_TIP, succeeded),
        rewoundTo('green', undefined, CODE),
        ...attempt('green', 1, CODE, succeeded),
        ...attempt('gauge', 2, CODE, succeeded, LATER),
      ],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LATER },
    ]);
  });

  it('ends a round with no tip where the rewind put the batch when that lies before the next attempt started', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('implement', 1, FIRST_TIP, succeeded),
        ...attempt('gauge', 2, CODE, cancelled),
        ...attempt('gauge', 3, LATER, cancelled),
        rewoundTo('implement', undefined, LEFT),
      ],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LEFT },
    ]);
  });

  it('adds no range when the rewind put the batch at the last round tip, before the round with no tip', async () => {
    const commits = await commitsAfter(
      [...roundOne, ...attempt('gauge', 2, CODE, cancelled), ...rewoundAt(FIRST_TIP)],
      line,
    );
    assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
  });

  it('adds no range for a round with no tip that started on another line than the rewind put the batch on', async () => {
    const commits = await commitsAfter(
      [...roundOne, ...attempt('gauge', 2, SIDE, cancelled), ...rewoundAt(LEFT)],
      { ...line, [SIDE]: FIRST_TIP },
    );
    assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
  });

  it('adds no range for a failed attempt of a round that did succeed, which started before the round tip', async () => {
    const commits = await commitsAfter(
      [
        ...attempt('gauge', 1, START, cancelled),
        ...attempt('gauge', 2, START, succeeded, FIRST_TIP),
        ...rewoundAt(LEFT),
      ],
      line,
    );
    assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
  });

  it('asks nothing of a round with no tip that began after the rewind, which is of the run after it', async () => {
    const asked: [string, string][] = [];
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('implement', 1, FIRST_TIP, succeeded),
        rewoundTo('gauge', undefined, CODE),
        ...attempt('gauge', 2, CODE, cancelled),
      ],
      line,
      asked,
    );
    assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
    // Only the cut of the first round asks: its start, then its tip, against where the rewind put the batch.
    assert.deepEqual(asked, [
      [START, CODE],
      [FIRST_TIP, CODE],
    ]);
  });

  it('keeps a round with no tip before the round a rewind to the step scheduled, which ends the span at its own tip', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('implement', 1, FIRST_TIP, succeeded),
        ...attempt('gauge', 2, CODE, cancelled),
        rewoundTo('gauge', undefined, LEFT),
        ...attempt('gauge', 3, LEFT, succeeded, LATER),
      ],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LEFT },
      { from: LEFT, to: LATER },
    ]);
  });

  it('keeps a round with no tip that started at the tip of the round before it, before the round a rewind to the step scheduled', async () => {
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('gauge', 2, FIRST_TIP, cancelled),
        rewoundTo('gauge', undefined, CODE),
        ...attempt('gauge', 3, CODE, succeeded, LATER),
      ],
      line,
    );
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: FIRST_TIP, to: CODE },
      { from: CODE, to: LATER },
    ]);
  });

  it('passes over a path entry that names no attempt or one that never started when it looks for where the next attempt started', async () => {
    const batch = batchOf([
      ...roundOne,
      ...attempt('gauge', 2, CODE, cancelled),
      ...attempt('implement', 1, FIRST_TIP, succeeded),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'implement',
        attempt: 2,
        deadlineAt,
      }),
      rewoundTo('implement', undefined, LEFT),
    ]);
    const [roundA, cancelledRound, implement] = batch.path ?? [];
    assert.ok(roundA !== undefined && cancelledRound !== undefined && implement !== undefined);
    const crowded = {
      ...batch,
      path: [
        roundA,
        cancelledRound,
        { stepId: 'brew', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
        implement,
      ],
      runFrom: 5,
    };
    const commits = await stepCommits(crowded, 'gauge', isAncestorOf(line));
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: CODE, to: LEFT },
    ]);
  });

  it('ignores an attempt of the step that has not ended, and one that ended with no worktree', async () => {
    const ref = { batchId: '12-1', stepId: 'gauge', attempt: 3 };
    const commits = await commitsAfter(
      [
        ...roundOne,
        ...attempt('gauge', 2, CODE),
        eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
        eventBuilders['step.started']({ ...ref }),
        eventBuilders['step.finished']({ ...ref, outcome: cancelled }),
        ...rewoundAt(LEFT),
      ],
      line,
    );
    assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
  });
});
