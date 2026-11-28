// A Brett attempt whose out doc holds no mutants runs nothing, with no round before it (ADR 0441).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';

const refused = () => {
  throw new Error('nothing is read or run for an attempt with no mutants');
};

describe('mutated, an out doc without mutants (ADR 0441)', () => {
  it('ends as the brewer ended, and reads and runs nothing', async () => {
    const end: AttemptEnd = {
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Brewed' } },
    };
    const runner: BrewerRunner = {
      start: () => ({ ended: Promise.resolve(end), stop: () => {} }),
      progress: () => undefined,
    };
    const wrapped = mutated({
      runner,
      state: () => fold([]),
      mutates: () => true,
      git: refused,
      clone: refused,
      testMap: refused,
      tree: refused,
      testRun: refused,
    });
    const ref = { batchId: '12-1', stepId: 'brett', attempt: 1 };
    const limits = { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: true };
    assert.deepStrictEqual(await wrapped.start({ ref, limits }).ended, end);
  });
});
