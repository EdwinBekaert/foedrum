// The testsUnchanged guard and a copy of a line that the Gauger and main both took out (#1306, ADR
// 0501), with real git: the Gauger moved the line, main deleted the older copy, and git merged the
// identical removal once, so the merge lost nothing of the line's copies; main's removal is then not
// the attempt's to leave out, and an attempt that drops the Gauger's copy fails.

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
// Lines enough around OK that git's diff shows it moved, never matched with the Gauger's copy.
const older = [
  "test('answers', () => {",
  '  const a = 1;',
  OK,
  '  const b = 2;',
  '  const c = 3;',
  STATUS,
  '});',
];
/** The older test without the assertion line the Gauger moved and main deleted. */
const olderLess = older.filter((line) => line !== OK);
/** The test the Gauger added, which holds the moved line. */
const moved = ["test('moved', () => {", OK, '});'];
const droppedMoved = moved.filter((line) => line !== OK);
const file = (...tests: string[][]): string => `${tests.flat().join('\n')}\n`;

const deadlineAt = '2026-10-18T12:30:00.000Z';
const branchOf = (stepId: string) => `foedrum/12-1/${stepId}/1`;

describe('guardTests with real git after a merge of main that took out a copy the Gauger moved (#1306, ADR 0501)', () => {
  let dir: TempDir;
  let user: string;
  let start: string;
  let gaugeTip: string;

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

  beforeEach(() => {
    dir = makeTempDir('tests-guard-shared-removal');
    user = join(dir.path, 'user');
    git(dir.path, ['init', '-q', '-b', 'main', user]);
    start = commit(user, { [TESTS]: file(older) }, 'The older test');
    const gauge = addWorktree('gauge', start);
    // The Gauger moves the line: it takes it out of the older test and writes it in a new one.
    commit(gauge, { [TESTS]: file(olderLess, moved) }, 'Red: test moved');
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
    // Main takes the same line out of the older test.
    commit(user, { [TESTS]: file(olderLess) }, 'Main drops a line');
  });
  afterEach(async () => {
    await removeTree(dir.path);
  });

  /** What the guard ends with after green merged main, and the brewer left `tests` in the file. */
  const endingWith = async (tests: string[][]) => {
    const implement = addWorktree('implement', gaugeTip);
    git(implement, ['merge', '-q', '--no-ff', '--no-edit', 'main']);
    const text = file(...tests);
    // The merge holds the Gauger's file as it is: git merged the same removal once.
    if (text !== file(olderLess, moved)) commit(implement, { [TESTS]: text }, 'Drop');
    const events: Event[] = [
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
      ...started('implement', implement, gaugeTip),
    ];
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

  it('passes an attempt that keeps the Gauger copy of the line', async () => {
    const ending = await endingWith([olderLess, moved]);
    assert.equal(ending.kind, 'succeeded');
  });

  it("refuses an attempt that drops the Gauger's copy, though main took out the older one", async () => {
    const ending = await endingWith([olderLess, droppedMoved]);
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: true,
      reason: `the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, ${TESTS}: ${OK.trim()}`,
    });
  });
});
