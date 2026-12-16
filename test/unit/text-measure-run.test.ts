// Which run of a measuring step may read the first measuring a round sent back (ADR 1770): the
// run since the batch's latest rewind or recipe choice, never one before it.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import { type MeasuredText, measureText } from '../../src/checks/text-measure.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { orderedBatch } from '../helpers/guard-attempts.ts';
import { ACCEPTANCE, CORRECTNESS, fake, IMPROVED, KEYS } from '../helpers/text-comparison.ts';

const measures: StepChecks = {
  find: () => [],
  any: () => true,
  proves: () => undefined,
  redProof: () => undefined,
  measures: () => true,
};

/** Attempt `attempt` of the measuring step of batch 12-1 scheduled and started on `commit`. */
const started = (attempt: number, commit = 'a'.repeat(40)): Event[] => {
  const ref = { batchId: '12-1', stepId: 'measure', attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-10-18T12:30:00.000Z' }),
    eventBuilders['step.started']({
      ...ref,
      worktree: {
        repo: 'acme/app',
        path: join('/work', 'acme.app', 'attempts', '12-1', 'measure', String(attempt)),
        branch: `foedrum/12-1/measure/${attempt}`,
        commit,
      },
    }),
  ];
};

/** The events of batch 12-1 with attempt `attempt` of its measuring step started. */
const measuring = (attempt: number): Event[] => [...orderedBatch, ...started(attempt)];

/** The state with attempt `attempt` started, in the run that began at attempt `runStart`. */
const stateOf = (attempt: number, runStart: number | undefined, events = measuring(attempt)) => {
  const state = fold(events);
  const batch = state.batches.get('12-1');
  assert.ok(batch !== undefined);
  const runStarts = runStart === undefined ? {} : { runStarts: { measure: runStart } };
  return { ...state, batches: new Map([['12-1', { ...batch, ...runStarts }]]) };
};

describe('createCheckRunner: the first measuring of a measuring step', () => {
  it('is not read by a run that began after the run that sent it back, though that run ended with no result', async () => {
    const first: MeasuredText = await (async () => {
      const result = await measureText(
        { changed: [CORRECTNESS, ACCEPTANCE], keys: KEYS, runs: 3 },
        fake(IMPROVED).compare,
      );
      assert.ok(result.kind === 'measured', JSON.stringify(result));
      return result;
    })();
    const answers = [
      {
        ending: { kind: 'failed' as const, retryable: false, reason: 'misses' },
        measuring: first,
        next: first,
      },
      { ending: { kind: 'failed' as const, retryable: true, reason: 'the comparison failed' } },
    ];
    const befores: (MeasuredText | undefined)[] = [];
    let state = stateOf(1, undefined);
    const runner = createCheckRunner({
      state: () => state,
      checks: measures,
      repositoryChecks: () => undefined,
      testReport: () => undefined,
      exec: () => Promise.reject(new Error('no command runs')),
      git: () => Promise.resolve({ code: 0, stdout: '', stderr: '' }),
      clone: () => join('/work', 'acme.app', 'clone.git'),
      env: { base: {}, forced: {} },
      clock: () => new Date('2026-10-18T12:00:00.000Z'),
      platform: 'linux',
      textMeasure: async (_worktree, before) => {
        befores.push(before);
        return answers[befores.length - 1] ?? { ending: { kind: 'succeeded', output: null } };
      },
    });
    const attempt = (n: number) =>
      runner.start({
        ref: { batchId: '12-1', stepId: 'measure', attempt: n },
        limits: { outDoc: { file: 'out.md', schema: undefined as never } },
      }).ended;
    // Attempt 1 sent the case back, and attempt 2, of the same run, read no result.
    await attempt(1);
    state = stateOf(2, undefined);
    await attempt(2);
    // A rewind then began a new run at attempt 3: its first attempt measures the text as it is.
    state = stateOf(3, 3);
    await attempt(3);
    assert.deepEqual(befores, [undefined, first, undefined]);
  });

  it("gives the attempt the commit the batch started from, which is the first attempt's, not its own", async () => {
    const bases: (string | undefined)[] = [];
    const runner = createCheckRunner({
      // Attempt 1 started on commit a, and attempt 2 on commit c, a commit its branch moved to.
      state: () => stateOf(2, undefined, [...measuring(1), ...started(2, 'c'.repeat(40))]),
      checks: measures,
      repositoryChecks: () => undefined,
      testReport: () => undefined,
      exec: () => Promise.reject(new Error('no command runs')),
      git: () => Promise.resolve({ code: 0, stdout: '', stderr: '' }),
      clone: () => join('/work', 'acme.app', 'clone.git'),
      env: { base: {}, forced: {} },
      clock: () => new Date('2026-10-18T12:00:00.000Z'),
      platform: 'linux',
      textMeasure: async (_worktree, _before, _signal, base) => {
        bases.push(base);
        return { ending: { kind: 'succeeded', output: null } };
      },
    });
    await runner.start({
      ref: { batchId: '12-1', stepId: 'measure', attempt: 2 },
      limits: { outDoc: { file: 'out.md', schema: undefined as never } },
    }).ended;
    assert.deepEqual(bases, ['a'.repeat(40)]);
  });
});
