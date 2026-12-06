// The tests the Gauger named, compared with the reports of a run narrowed to the change since the
// passing green's tree (ADR 1506): which names live in the files the run ran, and what the record
// holds when a report, the Gauger's commits or a name's place cannot be read, through injected
// module reports and git: no process, no file.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TreeIn } from '../../src/checks/check-runner.ts';
import type { ModuleReports, StepMaps } from '../../src/checks/module-reports.ts';
import { namedInFiles } from '../../src/checks/named-tests.ts';
import { createNamesSince } from '../../src/checks/names-since.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { fold, foldedBatch } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import { parseDiff } from '../../src/formats/unified-diff.ts';
import type { Event, GravityReading } from '../../src/schemas/events.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';
import { worktreeAttempt } from '../helpers/worktree-attempt-events.ts';

const start = 'a'.repeat(40);
const gaugeTip = 'e'.repeat(40);
const tree: TreeIn = { repo: 'acme/api', path: join('/work', 'acme.api', 'green', '2') };
const ADDS = 'adds two numbers';
const SUBTRACTS = 'subtracts two numbers';

const addedIn = (file: string, ...names: string[]): string =>
  [
    `diff --git a/${file} b/${file}`,
    '--- /dev/null',
    `+++ b/${file}`,
    `@@ -0,0 +1,${names.length} @@`,
    ...names.map((name) => `+it('${name}', () => {});`),
    '',
  ].join('\n');
// The Gauger's commit: ADDS in test/calc.test.ts, SUBTRACTS in test/other.test.ts.
const gauged = addedIn('test/calc.test.ts', ADDS) + addedIn('test/other.test.ts', SUBTRACTS);

const web: TestMapModule = {
  name: 'web',
  code: ['src/**'],
  tests: { paths: ['test/**'] },
  testReport: { format: 'tap', path: 'tap.txt' },
  coverage: 'none',
};
const mapOf = (...modules: TestMapModule[]): MapRead => ({
  kind: 'map',
  map: { derivedFrom: { globs: ['**/package.json'], paths: [] }, modules },
});
const maps = (...modules: TestMapModule[]): StepMaps => ({
  base: start,
  before: mapOf(...modules),
  after: mapOf(...modules),
});

const checks: StepChecks = {
  find: () => undefined,
  any: () => false,
  proves: () => undefined,
  redProof: (recipe) => (recipe === 'pale' ? { id: 'red', of: 'gauge' } : undefined),
};

const reading: GravityReading = {
  result: 'exited',
  durationMs: 0,
  check: 'test',
  command: 'npm test',
  exitCode: 0,
  tail: '',
};
const passing = (): AttemptEnd => ({
  ending: { kind: 'succeeded', output: null },
  readings: [reading],
});

/** The batch whose Gauger named `tests`, its tip recorded unless `tip` is null; the earlier green's record `earlier`. */
const batchOf = ({
  tests = [ADDS, SUBTRACTS],
  tip = gaugeTip as string | null,
  earlier,
  recipe = true,
}: {
  tests?: string[];
  tip?: string | null;
  earlier?: string[];
  recipe?: boolean;
} = {}) =>
  foldedBatch(
    fold([
      {
        type: 'batch.ordered',
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: '2026-12-06T12:30:00.000Z',
      },
      ...(recipe
        ? [
            {
              type: 'batch.recipe_chosen' as const,
              batchId: '12-1',
              recipe: 'pale',
              reason: 'l',
              source: 'label' as const,
            },
          ]
        : []),
      ...worktreeAttempt('gauge', 1, start, {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Gauged', tests },
      }).map((event) =>
        tip !== null && event.type === 'step.finished' ? { ...event, tip } : event,
      ),
      ...worktreeAttempt('green', 1, 'c'.repeat(40), { kind: 'succeeded', output: null }).map(
        (event): Event =>
          earlier !== undefined && event.type === 'step.finished'
            ? { ...event, unreported: { tests: earlier, more: 0 } }
            : event,
      ),
    ]),
    '12-1',
  );

/** A TAP report of the tests a run ran, each with the file its report places it in. */
const ran = (...points: [name: string, file: string][]) => ({
  tests: points.map(([name, file]) => ({
    name,
    result: 'passed' as const,
    leaf: true,
    detail: '',
    location: { file, line: 3 },
  })),
  other: '',
});

const setup = (
  answer: ReturnType<ModuleReports>,
  { diff = gauged, platform = 'linux' }: { diff?: string | null; platform?: NodeJS.Platform } = {},
) => {
  const git: Git = async () =>
    diff === null
      ? { code: 128, stdout: '', stderr: 'fatal: bad revision\n' }
      : { code: 0, stdout: diff, stderr: '' };
  return createNamesSince({
    checks,
    git,
    clone: () => '/clones/acme.api',
    platform,
    testReportsOf: () => answer,
  });
};
const signal = new AbortController().signal;

