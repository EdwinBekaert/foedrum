// The failing tests a check's test reading names, and the tests the Gauger named that a passing
// run's reports hold none of: read from the reports of the effective
// map's modules, through injected module reports and test maps: no process, no file.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TreeIn } from '../../src/checks/check-runner.ts';
import { createFailingNames } from '../../src/checks/failing-names.ts';
import type { ModuleReports, StepMaps } from '../../src/checks/module-reports.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import { type Event, type GravityReading, MOST_FAILING_TESTS } from '../../src/schemas/events.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const batchId = '12-1';
const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-31T12:30:00.000Z';
const tree: TreeIn = { repo: 'acme/api', path: join('/work', 'acme.api', 'green', '1') };

const moduleOf = (name: string, format: 'junit' | 'trx' = 'junit'): TestMapModule => ({
  name,
  code: [`${name}/src/**`],
  tests: { paths: [`${name}/test/**`] },
  testReport: { format, path: `${name}/report.xml` },
  coverage: 'none',
});
const mapOf = (...modules: TestMapModule[]): MapRead => ({
  kind: 'map',
  map: { derivedFrom: { globs: ['**/*.csproj'], paths: [] }, modules },
});
const web = moduleOf('web');
const py = moduleOf('py');
const billing = moduleOf('billing', 'trx');
const maps = (before: MapRead, after: MapRead = before): StepMaps => ({
  base: 'a'.repeat(40),
  before,
  after,
});

/** A report of `tests`, each a leaf test that `failed`, or `passed`. */
const reportOf = (...tests: { name: string; result?: 'passed' | 'failed'; leaf?: boolean }[]) => ({
  tests: tests.map(({ name, result = 'passed', leaf = true }) => ({
    name,
    result,
    leaf,
    detail: '',
  })),
  other: '',
});
const failing = (...names: string[]) =>
  reportOf(...names.map((name) => ({ name, result: 'failed' as const })));

const exited = (check: 'typecheck' | 'test', exitCode: number): GravityReading => ({
  result: 'exited',
  durationMs: 0,
  check,
  command: check === 'test' ? 'npm test' : 'npm run typecheck',
  exitCode,
  tail: '',
});
const endOf = (...readings: GravityReading[]): AttemptEnd => ({
  ending: { kind: 'failed', retryable: false, reason: 'before the naming' },
  readings,
});
/** The failing names a reading carries, when it exited. */
const failingOf = (reading: GravityReading | undefined) =>
  reading?.result === 'exited' ? reading.failing : undefined;

/** The checks of a repository whose recipe `pale` proves the tests of step `gauge` red. */
const checks: StepChecks = {
  find: () => undefined,
  any: () => false,
  proves: () => undefined,
  redProof: (recipe) => (recipe === 'pale' ? { id: 'red', of: 'gauge' } : undefined),
};

type Answers = Record<string, ReturnType<ModuleReports>>;

/** The naming over module reports `answers` by module name; `asked` lists each module read. */
const setup = (
  answers: Answers = {},
  testMap?: Parameters<typeof createFailingNames>[0]['testMap'],
) => {
  const asked: string[] = [];
  const names = createFailingNames({
    checks,
    ...(testMap === undefined ? {} : { testMap }),
    testReportsOf: (read, worktree) => {
      asked.push(`${read.name} in ${worktree.path}`);
      return answers[read.name] ?? { reports: [] };
    },
  });
  return { names, asked };
};

