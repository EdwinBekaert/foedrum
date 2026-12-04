// The tests a Gauger named that a test run's reports hold under no name (ADR 0342): which run's
// word counts, and the line that says it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Attempt, Batch } from '../../src/engine/fold.ts';
import { unreportedLine, unreportedOf } from '../../src/engine/named-tests.ts';
import type { UnreportedTests } from '../../src/schemas/events.ts';

const at = '2026-11-12T12:00:00.000Z';
const missing: UnreportedTests = { tests: ['adds through the real tool'], more: 0 };
const other: UnreportedTests = { tests: ['subtracts'], more: 2 };
const allHeld: UnreportedTests = { tests: [], more: 0 };

const finished = (
  attempt: number,
  fields: { unreported?: UnreportedTests; recipe?: string } = {},
): Attempt => ({
  phase: 'finished',
  attempt,
  deadlineAt: at,
  startedAt: at,
  finishedAt: at,
  outcome: { kind: 'succeeded', output: null },
  ...fields,
});
const started = (attempt: number, fields: { recipe?: string } = {}): Attempt => ({
  phase: 'started',
  attempt,
  deadlineAt: at,
  startedAt: at,
  ...fields,
});

/** A batch whose `steps` ran each of their attempts in `path`'s order. */
const batchOf = (
  steps: Record<string, Attempt[]>,
  path: [string, number][] | undefined,
): Batch => ({
  id: '1-1',
  issue: 1,
  recipe: { name: 'nip', reason: 'label', source: 'label' },
  lane: { kind: 'brewing' },
  steps: new Map(
    Object.entries(steps).map(([id, attempts]) => [
      id,
      { id, inputs: [], attempts: new Map(attempts.map((each) => [each.attempt, each])) },
    ]),
  ),
  rewinds: [],
  ...(path === undefined ? {} : { path: path.map(([stepId, attempt]) => ({ stepId, attempt })) }),
});

describe('unreportedOf (ADR 0342)', () => {
  it('says nothing for a batch with no path: regression test', () => {
    assert.equal(unreportedOf(batchOf({}, undefined)), undefined);
    assert.equal(unreportedOf(batchOf({}, [])), undefined);
  });

  it('gives the step and the tests of a finished run that names some: regression test', () => {
    const batch = batchOf({ red: [finished(1, { unreported: missing })] }, [['red', 1]]);
    assert.deepEqual(unreportedOf(batch), { stepId: 'red', unreported: missing });
  });

  it('takes the latest run of the path, not the first: regression test', () => {
    const batch = batchOf(
      { red: [finished(1, { unreported: missing })], green: [finished(1, { unreported: other })] },
      [
        ['red', 1],
        ['green', 1],
      ],
    );
    assert.deepEqual(unreportedOf(batch), { stepId: 'green', unreported: other });
  });

  it('says nothing when the latest run reads every name held: regression test', () => {
    const batch = batchOf(
      {
        red: [finished(1, { unreported: missing })],
        green: [finished(1, { unreported: allHeld })],
      },
      [
        ['red', 1],
        ['green', 1],
      ],
    );
    assert.equal(unreportedOf(batch), undefined);
  });

  it('leaves the word of the run before when a later run read no reports: regression test', () => {
    const batch = batchOf({ red: [finished(1, { unreported: missing })], green: [finished(1)] }, [
      ['red', 1],
      ['green', 1],
    ]);
    assert.deepEqual(unreportedOf(batch), { stepId: 'red', unreported: missing });
  });

  it('passes by a later attempt that has not finished: regression test', () => {
    const batch = batchOf({ green: [finished(1, { unreported: missing }), started(2)] }, [
      ['green', 1],
      ['green', 2],
    ]);
    assert.deepEqual(unreportedOf(batch), { stepId: 'green', unreported: missing });
  });

  it('passes by a path entry whose step or attempt the batch does not hold: regression test', () => {
    const batch = batchOf({ red: [finished(1, { unreported: missing })] }, [
      ['red', 1],
      ['gone', 1],
      ['red', 9],
    ]);
    assert.deepEqual(unreportedOf(batch), { stepId: 'red', unreported: missing });
  });

  it('counts a run of any recipe when none is asked for: regression test', () => {
    const batch = batchOf({ red: [finished(1, { unreported: missing, recipe: 'old' })] }, [
      ['red', 1],
    ]);
    assert.deepEqual(unreportedOf(batch), { stepId: 'red', unreported: missing });
  });

  it('keeps to the runs scheduled under the recipe asked for: regression test', () => {
    const batch = batchOf(
      {
        red: [finished(1, { unreported: missing, recipe: 'old' })],
        green: [finished(1, { unreported: other, recipe: 'nip' })],
      },
      [
        ['red', 1],
        ['green', 1],
      ],
    );
    assert.deepEqual(unreportedOf(batch, 'nip'), { stepId: 'green', unreported: other });
    assert.deepEqual(unreportedOf(batch, 'old'), { stepId: 'red', unreported: missing });
    assert.equal(unreportedOf(batch, 'brew'), undefined);
  });

  it('passes by a run of another recipe after the one asked for: regression test', () => {
    const batch = batchOf(
      {
        red: [finished(1, { unreported: missing, recipe: 'nip' })],
        green: [finished(1, { unreported: allHeld, recipe: 'old' })],
      },
      [
        ['red', 1],
        ['green', 1],
      ],
    );
    assert.deepEqual(unreportedOf(batch, 'nip'), { stepId: 'red', unreported: missing });
  });

  it('passes by a run that recorded no recipe when one is asked for: regression test', () => {
    const batch = batchOf({ red: [finished(1, { unreported: missing })] }, [['red', 1]]);
    assert.equal(unreportedOf(batch, 'nip'), undefined);
  });
});

describe('unreportedLine (ADR 0342)', () => {
  const same = (name: string): string => name;

  it('names each test, comma between: regression test', () => {
    assert.equal(
      unreportedLine({ tests: ['adds', 'subtracts'], more: 0 }, same),
      'Not proven: the test run reports no test named: adds, subtracts',
    );
  });

  it('says how many more it leaves out: regression test', () => {
    assert.equal(
      unreportedLine({ tests: ['adds', 'subtracts'], more: 3 }, same),
      'Not proven: the test run reports no test named: adds, subtracts and 3 more',
    );
  });

  it('tells each name as its caller does: regression test', () => {
    assert.equal(
      unreportedLine(missing, (name) => `<${name.toUpperCase()}>`),
      'Not proven: the test run reports no test named: <ADDS THROUGH THE REAL TOOL>',
    );
  });

  it('never says a test did not run: regression test', () => {
    const line = unreportedLine(other, same);
    assert.doesNotMatch(line, /did not run|never ran|not run\b/i);
  });
});
