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
import {
  addSurvivor,
  passing,
  proveSurvivorRound,
  ran,
  strengthened,
  testFile,
} from '../helpers/later-round-proof.ts';
import {
  appended,
  fileText,
  junitMap,
  junitTests,
  newFile,
  noKill,
  tapTests,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';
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

describe('a survivor round with no test for the unchanged test files to declare', () => {
  it('reads none of them, so one that cannot be read does not block the step', async () => {
    const end = await proveSurvivorRound({
      round: strengthened,
      listed: ['src/add.mjs', testFile, floorFile],
      unreadableAtStart: floorFile,
      mutated: ({ content }) =>
        ran([
          {
            ...passing('adds two numbers'),
            result: content.includes('a - b') ? 'failed' : 'passed',
          },
        ]),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });
});

describe('a round with testFiles beside an unchanged test file of an older namesake', () => {
  const zero = ['def test_zero():', '    assert add(0, 0) == 0'];
  const far = ['def test_far():', '    assert add(0, 2) == 2'];
  const addFile = 'tests/test_add.py';
  const farFile = 'tests/test_far.py';
  const newTestFile = 'tests/test_new.py';

  /**
   * The proof of a round on the Cellarman's code that writes `lines` into a file of their own, which
   * reports `name`; `held` lists more files, unchanged since before the round.
   */
  const prove = (lines: readonly string[], name: string, held: Record<string, object> = {}) =>
    proveSurvivorRound({
      from: 'implement',
      first: newFile(addFile, zero),
      round: newFile(newTestFile, lines),
      files: {
        [addFile]: { before: fileText(zero), after: fileText(zero) },
        [farFile]: { before: fileText(far), after: fileText(far) },
        [newTestFile]: { after: fileText(lines) },
        ...(held as Record<string, { after: string }>),
      },
      listed: ['src/add.mjs', addFile, farFile, newTestFile, ...Object.keys(held)],
      atBase: ['src/add.mjs'],
      testFiles: 'pytest {files}',
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: junitTests(
        testsuite(
          'pytest',
          testcase({ classname: 'tests.test_add', name: 'test_zero' }),
          testcase({ classname: 'tests.test_new', name }),
        ),
      ),
    });

  // No line declares the test by its name, so the files the round left alone are searched.
  const built = ['def check():', '    assert add(0, 2) == 2', "globals()['test_' + 'far'] = check"];

  it('counts its test as added when the run skips the file of the namesake', async () => {
    const end = await prove(built, 'test_far');
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('takes its test for no added one when the run loads the file of the namesake', async () => {
    const end = await prove(['from tests.test_far import add', ...built], 'test_far');
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /no test fails/);
  });

  it('reads no loadable file with no merge and no test to search for', async () => {
    const written = ['def test_more():', '    assert add(1, 1) == 2'];
    // Listed, and held by no commit.
    const end = await prove(written, 'test_more', { 'tests/shared.py': {} });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });
});

describe('a test file the survivor round changed, beside the unchanged ones', () => {
  it('is not searched again, so a namesake added through a shared function counts as added', async () => {
    const lines = [
      'const zeros = () => {',
      "  it('holds zero', () => assert.equal(add(0, 0), 0));",
      '};',
      "describe('whole numbers', zeros);",
      "test('adds two numbers', () => {",
      '  assert.equal(add(1, 2), 3);',
      '});',
    ];
    // No line the round adds declares the second `holds zero`, which no survivor fails.
    const { round, after } = appended(testFile, lines, ["describe('negative numbers', zeros);"]);
    const report = (failsIn?: string) =>
      tapTests(
        ...['whole numbers', 'negative numbers'].map((name) => ({
          name,
          of: [{ name: 'holds zero' }],
        })),
        {
          name: 'adds two numbers',
          ...(failsIn === undefined ? {} : { failsAt: { file: join(failsIn, testFile), line: 5 } }),
        },
      );
    const end = await proveSurvivorRound({
      first: newFile(testFile, lines),
      round,
      files: { [testFile]: { before: fileText(lines), after } },
      onCode: report(),
      mutated: ({ path }) => ran(report(path)),
    });
    assert.deepEqual(end.ending, noKill);
  });
});

describe('a source file with a method named as a test the survivor round added', () => {
  it('is not searched for that test, so the kill of an older test does not prove the round', async () => {
    const path = 'tests/test_client.py';
    const source = 'src/client.py';
    const lines = [
      'import unittest',
      'from src.client import Client',
      '',
      'def test_ping():',
      '    assert Client().ping()',
    ];
    // The added class inherits its test from the source class, so no line the round adds declares it.
    const { round, after } = appended(path, lines, [
      '',
      'class TestConnection(Client, unittest.TestCase):',
      '    pass',
    ]);
    const method = fileText([
      'class Client:',
      '    def test_connection(self):',
      '        assert self.ping()',
    ]);
    const report = (pingFails: boolean) =>
      junitTests(
        testsuite(
          'pytest',
          testcase({
            classname: 'tests.test_client',
            name: 'test_ping',
            ...(pingFails ? { failure: { message: 'assert False is True' } } : {}),
          }),
          testcase({ classname: 'tests.test_client.TestConnection', name: 'test_connection' }),
        ),
      );
    const end = await proveSurvivorRound({
      first: newFile(path, lines),
      round,
      files: {
        [path]: { before: fileText(lines), after },
        [source]: { before: method, after: method },
      },
      listed: ['src/add.mjs', source, path],
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: report(false),
      mutated: () => ran(report(true)),
    });
    assert.deepEqual(end.ending, noKill);
  });
});