describe('namingFailing: the failing tests the reports of the effective map name (#779)', () => {
  it('names the failing leaf tests on the failed test reading, and settles the reason again with them', () => {
    const { names, asked } = setup({
      web: {
        reports: [
          reportOf({ name: 'suite', result: 'failed', leaf: false }, { name: 'ok' }),
          failing('bills a month', 'bills a day'),
        ],
      },
    });
    const test = exited('test', 1);
    const typecheck = exited('typecheck', 0);
    const end = names.namingFailing(endOf(typecheck, test), test, tree, maps(mapOf(web)));
    assert.deepEqual(end.readings, [
      typecheck,
      { ...test, failing: { tests: ['bills a month', 'bills a day'], more: 0 } },
    ]);
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason:
        'the check "test" (npm test) failed with exit code 1: 2 tests failing: bills a month, bills a day',
    });
    assert.deepEqual(asked, [`web in ${tree.path}`]);
  });

  it('keeps a name as a failing test is kept: on one line', () => {
    const { names } = setup({ web: { reports: [failing('bills  a\nmonth')] } });
    const test = exited('test', 1);
    const end = names.namingFailing(endOf(test), test, tree, maps(mapOf(web)));
    assert.deepEqual(failingOf(end.readings?.[0]), { tests: ['bills a month'], more: 0 });
  });

  it('names the most a reading keeps and counts the rest', () => {
    const many = Array.from({ length: MOST_FAILING_TESTS + 2 }, (_, n) => `case ${n}`);
    const { names } = setup({ web: { reports: [failing(...many)] } });
    const test = exited('test', 1);
    const end = names.namingFailing(endOf(test), test, tree, maps(mapOf(web)));
    assert.deepEqual(failingOf(end.readings?.[0]), {
      tests: many.slice(0, MOST_FAILING_TESTS),
      more: 2,
    });
  });

  it("reads the modules of both maps: the base's, and those only the step's map adds", () => {
    const { names, asked } = setup({
      web: { reports: [failing('from web')] },
      py: { reports: [failing('from py')] },
    });
    const test = exited('test', 1);
    const end = names.namingFailing(endOf(test), test, tree, maps(mapOf(web), mapOf(py)));
    assert.deepEqual(asked, [`web in ${tree.path}`, `py in ${tree.path}`]);
    assert.deepEqual(failingOf(end.readings?.[0]), { tests: ['from web', 'from py'], more: 0 });
  });

  it("reads the step's map alone when the base has none", () => {
    const { names, asked } = setup({ py: { reports: [failing('from py')] } });
    const test = exited('test', 1);
    const end = names.namingFailing(endOf(test), test, tree, maps({ kind: 'none' }, mapOf(py)));
    assert.deepEqual(asked, [`py in ${tree.path}`]);
    assert.deepEqual(failingOf(end.readings?.[0]), { tests: ['from py'], more: 0 });
  });

  it('names a reading only when it is the one given: another failing check is left as it ran', () => {
    const { names } = setup({ web: { reports: [failing('bills a month')] } });
    const typecheck = exited('typecheck', 2);
    const test = exited('test', 1);
    const end = names.namingFailing(endOf(typecheck, test), test, tree, maps(mapOf(web)));
    assert.deepEqual(end.readings?.[0], typecheck);
    assert.deepEqual(failingOf(end.readings?.[1]), { tests: ['bills a month'], more: 0 });
    // The decisive reading is still the first that failed.
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason: 'the check "typecheck" (npm run typecheck) failed with exit code 2',
    });
  });

  it('leaves the tests of a TRX report unread', () => {
    const { names, asked } = setup({ billing: { reports: [failing('from billing')] } });
    const test = exited('test', 1);
    const end = names.namingFailing(endOf(test), test, tree, maps(mapOf(billing)));
    assert.deepEqual(asked, []);
    assert.equal(failingOf(end.readings?.[0]), undefined);
  });

  it('names none of a report that cannot be read or looked for, and settles the reason as it was', () => {
    for (const answer of [{ failed: 'it is not JUnit XML' }, { stuck: 'it names a folder' }]) {
      const { names } = setup({ web: answer });
      const test = exited('test', 1);
      const end = names.namingFailing(endOf(test), test, tree, maps(mapOf(web)));
      assert.equal(failingOf(end.readings?.[0]), undefined);
      assert.deepEqual(end.ending, {
        kind: 'failed',
        retryable: false,
        reason: 'the check "test" (npm test) failed with exit code 1',
      });
    }
  });

  it('names none when the reports hold no failing test', () => {
    const { names } = setup({ web: { reports: [reportOf({ name: 'ok' })] } });
    const test = exited('test', 1);
    const end = names.namingFailing(endOf(test), test, tree, maps(mapOf(web)));
    assert.equal(failingOf(end.readings?.[0]), undefined);
  });

  it("returns the end as it is when the step's map is none or cannot be read, and reads no report", () => {
    for (const after of [
      { kind: 'none' },
      { kind: 'unreadable', reason: 'it is not JSONC' },
    ] as const) {
      const { names, asked } = setup({ web: { reports: [failing('bills a month')] } });
      const test = exited('test', 1);
      const end = endOf(test);
      assert.equal(names.namingFailing(end, test, tree, maps(mapOf(web), after)), end);
      assert.deepEqual(asked, []);
    }
  });

  it('returns an end with no readings as it is', () => {
    const { names } = setup({ web: { reports: [failing('bills a month')] } });
    const end: AttemptEnd = { ending: { kind: 'succeeded', output: null } };
    assert.equal(names.namingFailing(end, exited('test', 1), tree, maps(mapOf(web))), end);
  });
});

