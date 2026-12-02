// What a check step and a red proof that ran a test kind say of the tests the Gauger named, and
// when a check step reads a kind's coverage (#1175, ADR 0430, ADR 0342): through an injected git,
// maps, report paths and process runner (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { ReadCoverage } from '../../src/formats/coverage-report.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TestKind, TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';
import { stepHandoverEvents } from '../helpers/step-handover-events.ts';

const root = join('/work', 'acme.api', 'attempts', '12-1');
const clone = join('/work', 'acme.api', 'clone.git');
const now = new Date('2026-11-30T12:00:00.000Z');
const base = 'a'.repeat(40);
const tip = 'c'.repeat(40);
const gaugeTip = 'e'.repeat(40);
const serve = 'test/integration/serve.test.ts';
const unit = 'test/unit/other.test.ts';
const SERVES = 'serves through the real tool';
const OTHER = 'keeps the other';

const integration: TestKind = {
  kind: 'integration',
  paths: ['test/integration/**/*.test.ts'],
  coverage: { format: 'lcov', path: '.foedrum/tmp/integration.lcov' },
};
const module = (coverage: TestMapModule['coverage']): TestMapModule => ({
  name: 'api',
  code: ['src/**'],
  tests: { paths: ['test/unit/**'] },
  testReport: { format: 'tap', path: 'tap.txt' },
  coverage,
  kinds: [integration],
});
const mapOf = (each: TestMapModule): MapRead => ({
  kind: 'map',
  map: { derivedFrom: { globs: ['**/package.json'], paths: [] }, modules: [each] },
});

/** A diff that adds three lines to `file` from its first line. */
const adding = (file: string): string =>
  [
    `diff --git a/${file} b/${file}`,
    '--- /dev/null',
    `+++ b/${file}`,
    '@@ -0,0 +1,3 @@',
    '+line 1',
    '+line 2',
    '+line 3',
    '',
  ].join('\n');
const hits = (file: string): ReadCoverage =>
  parseLcov([`SF:${file}`, 'DA:1,1', 'end_of_record'].join('\n'), '/work');

const setup = ({
  step = 'green',
  diff = adding(serve),
  coverage = 'none' as TestMapModule['coverage'],
  testExit = 0,
  kindExit = 0,
  read = (_path: string): ReadCoverage => hits('src/serve.ts'),
  /** Whether the kind's report path is found when the reports are cleared and refused after. */
  refusedAfterClear = false,
} = {}) => {
  const ran: string[] = [];
  let looked = 0;
  const exec: ExecProcess = (line) => {
    ran.push(line);
    const exitCode = line.startsWith('npm run test:integration') ? kindExit : testExit;
    return Promise.resolve({ exitCode, stdout: '', stderr: '', output: '' });
  };
  const git: Git = (_cwd, args) =>
    Promise.resolve({
      code: 0,
      stdout:
        args.includes('--diff-filter=D') || args[0] === 'ls-tree' || args[0] === 'merge-base'
          ? ''
          : diff,
      stderr: '',
    });
  const stepChecks: StepChecks = {
    find: () => ['test'],
    any: () => true,
    proves: (_recipe, id) => (id === 'red' ? 'gauge' : undefined),
    redProof: () => ({ id: 'red', of: 'gauge' }),
  };
  const tree = join(root, step, '1');
  const events: Event[] = stepHandoverEvents({
    recipe: 'nip',
    earlier: {
      stepId: 'gauge',
      path: join(root, 'gauge', '1'),
      branch: 'foedrum/12-1/gauge/1',
      commit: base,
      tip: gaugeTip,
    },
    current: { stepId: step, path: tree, branch: `foedrum/12-1/${step}/1`, commit: tip },
  }).map((event) =>
    event.type === 'step.finished' && event.stepId === 'gauge'
      ? {
          ...event,
          outcome: {
            kind: 'succeeded',
            output: { status: 'done', summary: 'Gauged', tests: [SERVES, OTHER] },
          },
        }
      : event,
  );
  const runner = createCheckRunner({
    state: () => fold(events),
    checks: stepChecks,
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
      kinds: { integration: 'npm run test:integration -- {files}' },
    }),
    testReport: () => undefined,
    exec,
    git,
    clone: () => clone,
    reports: {
      clear: () => undefined,
      read: () => ({ kind: 'text', text: `TAP version 13\nok 1 - ${OTHER}\n1..1\n` }),
    },
    env: { base: {}, forced: {} },
    clock: () => now,
    platform: 'linux',
    testMap: {
      at: async () => mapOf(module(coverage)),
      reports: (pattern) => {
        if (pattern === integration.coverage.path && refusedAfterClear && looked++ > 0) {
          return { refused: 'it matches more paths than a report may' };
        }
        return { paths: [join(tree, ...pattern.split('/'))] };
      },
      coverage: (_format, path) => read(path),
      realPath: (path) => path,
      isFolder: () => false,
      manifests: async () => ({ kind: 'fresh' }),
      touched: async () => ({ paths: [] }),
    },
  });
  const end = runner.start({
    ref: { batchId: '12-1', stepId: step, attempt: 1 },
    limits: { outDoc: { file: 'out.md', schema: undefined as never } },
  }).ended;
  return { end, ran };
};

