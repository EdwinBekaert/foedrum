// A Brett attempt whose out doc holds no mutants runs nothing, with no round before it (ADR 0441).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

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

  const outputs: [string, { status: string; summary: string; mutants: string[] | string }][] = [
    ['an empty list of mutants', { status: 'done', summary: 'Brewed', mutants: [] }],
    // Brett's out doc schema reads no mutants from a string, so mutantsOf gives none.
    [
      'an out doc whose mutants cannot be read',
      { status: 'done', summary: 'Brewed', mutants: 'x' },
    ],
  ];
  for (const [what, output] of outputs) {
    it(`ends as the brewer ended for ${what} with no round before it, though its attempt has a worktree to run`, async () => {
      const end: AttemptEnd = {
        ending: { kind: 'succeeded', output },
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
        eventBuilders['batch.ordered']({
          batchId: '12-1',
          order: { issue: 12 },
          routeBy: deadlineAt,
        }),
        recipeChosenBy.label({ batchId: '12-1', recipe: 'taste', reason: 'l' }),
        eventBuilders['step.scheduled']({ ...at, deadlineAt }),
        eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...at, worktree }),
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
  }
});