describe("namedTestsRead: the tests the Gauger named against a passing run's reports (ADR 0342)", () => {
  type Output = Extract<
    Extract<Event, { type: 'step.finished' }>['outcome'],
    { kind: 'succeeded' }
  >['output'];
  const gauged = (output: Output, recipe = 'pale') =>
    fold([
      eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt }),
      recipeChosenBy.label({ batchId, recipe, reason: 'l', source: 'label' }),
      eventBuilders['step.scheduled']({ batchId, stepId: 'gauge', attempt: 1, deadlineAt }),
      eventBuilders['step.started']({
        at,
        batchId,
        stepId: 'gauge',
        attempt: 1,
        worktree: {
          repo: 'acme/api',
          path: tree.path,
          branch: 'foedrum/12-1/gauge/1',
          commit: 'a'.repeat(40),
        },
      }),
      eventBuilders['step.finished']({
        at,
        batchId,
        stepId: 'gauge',
        attempt: 1,
        outcome: { kind: 'succeeded', output },
      }),
    ] satisfies Event[]).batches.get(batchId) ?? assert.fail();
  const named = { tests: ['bills a month'], regressionTests: ['bills a day'] };
  const passing = (): AttemptEnd => ({
    ending: { kind: 'succeeded', output: null },
    readings: [exited('typecheck', 0), exited('test', 0)],
  });

  it('records the tests of both lists the reports hold under no name', () => {
    const { names } = setup({ web: { reports: [reportOf({ name: 'bills a month' })] } });
    const end = names.namedTestsRead(gauged(named), passing(), tree, maps(mapOf(web)));
    assert.deepEqual(end, { ...passing(), unreported: { tests: ['bills a day'], more: 0 } });
  });

  it('records none when the reports hold every name, so a later run can take the line off', () => {
    const { names } = setup({
      web: { reports: [reportOf({ name: 'bills a month' }, { name: 'bills a day' })] },
    });
    const end = names.namedTestsRead(gauged(named), passing(), tree, maps(mapOf(web)));
    assert.deepEqual(end.unreported, { tests: [], more: 0 });
  });

  it('reads the reports of every module of both maps, so a name any of them holds is reported', () => {
    const { names, asked } = setup({
      web: { reports: [reportOf({ name: 'bills a month' })] },
      py: { reports: [reportOf({ name: 'bills a day' })] },
    });
    const end = names.namedTestsRead(gauged(named), passing(), tree, maps(mapOf(web), mapOf(py)));
    assert.deepEqual(asked, [`web in ${tree.path}`, `py in ${tree.path}`]);
    assert.deepEqual(end.unreported, { tests: [], more: 0 });
  });

  it('says nothing of a name when a module has no report, a report that is unread or a TRX one', () => {
    const answers: Answers[] = [
      { web: { reports: [reportOf({ name: 'bills a month' })] }, py: { reports: [] } },
      {
        web: { reports: [reportOf({ name: 'bills a month' })] },
        py: { failed: 'it is not JUnit XML' },
      },
      {
        web: { reports: [reportOf({ name: 'bills a month' })] },
        py: { stuck: 'it names a folder' },
      },
    ];
    for (const answer of answers) {
      const { names } = setup(answer);
      const end = passing();
      assert.equal(names.namedTestsRead(gauged(named), end, tree, maps(mapOf(web, py))), end);
    }
    const { names, asked } = setup({ billing: { reports: [reportOf({ name: 'bills a month' })] } });
    const end = passing();
    assert.equal(names.namedTestsRead(gauged(named), end, tree, maps(mapOf(billing))), end);
    assert.deepEqual(asked, []);
  });

  it('says nothing when the test check did not pass: it failed, was skipped or is not the test check', () => {
    const { names } = setup({ web: { reports: [reportOf({ name: 'other' })] } });
    const readings: GravityReading[][] = [
      [exited('test', 1)],
      [{ result: 'skipped', check: 'test' }],
      [exited('typecheck', 0)],
    ];
    for (const each of readings) {
      const end: AttemptEnd = { ending: { kind: 'succeeded', output: null }, readings: each };
      assert.equal(names.namedTestsRead(gauged(named), end, tree, maps(mapOf(web))), end);
    }
    const bare: AttemptEnd = { ending: { kind: 'succeeded', output: null } };
    assert.equal(names.namedTestsRead(gauged(named), bare, tree, maps(mapOf(web))), bare);
  });

  it('says nothing when the recipe has no red proof or the proven step named no test', () => {
    const { names } = setup({ web: { reports: [reportOf({ name: 'other' })] } });
    const noProof = passing();
    assert.equal(
      names.namedTestsRead(gauged(named, 'plain'), noProof, tree, maps(mapOf(web))),
      noProof,
    );
    const noNames = passing();
    assert.equal(names.namedTestsRead(gauged(null), noNames, tree, maps(mapOf(web))), noNames);
  });

  it("says nothing when the step's map is none or cannot be read", () => {
    const { names, asked } = setup({ web: { reports: [reportOf({ name: 'other' })] } });
    for (const after of [
      { kind: 'none' },
      { kind: 'unreadable', reason: 'it is not JSONC' },
    ] as const) {
      const end = passing();
      assert.equal(names.namedTestsRead(gauged(named), end, tree, maps(mapOf(web), after)), end);
    }
    assert.deepEqual(asked, []);
  });
});

