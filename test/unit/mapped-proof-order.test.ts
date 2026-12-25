// Which reason the mapped red proof gives when two things in one run would each end it, through
// createMappedProof on fakes; no process starts. judgeMapped's own order of checks is
// red-proof-mapped.test.ts's.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createMappedProof } from '../../src/checks/mapped-proof.ts';
import type { MappedReport } from '../../src/checks/red-proof.ts';
import { readingOn } from '../../src/checks/setup.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import type { TestMap } from '../../src/schemas/test-map.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { gitOnHistory, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';

const deadlineAt = '2026-10-18T12:30:00.000Z';
const start = 'a'.repeat(40);
const redStart = 'b'.repeat(40);

const map: TestMap = {
  derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
  modules: [
    {
      name: 'api',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'junit', path: 'api.xml' },
      coverage: { format: 'lcov', path: 'lcov.info' },
      kinds: [{ kind: 'slow', paths: ['it/**'], coverage: { format: 'lcov', path: 'it.info' } }],
    },
  ],
};

const added = (file: string): string =>
  [
    `diff --git a/${file} b/${file}`,
    '--- /dev/null',
    `+++ b/${file}`,
    '@@ -0,0 +1 @@',
    "+test('adds', () => {});",
    '',
  ].join('\n');

const passing: MappedReport = {
  tests: [{ name: 'adds', result: 'passed', leaf: true, detail: '' }],
  other: '',
};

/** The proof of a step that changed a test file and a kind's file, on a run as `run` says. */
const prove = (run: {
  /** The coverage reports the run wrote, by their pattern. */
  wrote?: readonly string[];
  report?: MappedReport;
  /** The setup's exit code, when the repository has one. */
  setup?: number;
  /** Why the reports cannot be cleared. */
  uncleared?: string;
}): Promise<AttemptEnd> => {
  const events = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' }),
    ...attemptStartedAt('gauge', 1, start),
    ...attemptStartedAt('red', 1, redStart).slice(0, 2),
  ];
  const { git: answering } = fakeGit((_cwd, args) =>
    args.includes('--diff-filter=D') ? ok('') : ok(added('test/a.test.mjs') + added('it/a.it.mjs')),
  );
  const { git } = gitOnHistory(lineOf(start, tipOf(1)), answering);
  const { proveRed } = createMappedProof({
    git,
    clone: () => join('/work', 'acme.api', 'clone.git'),
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
      kinds: { slow: 'npm run slow -- {files}' },
    }),
    platform: 'linux',
    reports: {
      clear: () => {
        if (run.uncleared !== undefined) throw new Error(run.uncleared);
      },
      read: () => ({ kind: 'missing' }),
    },
    testReportsOf: () => ({ reports: run.report === undefined ? [] : [run.report] }),
    readingIn: (check, result) => readingOn(check, result, false),
    runCheck: async () => ({ exitCode: 1, stdout: '', stderr: '', output: '', durationMs: 0 }),
    prepare: () =>
      run.setup === undefined
        ? undefined
        : Promise.resolve([
            readingOn(
              { kind: 'run', setup: true, command: 'npm ci' },
              { exitCode: run.setup, stdout: '', stderr: '', output: '', durationMs: 0 },
              false,
            ),
          ]),
    testMap: {
      at: async () => ({ kind: 'map', map }),
      reports: (pattern) => ({
        paths:
          run.uncleared !== undefined || run.wrote?.includes(pattern)
            ? [join('/work', pattern)]
            : [],
      }),
      realPath: (path) => path,
      isFolder: () => false,
    },
  });
  const batch = fold(events).batches.get('12-1');
  assert.ok(batch);
  return proveRed(
    batch,
    { batchId: '12-1', stepId: 'red', attempt: 1 },
    {
      repo: 'acme/api',
      path: join('/work', 'acme.api', 'attempts', '12-1', 'red', '1'),
      branch: 'foedrum/12-1/red/1',
      commit: redStart,
    },
    deadlineAt,
    'gauge',
    new AbortController().signal,
    async () => start,
  );
};

const reasonOf = ({ ending }: AttemptEnd): string =>
  ending.kind === 'failed' ? ending.reason : JSON.stringify(ending);

const loadError =
  'the red proof of step gauge failed: the run has a load, compile, import or collection error: ';

describe('the reason the mapped red proof gives when two would end it', () => {
  it("names a kind's missing coverage report before a module's missing test report (regression test)", async () => {
    assert.equal(
      reasonOf(await prove({})),
      `${loadError}"npm run slow -- it/a.it.mjs" wrote no coverage report at it.info`,
    );
  });

  it("names a module's missing report once the kind wrote its own (regression test)", async () => {
    assert.equal(
      reasonOf(await prove({ wrote: ['it.info'] })),
      `${loadError}module "api" wrote no test report at api.xml`,
    );
    assert.equal(
      reasonOf(await prove({ wrote: ['it.info'], report: passing })),
      `${loadError}module "api" wrote no coverage report at lcov.info`,
    );
  });

  it('ends on a failing setup before it clears a report (regression test)', async () => {
    const end = await prove({ setup: 1, uncleared: 'it is held open' });
    assert.match(reasonOf(end), /the setup/);
    assert.doesNotMatch(reasonOf(end), /cannot be cleared/);
  });
});