describe('createNamesSince: the names of the files a narrowed run ran (ADR 1506)', () => {
  it('records the name of a ran file its reports do not hold, beside the earlier record of the rest', async () => {
    const since = setup({ reports: [ran(['adds numbers', 'test/calc.test.ts'])] });
    const end = await since(batchOf({ earlier: [SUBTRACTS] }), passing(), tree, maps(web), signal);
    assert.deepEqual(end.unreported, { tests: [SUBTRACTS, ADDS], more: 0 });
  });

  it('takes the earlier record of a name off when its file ran and the reports hold it', async () => {
    const since = setup({ reports: [ran([ADDS, 'test/calc.test.ts'])] });
    const end = await since(batchOf({ earlier: [ADDS] }), passing(), tree, maps(web), signal);
    assert.deepEqual(end.unreported, { tests: [], more: 0 });
  });

  it('reads a test the report places by an absolute path and in another case where the platform folds case', async () => {
    const file = join(tree.path, 'Test', 'Calc.test.ts');
    const since = setup({ reports: [ran(['adds numbers', file])] }, { platform: 'win32' });
    const end = await since(batchOf(), passing(), tree, maps(web), signal);
    assert.deepEqual(end.unreported, { tests: [ADDS], more: 0 });
  });

  it('reads no name as in a ran file where the platform keeps case', async () => {
    const since = setup({ reports: [ran(['adds numbers', 'Test/Calc.test.ts'])] });
    const end = passing();
    assert.equal(await since(batchOf(), end, tree, maps(web), signal), end);
  });

  it('keeps the earlier record when the report places its tests outside the worktree', async () => {
    const since = setup({ reports: [ran(['adds numbers', '../elsewhere/calc.test.ts'])] });
    const end = passing();
    assert.equal(await since(batchOf(), end, tree, maps(web), signal), end);
  });

  it('keeps the earlier record when a report is unread, looked for in vain or a TRX one', async () => {
    for (const answer of [{ failed: 'it is not TAP' }, { stuck: 'it names a folder' }] as const) {
      const end = passing();
      assert.equal(await setup(answer)(batchOf(), end, tree, maps(web), signal), end);
    }
    const trx: TestMapModule = { ...web, testReport: { format: 'trx', path: 'run.trx' } };
    const since = setup({ reports: [ran(['adds numbers', 'test/calc.test.ts'])] });
    const end = passing();
    assert.equal(await since(batchOf(), end, tree, maps(trx), signal), end);
  });

  it('keeps the earlier record when the Gauger commits cannot be read or its tip was not recorded', async () => {
    const answer = { reports: [ran(['adds numbers', 'test/calc.test.ts'])] };
    const unreadable = passing();
    assert.equal(
      await setup(answer, { diff: null })(batchOf(), unreadable, tree, maps(web), signal),
      unreadable,
    );
    const noTip = passing();
    assert.equal(
      await setup(answer)(batchOf({ tip: null }), noTip, tree, maps(web), signal),
      noTip,
    );
  });

  it('keeps the earlier record when no added line of a ran file holds a name', async () => {
    const answer = { reports: [ran(['adds numbers', 'test/calc.test.ts'])] };
    const since = setup(answer, { diff: addedIn('test/calc.test.ts', 'something else') });
    const end = passing();
    assert.equal(await since(batchOf(), end, tree, maps(web), signal), end);
  });

  it('keeps the earlier record when the batch has no recipe to name a step the Gauger proved', async () => {
    const since = setup({ reports: [ran(['adds numbers', 'test/calc.test.ts'])] });
    const end = passing();
    assert.equal(await since(batchOf({ recipe: false }), end, tree, maps(web), signal), end);
  });

  it('records nothing past its limit of work on the names', async () => {
    const long = 'a'.repeat(20_000);
    const names = Array.from({ length: 30 }, () => 'a'.repeat(1_000));
    const since = setup(
      { reports: [ran([long, 'test/calc.test.ts'])] },
      { diff: addedIn('test/calc.test.ts', ...names) },
    );
    const end = passing();
    assert.equal(await since(batchOf({ tests: names }), end, tree, maps(web), signal), end);
  });
});

describe('namedInFiles: the names an added line of a ran file holds (ADR 1506)', () => {
  const named = { tests: [ADDS], regressionTests: [SUBTRACTS] };
  const diff = parseDiff(gauged);

  it('gives the names of both lists whose file ran, and not those of a file that did not', () => {
    assert.deepEqual(namedInFiles(named, diff, new Set(['test/calc.test.ts']), false), [ADDS]);
    assert.deepEqual(namedInFiles(named, diff, new Set(['test/other.test.ts']), false), [
      SUBTRACTS,
    ]);
    assert.deepEqual(
      namedInFiles(named, diff, new Set(['test/calc.test.ts', 'test/other.test.ts']), false),
      [ADDS, SUBTRACTS],
    );
  });

  it('compares a name on one line, and a file in lower case where the platform folds case', () => {
    const lines = parseDiff(addedIn('Test/Calc.test.ts', ADDS));
    assert.deepEqual(
      namedInFiles(
        { tests: ['adds  two\nnumbers'], regressionTests: [] },
        lines,
        new Set(['test/calc.test.ts']),
        true,
      ),
      ['adds  two\nnumbers'],
    );
    assert.deepEqual(namedInFiles(named, lines, new Set(['test/calc.test.ts']), false), []);
  });

  it('gives nothing for a file the change deleted', () => {
    const deleted = parseDiff(
      [
        'diff --git a/test/calc.test.ts b/test/calc.test.ts',
        '--- a/test/calc.test.ts',
        '+++ /dev/null',
        '',
      ].join('\n'),
    );
    assert.deepEqual(namedInFiles(named, deleted, new Set(['test/calc.test.ts']), false), []);
  });
});