describe("mergedNaming: the failing tests of an open pull request's merged tree (ADR 0307)", () => {
  const tip = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const live = new AbortController().signal;

  /** The test maps by commit, and each read of one, as `commit` or `commit signal`. */
  const reading = (byCommit: Record<string, MapRead>) => {
    const read: string[] = [];
    const testMap = {
      at: async (_repo: string, commit: string, signal?: AbortSignal) => {
        read.push(signal === live ? `${commit.slice(0, 1)} live` : commit.slice(0, 1));
        return byCommit[commit] ?? { kind: 'none' as const };
      },
    };
    return { testMap, read };
  };

  it("names the failing tests from the effective map of the base's tip and the batch's head", async () => {
    const { testMap, read } = reading({ [tip]: mapOf(py), [head]: mapOf(web) });
    const { names, asked } = setup(
      { web: { reports: [failing('from web')] }, py: { reports: [failing('from py')] } },
      testMap,
    );
    const test = exited('test', 1);
    const end = await names.mergedNaming(endOf(test), tree, { head, tip }, live);
    assert.deepEqual(read, ['a live', 'b live']);
    assert.deepEqual(asked, [`py in ${tree.path}`, `web in ${tree.path}`]);
    assert.deepEqual(failingOf(end.readings?.[0]), { tests: ['from py', 'from web'], more: 0 });
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason:
        'the check "test" (npm test) failed with exit code 1: 2 tests failing: from py, from web',
    });
  });

  it('returns the end as it is when the head has no map, and reads no report', async () => {
    const { testMap } = reading({ [tip]: mapOf(py) });
    const { names, asked } = setup({ py: { reports: [failing('from py')] } }, testMap);
    const end = endOf(exited('test', 1));
    assert.equal(await names.mergedNaming(end, tree, { head, tip }, live), end);
    assert.deepEqual(asked, []);
  });

  it('reads no map when the repository has none to read from', async () => {
    const { names, asked } = setup({ web: { reports: [failing('from web')] } });
    const end = endOf(exited('test', 1));
    assert.equal(await names.mergedNaming(end, tree, { head, tip }, live), end);
    assert.deepEqual(asked, []);
  });

  it('reads no map when no test check failed on the exit of its command', async () => {
    const { testMap, read } = reading({ [tip]: mapOf(web), [head]: mapOf(web) });
    const { names, asked } = setup({ web: { reports: [failing('from web')] } }, testMap);
    const cases: AttemptEnd[] = [
      endOf(exited('test', 0)),
      endOf(exited('typecheck', 2), exited('test', 0)),
      endOf({ result: 'skipped', check: 'test' }),
      { ending: { kind: 'succeeded', output: null } },
    ];
    for (const end of cases) {
      assert.equal(await names.mergedNaming(end, tree, { head, tip }, live), end);
    }
    assert.deepEqual(read, []);
    assert.deepEqual(asked, []);
  });

  it('names the test check, whichever other check failed too', async () => {
    const { testMap } = reading({ [tip]: mapOf(web), [head]: mapOf(web) });
    const { names } = setup({ web: { reports: [failing('from web')] } }, testMap);
    const typecheck = exited('typecheck', 2);
    const test = exited('test', 1);
    const end = await names.mergedNaming(endOf(typecheck, test), tree, { head, tip }, live);
    assert.equal(failingOf(end.readings?.[0]), undefined);
    assert.deepEqual(failingOf(end.readings?.[1]), { tests: ['from web'], more: 0 });
  });
});
