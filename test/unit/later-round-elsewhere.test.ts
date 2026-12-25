// The test files nothing changed, which a survivor round reads as it started for a test its report
// places at no line and no added line declares. On fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createMappedProof } from '../../src/checks/mapped-proof.ts';
import { readingOn } from '../../src/checks/setup.ts';
import { fold } from '../../src/engine/fold.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { gitOnHistory, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { addSurvivor, strengthened, testFile } from '../helpers/later-round-proof.ts';
import { tapTests } from '../helpers/later-round-reports.ts';
import { oneModuleMap } from '../helpers/red-proof-runner.ts';

const floorFile = 'test/floor.test.mjs';
const start = "test('adds two numbers', () => {\n  assert.equal(add(1, 2), 3);\n});\n";

/**
 * The red proof of the round that strengthened its one test, where git lists `floorFile` where the
 * round started and cannot read it there.
 */
const proveBesideUnreadable = async () => {
  const base = 'a'.repeat(40);
  const redStart = 'b'.repeat(40);
  const coded = 'c'.repeat(40);
  const deadlineAt = '2026-10-18T12:30:00.000Z';
  const { git: reading } = fakeGit((_cwd, args) => {
    if (args.at(-1) === `${coded}:${floorFile}`) return failed('fatal: bad object');
    if (args[0] === 'cat-file') return ok(start);
    if (args.includes('--diff-filter=D')) return ok('');
    if (args[0] === 'ls-tree') return ok(`${testFile}\0${floorFile}\0`);
    return ok(strengthened);
  });
  const { git } = gitOnHistory(lineOf(base, tipOf(1), coded, tipOf(2)), reading);
  const [scheduled, started] = attemptStartedAt('mutants', 1, coded);
  assert.ok(scheduled && started);
  const batch = fold([
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' }),
    ...attemptStartedAt('gauge', 1, base),
    scheduled,
    started,
    eventBuilders['step.finished']({
      batchId: '12-1',
      stepId: 'mutants',
      attempt: 1,
      outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): a mutant lived' },
      mutants: [addSurvivor],
    }),
    ...attemptStartedAt('gauge', 2, coded, { route: { from: 'mutants', why: 'findings' } }),
    ...attemptStartedAt('red', 1, redStart).slice(0, 2),
  ]).batches.get('12-1');
  assert.ok(batch);
  const { proveRed } = createMappedProof({
    git,
    clone: () => join('/work', 'clone.git'),
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
    }),
    platform: 'linux',
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
    reports: { clear: () => {}, read: () => ({ kind: 'missing' }) },
    testReportsOf: () => ({
      reports: [{ tests: tapTests({ name: 'adds two numbers' }, { name: 'floors' }), other: '' }],
    }),
    readingIn: (check, result) => readingOn(check, result, false),
    runCheck: async () => ({ exitCode: 0, stdout: '', stderr: '', output: '', durationMs: 0 }),
    prepare: () => undefined,
    testMap: {
      at: async () => oneModuleMap,
      reports: () => ({ paths: [] }),
      realPath: (path) => path,
      isFolder: () => false,
    },
    cellarman: (_recipe, stepId) => stepId === 'implement',
    scratch: {
      tree: () => async () => assert.fail('no survivor is run'),
      testRun: async () => assert.fail('no survivor is run'),
    },
  });
  const end = await proveRed(
    batch,
    { batchId: '12-1', stepId: 'red', attempt: 1 },
    {
      repo: 'acme/api',
      path: join('/work', 'red'),
      branch: 'foedrum/12-1/red/1',
      commit: redStart,
    },
    deadlineAt,
    'gauge',
    new AbortController().signal,
    async () => base,
  );
  return end.ending;
};

describe('a survivor round whose unchanged test files cannot be searched for a test', () => {
  it('ends blocked, naming the unchanged test file it cannot read', async () => {
    assert.deepEqual(await proveBesideUnreadable(), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `${floorFile} at ${'c'.repeat(40)} cannot be read: fatal: bad object`,
    });
  });
});
