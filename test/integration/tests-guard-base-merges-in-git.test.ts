// The testsUnchanged guard and a merge of the base that rewrote a line of the Gauger's tests
// (#1306, ADR 0501), with real git: the guard's questions about the commit graph (the first-parent
// listing, the merge base, the diff between a merge's parents) are answered by git's own diff, which
// aligns lines in order, never by a fake that counts them.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { testMaps } from '../../src/checks/test-map.ts';
import { guardTests } from '../../src/checks/tests-guard.ts';
import { fold } from '../../src/engine/fold.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event } from '../../src/schemas/events.ts';
import { runGit } from '../../src/workspace/git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const git = (cwd: string, args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const commit = (path: string, files: Record<string, string>, message: string): string => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(path, name), text);
  git(path, ['add', ...Object.keys(files)]);
  git(path, ['commit', '-q', '-m', message]);
  return git(path, ['rev-parse', 'HEAD']).trim();
};

const TESTS = 'api.test.mjs';
const STATUS = '  assert.equal(res.status, 200);';
const OK = '  assert.ok(res.body.ok);';

/** The test the file held before the Gauger, as main wrote it again: `status`, async or not. */
const answers = (status: string, asynchronous = false): string[] => [
  `test('answers', ${asynchronous ? 'async ' : ''}() => {`,
  `  assert.equal(res.status, ${status});`,
  OK,
  '});',
];
/** The test the Gauger added: it repeats two assertion lines of the older one. */
const creates = ["test('creates', () => {", STATUS, OK, '});'];
const file = (...tests: string[][]): string => `${tests.flat().join('\n')}\n`;

const deadlineAt = '2026-10-18T12:30:00.000Z';
const branchOf = (stepId: string) => `foedrum/12-1/${stepId}/1`;

describe('guardTests with real git after a merge of the base that rewrote a line of the Gauger (#1306, ADR 0501)', () => {
  let dir: TempDir;
  let user: string;
  let start: string;
  let gaugeTip: string;

  /** An attempt worktree of step `stepId` at `from`, added to the user's clone. */
  const addWorktree = (stepId: string, from: string): string => {
    const path = join(dir.path, stepId);
    git(user, ['worktree', 'add', '-q', '-b', branchOf(stepId), path, from]);
    return path;
  };
  const started = (stepId: string, path: string, at: string): Event[] => [
    { type: 'step.scheduled', batchId: '12-1', stepId, attempt: 1, deadlineAt },
    {
      type: 'step.started',
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      stepId,
      attempt: 1,
      worktree: { repo: 'acme/app', path, branch: branchOf(stepId), commit: at },
    },
  ];
  /** The batch with its gauge step finished at `gaugeTip`, then the implement attempt started at `at`. */
  const eventsFrom = (at: string): Event[] => [
    { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
    { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' },
    ...started('gauge', join(dir.path, 'gauge'), start),
    {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 1,
      outcome: { kind: 'succeeded', output: null },
      tip: gaugeTip,
    },
    ...started('implement', join(dir.path, 'implement'), at),
  ];
  const guarded = async (events: Event[]) => {
    const runner = guardTests({
      runner: fakeBrewerRunner({ implement: [behave.succeed()] }),
      state: () => fold(events),
      protects: () => 'gauge',
      git: runGit,
      clone: () => user,
      testMap: testMaps({
        git: runGit,
        clone: () => user,
        keptIn: () => 'repo',
        brewery: () => undefined,
      }),
      clock: () => new Date('2026-10-18T12:00:00.000Z'),
    });
    const ref = { batchId: '12-1', stepId: 'implement', attempt: 1 };
    return (await runner.start({ ref, limits: defaultLimits }).ended).ending;
  };

  beforeEach(() => {
    dir = makeTempDir('tests-guard-base-merges');
    user = join(dir.path, 'user');
    git(dir.path, ['init', '-q', '-b', 'main', user]);
    start = commit(user, { [TESTS]: file(answers('200')) }, 'The older test');
    // The Gauger adds its test and the map that names the tests' place.
    const gauge = addWorktree('gauge', start);
    commit(gauge, { [TESTS]: file(answers('200'), creates) }, 'Red: test creates');
    mkdirSync(join(gauge, '.foedrum'));
    const map = {
      derivedFrom: { globs: ['package.json'], paths: [] },
      modules: [
        {
          name: 'app',
          code: ['src/**'],
          tests: { paths: [TESTS] },
          testReport: { format: 'tap', path: 'report.tap' },
          coverage: 'none',
        },
      ],
    };
    gaugeTip = commit(gauge, { '.foedrum/test-map.jsonc': JSON.stringify(map) }, 'Map the tests');
    // Main rewrote the older test: its `200` assertion line and its title are gone.
    commit(user, { [TESTS]: file(answers('201', true)) }, 'Main rewrites the older test');
  });
  afterEach(async () => {
    await removeTree(dir.path);
  });

  it('passes an attempt that starts after green merged main, which rewrote a line, and changes no test', async () => {
    const implement = addWorktree('implement', gaugeTip);
    git(implement, ['merge', '-q', '--no-edit', 'main']);
    const merged = git(implement, ['rev-parse', 'HEAD']).trim();
    assert.deepEqual(
      git(implement, ['show', `${merged}:${TESTS}`])
        .split('\n')
        .slice(0, 4),
      answers('201', true),
    );
    assert.deepEqual(await guarded(eventsFrom(merged)), { kind: 'succeeded', output: null });
  });

  it('refuses an attempt that drops its own copy of a line main rewrote, after green merged main', async () => {
    const implement = addWorktree('implement', gaugeTip);
    git(implement, ['merge', '-q', '--no-edit', 'main']);
    const merged = git(implement, ['rev-parse', 'HEAD']).trim();
    const dropped = creates.filter((line) => line !== STATUS);
    commit(implement, { [TESTS]: file(answers('201', true), dropped) }, 'Drop a line');
    assert.deepEqual(await guarded(eventsFrom(merged)), {
      kind: 'failed',
      retryable: true,
      reason: `the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, ${TESTS}: ${STATUS.trim()}`,
    });
  });
});
