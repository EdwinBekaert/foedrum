// The runner that names the findings of a Taster's end which the Gauger's tests guard keeps: its
// end carries their numbers in `ofGauger`, so `decide` can send them to the Gauger.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type KeptTests, markGaugerFindings } from '../../src/checks/kept-findings.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import type { AttemptProgress } from '../../src/engine/supervisor.ts';
import { defaultLimits } from '../helpers/brewing.ts';

const ref: AttemptRef = { batchId: 'b-7', stepId: 'taste', attempt: 3 };
const start: AttemptStart = { ref, limits: defaultLimits };

const found = (file: string | undefined, line: number | undefined) => ({
  ...(file === undefined ? {} : { file }),
  ...(line === undefined ? {} : { line }),
  severity: 'major' as const,
  why: 'the assertion cannot fail',
  introduced: true,
  confidence: 0.9,
});
const findings = [
  found('src/add.ts', 7),
  found('test/add.test.ts', 2),
  found(undefined, undefined),
  found('test/old.test.ts', 30),
];
const blocked: AttemptEnd = {
  ending: { kind: 'blocked', blockerKind: 'findings', summary: 'Changes asked for', findings },
};
const kept: KeptTests = {
  files: new Set(['test/old.test.ts']),
  lines: new Map([['test/add.test.ts', new Set([2])]]),
};

const progress: AttemptProgress = { lastProgressAt: new Date(7_000), turnsWithoutProgress: 4 };
/** A runner whose every attempt ends as `end`, and which reports `progress` for attempt `ref`. */
const runnerEnding = (end: AttemptEnd): BrewerRunner & { started: AttemptStart[] } => {
  const started: AttemptStart[] = [];
  return {
    started,
    start: (attempt) => {
      started.push(attempt);
      return { ended: Promise.resolve(end), stop: () => {} };
    },
    progress: (asked) => (asked.batchId === ref.batchId ? progress : undefined),
  };
};

/** The ends `markGaugerFindings` gives the attempt, and the attempts `keptOf` was asked about. */
const run = async (end: AttemptEnd, keptOf?: KeptTests) => {
  const asked: AttemptRef[] = [];
  const runner = markGaugerFindings({
    runner: runnerEnding(end),
    keptOf: async (attempt) => {
      asked.push(attempt);
      return keptOf;
    },
  });
  return { ended: await runner.start(start).ended, asked };
};

describe('markGaugerFindings (ADR 0528)', () => {
  it('names the findings of a Taster’s end that fall in the tests the guard keeps', async () => {
    const { ended, asked } = await run(blocked, kept);
    assert.deepEqual(ended.ending, { ...blocked.ending, ofGauger: [1, 3] });
    assert.deepEqual(asked, [ref]);
  });

  it('names none when the guard keeps no place any finding is in', async () => {
    const nothing: KeptTests = { files: new Set(), lines: new Map() };
    const { ended } = await run(blocked, nothing);
    assert.deepEqual(ended.ending, { ...blocked.ending, ofGauger: [] });
  });

  it('passes the end as it was when no kept tests are known for the attempt', async () => {
    const { ended, asked } = await run(blocked, undefined);
    assert.deepEqual(ended, blocked);
    assert.deepEqual(asked, [ref]);
  });

  it('passes a succeeded end as it was, without reading the kept tests', async () => {
    const done: AttemptEnd = { ending: { kind: 'succeeded', output: null } };
    const { ended, asked } = await run(done, kept);
    assert.deepEqual(ended, done);
    assert.deepEqual(asked, []);
  });

  it('passes an end blocked on another kind as it was, without reading the kept tests', async () => {
    const environment: AttemptEnd = {
      ending: { kind: 'blocked', blockerKind: 'environment', summary: 'No network', findings },
    };
    const { ended, asked } = await run(environment, kept);
    assert.deepEqual(ended, environment);
    assert.deepEqual(asked, []);
  });

  it('passes an end blocked on findings with none listed as it was', async () => {
    const bare: AttemptEnd = {
      ending: { kind: 'blocked', blockerKind: 'findings', summary: 'Changes asked for' },
    };
    const { ended } = await run(bare, kept);
    assert.deepEqual(ended, bare);
  });

  it('starts the attempt on the runner it wraps and reports that runner’s progress', () => {
    const inner = runnerEnding(blocked);
    const runner = markGaugerFindings({ runner: inner, keptOf: async () => kept });
    runner.start(start);
    assert.deepEqual(inner.started, [start]);
    assert.equal(runner.progress(ref), progress);
    assert.equal(runner.progress({ ...ref, batchId: 'b-8' }), undefined);
  });
});
