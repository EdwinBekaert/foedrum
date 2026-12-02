// How a check step and a red proof of the test kinds end when the change, the commands or a run
// are not as the kinds need them (#1175, ADR 0430): through an injected git, maps, report paths and
// process runner (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { RepositoryChecks } from '../../src/checks/gravity.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { ReadCoverage } from '../../src/formats/coverage-report.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Command } from '../../src/schemas/primitives.ts';
import type { TestKind, TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';
import { stepHandoverEvents } from '../helpers/step-handover-events.ts';

const clone = join('/work', 'acme.api', 'clone.git');
const ref = { batchId: '12-1', stepId: 'step', attempt: 1 };
const now = new Date('2026-11-30T12:00:00.000Z');
const base = 'a'.repeat(40);
const tip = 'c'.repeat(40);
const kindLine = 'npm run test:integration -- test/integration/serve.test.ts';
const kindCommand = 'npm run test:integration -- {files}';

const integration: TestKind = {
  kind: 'integration',
  paths: ['test/integration/**/*.test.ts'],
  coverage: { format: 'lcov', path: '.foedrum/tmp/integration.lcov' },
};

const withKinds: TestMapModule = {
  name: 'api',
  code: ['src/**'],
  tests: { paths: ['test/unit/**'] },
  testReport: { format: 'tap', path: 'tap.txt' },
  coverage: { format: 'lcov', path: 'lcov.info' },
  kinds: [integration],
};
const { kinds: _, ...withoutKinds } = withKinds;

const mapOf = (module: TestMapModule): MapRead => ({
  kind: 'map',
  map: { derivedFrom: { globs: ['**/package.json'], paths: [] }, modules: [module] },
});

/** A diff that adds `lines` lines to `file` from its first line, where it adds the lines `at` on. */
const adding = (file: string, at = 1, lines = 3): string =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${at - 1},0 +${at},${lines} @@`,
    ...Array.from({ length: lines }, (_, index) => `+line ${at + index}`),
    '',
  ].join('\n');

const serve = 'test/integration/serve.test.ts';
const hits = (file: string): ReadCoverage =>
  parseLcov([`SF:${file}`, 'DA:1,1', 'end_of_record'].join('\n'), '/work');

const reasonOf = (end: { ending: { kind: string; summary?: string } }): string =>
  end.ending.kind === 'blocked' && end.ending.summary !== undefined
    ? end.ending.summary
    : assert.fail(JSON.stringify(end.ending));

describe('createCheckRunner: a check step whose test kinds cannot run (#1175)', () => {
  const worktree = join('/work', 'acme.api', 'attempts', '12-1', 'step', '1');
  const events: Event[] = stepHandoverEvents({
    recipe: 'pale',
    earlier: { stepId: 'implement', path: join(worktree, 'i'), branch: 'b/i', commit: base },
    current: { stepId: 'step', path: worktree, branch: 'foedrum/12-1/step/1', commit: tip },
  });

  const setup = ({
    module = withKinds,
    kinds = { integration: kindCommand } as Record<string, Command>,
    diff = adding('src/serve.ts') + adding(serve),
    diffCode = 0,
    coverage = (_path: string): ReadCoverage => hits('src/serve.ts'),
  } = {}) => {
    const ran: string[] = [];
    const exec: ExecProcess = (line) => {
      ran.push(line);
      return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', output: '' });
    };
    const git: Git = async (_cwd, args) =>
      args.includes('diff')
        ? { code: diffCode, stdout: diff, stderr: diffCode === 0 ? '' : 'fatal: bad object' }
        : { code: 1, stdout: '', stderr: 'unexpected git' };
    const stepChecks: StepChecks = {
      find: () => ['test'],
      any: () => true,
      proves: () => undefined,
      redProof: () => undefined,
    };
    const repository: RepositoryChecks = {
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
      kinds,
    };
    const runner = createCheckRunner({
      state: () => fold(events),
      checks: stepChecks,
      repositoryChecks: () => repository,
      testReport: () => undefined,
      exec,
      git,
      clone: () => clone,
      reports: {
        clear: () => undefined,
        read: () => ({ kind: 'text', text: 'TAP version 13\nok 1 - a\n1..1\n' }),
      },
      env: { base: {}, forced: {} },
      clock: () => now,
      platform: 'linux',
      testMap: {
        at: async () => mapOf(module),
        reports: (pattern) => ({ paths: [join(worktree, ...pattern.split('/'))] }),
        coverage: (_format, path) => coverage(path),
        isFolder: () => false,
        manifests: async () => ({ kind: 'fresh' }),
      },
    });
    const end = runner.start({
      ref,
      limits: { outDoc: { file: 'out.md', schema: undefined as never } },
    }).ended;
    return { end, ran };
  };

  it('blocks the step on its environment when the change that holds the kinds cannot be read', async () => {
    const { end, ran } = setup({ diffCode: 128 });
    assert.match(reasonOf(await end), /the change of the batch cannot be read: fatal: bad object/);
    assert.deepEqual(ran, []);
  });

  it('blocks the step on a command for a kind when the map lists no kind at all', async () => {
    const { end, ran } = setup({ module: withoutKinds });
    assert.match(reasonOf(await end), /"integration", which no module of the test map lists/);
    assert.deepEqual(ran, []);
  });

  it("blocks the step on its environment when the kind's coverage report cannot be read for one", async () => {
    const { end } = setup({
      coverage: (path) =>
        path === integration.coverage.path
          ? { readable: false, reason: 'permission denied', environment: true }
          : hits('src/serve.ts'),
    });
    assert.match(reasonOf(await end), /test kind "integration" cannot be read: permission denied/);
  });

  it('runs the kind with the changed file and succeeds when both reports are read', async () => {
    const { end, ran } = setup();
    assert.deepEqual((await end).ending, { kind: 'succeeded', output: null });
    assert.deepEqual(ran, ['npm test', kindLine]);
  });
});

describe('createCheckRunner: a red proof whose test kinds cannot run (#1175)', () => {
  const root = join('/work', 'acme.api', 'attempts', '12-1');
  const redTree = join(root, 'red', '1');
  const gaugeTip = 'e'.repeat(40);
  const events: Event[] = stepHandoverEvents({
    recipe: 'nip',
    earlier: {
      stepId: 'gauge',
      path: join(root, 'gauge', '1'),
      branch: 'foedrum/12-1/gauge/1',
      commit: base,
      tip: gaugeTip,
    },
    current: { stepId: 'red', path: redTree, branch: 'foedrum/12-1/red/1', commit: tip },
  });
  const redRef = { batchId: '12-1', stepId: 'red', attempt: 1 };

  const setup = ({
    kinds = { integration: kindCommand } as Record<string, Command>,
    kindExit = 1 as number | null,
  } = {}) => {
    const ran: string[] = [];
    const exec: ExecProcess = (line) => {
      ran.push(line);
      const exitCode = line.startsWith('npm run test:integration') ? kindExit : 0;
      return Promise.resolve({ exitCode, stdout: '', stderr: '', output: '' });
    };
    const git: Git = (_cwd, args) =>
      Promise.resolve({
        code: 0,
        stdout:
          args.includes('--diff-filter=D') || args[0] === 'ls-tree' || args[0] === 'merge-base'
            ? ''
            : adding(serve),
        stderr: '',
      });
    const stepChecks: StepChecks = {
      find: () => ['test'],
      any: () => true,
      proves: () => 'gauge',
      redProof: () => ({ id: 'red', of: 'gauge' }),
    };
    const runner = createCheckRunner({
      state: () => fold(events),
      checks: stepChecks,
      repositoryChecks: () => ({
        build: null,
        typecheck: null,
        lint: null,
        format: null,
        test: 'npm test',
        kinds,
      }),
      testReport: () => undefined,
      exec,
      git,
      clone: () => clone,
      reports: {
        clear: () => undefined,
        read: () => ({ kind: 'text', text: 'TAP version 13\nok 1 - other\n1..1\n' }),
      },
      env: { base: {}, forced: {} },
      clock: () => now,
      platform: 'linux',
      testMap: {
        at: async () => mapOf({ ...withKinds, coverage: 'none' }),
        reports: (pattern) => ({ paths: [join(redTree, ...pattern.split('/'))] }),
        realPath: (path) => path,
        isFolder: () => false,
        manifests: async () => ({ kind: 'fresh' }),
        touched: async () => ({ paths: [] }),
      },
    });
    const end = runner.start({
      ref: redRef,
      limits: { outDoc: { file: 'out.md', schema: undefined as never } },
    }).ended;
    return { end, ran };
  };

  it('blocks the red proof on its environment, running nothing, for a kind the map lists that has no command', async () => {
    const { end, ran } = setup({ kinds: {} });
    assert.match(reasonOf(await end), /the test kind "integration".*no command/);
    assert.deepEqual(ran, []);
  });

  it('ends the red proof as any check does when the kind run does not exit', async () => {
    const { end, ran } = setup({ kindExit: null });
    assert.match(reasonOf(await end), /could not start/);
    assert.deepEqual(ran, ['npm test', kindLine]);
  });
});