describe('createCheckRunner: the tests the Gauger named, when a check step ran a test kind (ADR 0342, ADR 0430)', () => {
  it('records none of them as not proven when the step ran a kind: the kind names no tests', async () => {
    const { end, ran } = setup();
    const done = await end;
    assert.deepEqual(done.ending, { kind: 'succeeded', output: null });
    assert.ok(
      ran.some((line) => line.startsWith('npm run test:integration')),
      ran.join('|'),
    );
    assert.equal(done.unreported, undefined);
  });

  it('records the ones the test check reports no test for when the step ran no kind: control', async () => {
    const { end, ran } = setup({ diff: adding(unit) });
    const done = await end;
    assert.deepEqual(ran, ['npm test']);
    assert.deepEqual(done.unreported, { tests: [SERVES], more: 0 });
  });
});

describe('createCheckRunner: the tests the Gauger named, when a red proof ran a test kind (ADR 0342, ADR 0430)', () => {
  const reasonOf = (end: { ending: { kind: string; reason?: string } }): string =>
    end.ending.kind === 'failed' && end.ending.reason !== undefined
      ? end.ending.reason
      : assert.fail(JSON.stringify(end.ending));

  it("counts none of them as not reported in its reason when the kind's run passes", async () => {
    const { end } = setup({ step: 'red', kindExit: 0 });
    const reason = reasonOf(await end);
    assert.match(reason, /no test fails/);
    assert.doesNotMatch(reason, /no test named as/);
  });

  it('counts the ones the test check reports no test for in its reason when the proof ran no kind: control', async () => {
    const { end } = setup({ step: 'red', diff: adding(unit) });
    assert.match(reasonOf(await end), /no test named as 1 of the 2 tests step gauge named/);
  });
});

describe("createCheckRunner: a check step's read of a kind's coverage (ADR 0430)", () => {
  const lcov = { format: 'lcov', path: 'lcov.info' } as const;
  const unreadable = (path: string): ReadCoverage =>
    path === integration.coverage.path
      ? { readable: false, reason: 'no such file' }
      : hits('src/serve.ts');
  const endingOf = (end: { ending: { kind: string; reason?: string; summary?: string } }) =>
    end.ending.reason ?? end.ending.summary ?? end.ending.kind;

  it("does not read the kind's report for a change that touches no measured code", async () => {
    const { end, ran } = setup({ coverage: lcov, read: unreadable });
    assert.deepEqual((await end).ending, { kind: 'succeeded', output: null });
    assert.ok(
      ran.some((line) => line.startsWith('npm run test:integration')),
      ran.join('|'),
    );
  });

  it("fails the step when the kind's report cannot be read for a change that touches measured code: control", async () => {
    const { end } = setup({
      coverage: lcov,
      read: unreadable,
      diff: adding('src/serve.ts') + adding(serve),
    });
    assert.match(endingOf(await end), /test kind "integration" cannot be read: no such file/);
  });

  it("blocks the step on its environment when the kind's report path is refused when it is read", async () => {
    // The pattern is found once when the reports are cleared, and refused when it is read.
    const { end } = setup({
      coverage: lcov,
      diff: adding('src/serve.ts') + adding(serve),
      refusedAfterClear: true,
    });
    const done = await end;
    assert.equal(done.ending.kind, 'blocked');
    assert.match(
      endingOf(done),
      /test kind "integration" cannot be looked for: it matches more paths than a report may/,
    );
  });
});
