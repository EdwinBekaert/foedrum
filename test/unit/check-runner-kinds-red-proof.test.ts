// The red proof of the test kinds (#1175, ADR 0274): a test of a kind the Gauger added is proven
// failing as the `test` check's tests are, by running the kind's command with the changed test files
// of the kind, so a slow test is never taken on trust. Through an injected git, maps, report paths and
// process runner (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { RepositoryChecks } from '../../src/checks/gravity.ts';
import type { ReportFiles } from '../../src/checks/module-reports.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';
import { stepHandoverEvents } from '../helpers/step-handover-events.ts';

const root = join('/work', 'acme.api', 'attempts', '12-1');
const redTree = join(root, 'red', '1');
const clone = join('/work', 'acme.api', 'clone.git');
const ref = { batchId: '12-1', stepId: 'red', attempt: 1 };
const now = new Date('2026-11-30T12:00:00.000Z');
const gaugeStart = 'a'.repeat(40);
const gaugeTip = 'e'.repeat(40);
const redStart = 'b'.repeat(40);

const events: Event[] = stepHandoverEvents({
  recipe: 'nip',
  earlier: {
    stepId: 'gauge',
    path: join(root, 'gauge', '1'),
    branch: 'foedrum/12-1/gauge/1',
    commit: gaugeStart,
    tip: gaugeTip,
  },
  current: { stepId: 'red', path: redTree, branch: 'foedrum/12-1/red/1', commit: redStart },
});

interface Kind {
  kind: string;
  paths: string[];
  coverage: { format: 'lcov'; path: string };
}

const integration: Kind = {
  kind: 'integration',
  paths: ['test/integration/**/*.test.ts'],
  coverage: { format: 'lcov', path: '.foedrum/tmp/integration.lcov' },
};
const kindReport = join(redTree, ...integration.coverage.path.split('/'));
const kindLine = (...files: string[]): string => `npm run test:integration -- ${files.join(' ')}`;

// The `test` check runs the unit tests only; the integration tests are the kind's.
const api: TestMapModule & { kinds: Kind[] } = {
  name: 'api',
  code: ['src/**'],
  tests: { paths: ['test/unit/**'] },
  testReport: { format: 'tap', path: 'test.tap' },
  coverage: 'none',
  kinds: [integration],
};
const moduleMap: MapRead = {
  kind: 'map',
  map: { derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] }, modules: [api] },
};
// The same module with every file under test/ in its test area, the kind's tests too.
const wideMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: [{ ...api, tests: { paths: ['test/**'] } }],
  },
};
const testTap = join(redTree, 'test.tap');

const repository: RepositoryChecks = {
  build: null,
  typecheck: null,
  lint: null,
  format: null,
  test: 'npm test',
  kinds: { integration: 'npm run test:integration -- {files}' },
};

/** A diff that adds `file` with a test in it. */
const adding = (file: string): string =>
  [
    `diff --git a/${file} b/${file}`,
    '--- /dev/null',
    `+++ b/${file}`,
    '@@ -0,0 +1,3 @@',
    "+test('serves', () => {",
    '+  assert.equal(serve(), 1);',
    '+});',
    '',
  ].join('\n');

const passingTap = 'TAP version 13\nok 1 - other\n1..1\n';
const failingTap =
  "TAP version 13\nnot ok 1 - adds\n  ---\n  error: 'not implemented'\n  ...\n1..1\n";
const serve = 'test/integration/serve.test.ts';

const setup = ({
  diff = adding(serve),
  /** The `test` check's report: its tests pass unless the test says so. */
  tap = passingTap,
  testExit = 0,
  /** The kind command's exit code, and what it prints. */
  kindExit = 1,
  kindOutput = '',
  checks = repository,
  map = moduleMap,
} = {}) => {
  const order: string[] = [];
  const exec: ExecProcess = (line, _args, options) => {
    order.push(`exec ${line} in ${options.cwd}`);
    const kind = line.startsWith('npm run test:integration');
    const output = kind ? kindOutput : '';
    return Promise.resolve({
      exitCode: kind ? kindExit : testExit,
      stdout: output,
      stderr: '',
      output,
    });
  };
  const git: Git = (_cwd, args) => {
    if (args.includes('--diff-filter=D') || args[0] === 'ls-tree') {
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    }
    if (args[0] === 'merge-base') return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    return Promise.resolve({ code: 0, stdout: diff, stderr: '' });
  };
  const files: Record<string, OutDocRead> = { [testTap]: { kind: 'text', text: tap } };
  const reports: ReportFiles = {
    clear: (file) => {
      order.push(`clear ${file}`);
    },
    read: (file) => files[file] ?? { kind: 'missing' },
  };
  const stepChecks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? ['test'] : undefined),
    any: () => true,
    proves: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? 'gauge' : undefined),
    redProof: (recipe) => (recipe === 'nip' ? { id: 'red', of: 'gauge' } : undefined),
  };
  const found: Record<string, string[]> = {
    'test.tap': [testTap],
    [integration.coverage.path]: [kindReport],
  };
  const runner = createCheckRunner({
    state: () => fold(events),
    checks: stepChecks,
    repositoryChecks: () => checks,
    testReport: () => undefined,
    exec,
    git,
    clone: () => clone,
    reports,
    env: { base: {}, forced: {} },
    clock: () => now,
    platform: 'linux',
    testMap: {
      at: async (_repo, rev) =>
        [gaugeStart, redStart].includes(rev) || rev.startsWith('refs/heads/')
          ? map
          : { kind: 'none' },
      reports: (pattern) => ({ paths: found[pattern] ?? [] }),
      realPath: (path) => path,
      isFolder: () => false,
      manifests: async () => ({ kind: 'fresh' }),
      touched: async () => ({ paths: [] }),
    },
  });
  const run = () =>
    runner.start({ ref, limits: { outDoc: { file: 'out.md', schema: undefined as never } } }).ended;
  /** The commands the runner ran, in order. */
  const runs = (): string[] =>
    order.flatMap((line) => {
      const [, command] = /^exec (.*) in /.exec(line) ?? [];
      return command === undefined ? [] : [command];
    });
  return { run, order, runs };
};

