// The testsUnchanged guard and a merge the brewer made itself (#1306, ADR 0501), with real git: a
// branch the brewer made from the attempt's line and merged back is no merge of the base, so a
// Gauger line it dropped is the attempt's loss, while the same merge of main would be main's.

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
const answers = ["test('answers', () => {", STATUS, OK, '});'];
const creates = ["test('creates', () => {", STATUS, OK, '});'];
const file = (...tests: string[][]): string => `${tests.flat().join('\n')}\n`;

const deadlineAt = '2026-10-18T12:30:00.000Z';
const branchOf = (stepId: string) => `foedrum/12-1/${stepId}/1`;

describe('guardTests with real git after a merge the brewer made itself (#1306, ADR 0501)', () => {
  let dir: TempDir;
  let user: string;
  let start: string;
  let red: string;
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
    dir = makeTempDir('tests-guard-own-merge');
    user = join(dir.path, 'user');
    git(dir.path, ['init', '-q', '-b', 'main', user]);
    start = commit(user, { [TESTS]: file(answers) }, 'The older test');
    const gauge = addWorktree('gauge', start);
    red = commit(gauge, { [TESTS]: file(answers, creates) }, 'Red: test creates');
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
  });
  afterEach(async () => {
    await removeTree(dir.path);
  });

  /** What the guard ends with when the brewer drops a line on a branch made at `branchedAt`. */
  const endingAfterOwnMerge = async (branchedAt: string) => {
    const implement = addWorktree('implement', gaugeTip);
    git(implement, ['switch', '-q', '-c', 'own', branchedAt]);
    commit(
      implement,
      {
        [TESTS]: file(
          answers,
          creates.filter((line) => line !== STATUS),
        ),
      },
      'Drop',
    );
    git(implement, ['switch', '-q', branchOf('implement')]);
    git(implement, ['merge', '-q', '--no-ff', '--no-edit', 'own']);
    const merged = git(implement, ['rev-parse', 'HEAD']).trim();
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
    const { ending } = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.notEqual(merged, gaugeTip);
    return ending;
  };

  const refused = {
    kind: 'failed',
    retryable: true,
    reason: `the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, ${TESTS}: ${STATUS.trim()}`,
  };

  it("refuses a Gauger line the brewer dropped on a branch of its own that it merged into the attempt's line", async () => {
    assert.deepEqual(await endingAfterOwnMerge(gaugeTip), refused);
  });

  it("refuses a Gauger line the brewer dropped on a branch it made from an earlier commit of the Gauger's", async () => {
    // The red commit holds the line; the map commit after it is the Gauger's tip.
    assert.deepEqual(await endingAfterOwnMerge(red), refused);
  });
});
