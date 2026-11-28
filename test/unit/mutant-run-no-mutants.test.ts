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

  it('ends as the brewer ended for an empty list of mutants with no round before it, though its attempt has a worktree to run', async () => {
    const end: AttemptEnd = {
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Brewed', mutants: [] } },
    };
    const runner: BrewerRunner = {
      start: () => ({ ended: Promise.resolve(end), stop: () => {} }),
      progress: () => undefined,
    };
    const deadlineAt = '2026-11-03T12:20:00.000Z';
    const at = { batchId: '12-1', stepId: 'brett', attempt: 1 };
    const worktree = {
      repo: 'acme/api',
      path: '/work/brett',
      branch: 'foedrum/12-1/brett',
      commit: 'c'.repeat(40),
    };
    const started = fold([
      { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
      {
        type: 'batch.recipe_chosen',
        batchId: '12-1',
        recipe: 'taste',
        reason: 'l',
        source: 'label',
      },
      { type: 'step.scheduled', ...at, deadlineAt },
      { type: 'step.started', ...at, worktree },
    ]);
    // A call is recorded before it is refused: a refusal alone ends the same, since a run that
    // throws keeps the attempt's own end when it has no mutants.
    const asked: string[] = [];
    const recorded = (name: string) => () => {
      asked.push(name);
      return refused();
    };
    const wrapped = mutated({
      runner,
      state: () => started,
      mutates: () => true,
      git: recorded('git'),
      clone: recorded('clone'),
      testMap: recorded('testMap'),
      tree: recorded('tree'),
      testRun: recorded('testRun'),
    });
    const ref = { batchId: '12-1', stepId: 'brett', attempt: 1 };
    const limits = { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: true };
    assert.deepStrictEqual(await wrapped.start({ ref, limits }).ended, end);
    assert.deepStrictEqual(asked, []);
  });
});