const reasonOf = (end: { ending: { kind: string; reason?: string } }): string =>
  end.ending.kind === 'failed' && end.ending.reason !== undefined
    ? end.ending.reason
    : assert.fail(JSON.stringify(end.ending));

describe('createCheckRunner: the red proof of a test of a kind (#1175)', () => {
  it("proves a step that added only a test of a kind red when the kind's command fails with the test file", async () => {
    const { run, runs } = setup({ kindExit: 1 });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(runs(), ['npm test', kindLine(serve)]);
  });

  it("refuses a step whose kind's command passes, as a passing test shows nothing missing", async () => {
    const { run, runs } = setup({ kindExit: 0 });
    const end = await run();
    assert.equal(runs().length, 2, runs().join('|'));
    assert.match(reasonOf(end), /no test fails/);
  });

  it("refuses a kind's run that fails on a load, compile or import error, as the test check's is", async () => {
    const { run, runs } = setup({
      kindExit: 1,
      kindOutput:
        "SyntaxError: The requested module '../src/serve.ts' does not provide an export named 'serve'",
    });
    const end = await run();
    assert.equal(runs().length, 2, runs().join('|'));
    assert.match(reasonOf(end), /load, compile, import or collection error/);
  });

  it("runs the kind's command with the changed test files of the kind only", async () => {
    const second = 'test/integration/tasting/compare.test.ts';
    const { run, runs } = setup({
      diff: [
        adding(serve),
        adding('test/integration/helper.ts'),
        adding('test/unit/serve.test.ts'),
        adding(second),
        adding('src/serve.ts'),
      ].join(''),
    });
    await run();
    assert.deepEqual(runs(), ['npm test', kindLine(serve, second)]);
  });

  it("clears the kind's coverage report before the kind's run in a red proof", async () => {
    const { run, order } = setup();
    await run();
    const cleared = order.indexOf(`clear ${kindReport}`);
    const ran = order.indexOf(`exec ${kindLine(serve)} in ${redTree}`);
    assert.ok(cleared >= 0, order.join('\n'));
    assert.ok(ran >= 0 && cleared < ran, order.join('\n'));
  });

  it('refuses a changed test file of the kind that a command line cannot carry as one word, running no kind command', async () => {
    const { run, runs } = setup({ diff: adding('test/integration/a;b.test.ts') });
    const end = await run();
    assert.match(reasonOf(end), /cannot be listed on one line/);
    assert.deepEqual(
      runs().filter((line) => line.includes('test:integration')),
      [],
    );
  });

  it('still proves a step that changed only a test of the test check by its report, running no kind command: regression test', async () => {
    const { run, runs } = setup({ diff: adding('test/unit/add.test.ts'), tap: failingTap });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(runs(), ['npm test']);
  });

  it("runs the test check's changed files through testFiles and the kind's command with its own, each once", async () => {
    const unit = 'test/unit/add.test.ts';
    const { run, runs } = setup({
      checks: { ...repository, testFiles: 'npm test -- {files}' },
      diff: [adding(unit), adding(serve)].join(''),
      tap: failingTap,
      kindExit: 1,
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(runs(), [`npm test -- ${unit}`, kindLine(serve)]);
  });

  it("names a kind's changed test file only in the kind's run when the module's test area holds it too", async () => {
    const unit = 'test/unit/add.test.ts';
    const { run, runs } = setup({
      checks: { ...repository, testFiles: 'npm test -- {files}' },
      diff: [adding(unit), adding(serve)].join(''),
      map: wideMap,
      tap: failingTap,
      kindExit: 1,
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(runs(), [`npm test -- ${unit}`, kindLine(serve)]);
  });

  it('runs no test line when only a test of a kind changed and the repository names testFiles, as it has no file to name', async () => {
    const { run, runs } = setup({
      checks: { ...repository, testFiles: 'npm test -- {files}' },
      kindExit: 1,
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(runs(), [kindLine(serve)]);
  });

  it('still refuses a step that changed no test file, of a kind or of the test check: regression test', async () => {
    const { run, runs } = setup({ diff: adding('src/serve.ts'), tap: failingTap });
    const end = await run();
    assert.match(reasonOf(end), /changed no file in a test area/);
    assert.deepEqual(
      runs().filter((line) => line.includes('test:integration')),
      [],
    );
  });
});
