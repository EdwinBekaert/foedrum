// A test-first recipe end to end through openDriver (ADR 0017, ADR 0274), on fake worktrees and a
// git over commits held in memory, with a committed test map, the fake brewer runner in place of
// claude and the test run's TAP recorded once from a real `node --test` run
// (test/fixtures/node-test-tap/); no process starts (ADR 0021). The Gauger's first commit does not
// load and its red proof sends it back, Cellarman's first attempt weakens an assertion and the guard
// stops it, and the bottle's branch ends with the red commits followed by the green one.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import { testMaps } from '../../src/checks/test-map.ts';
import { guardTests } from '../../src/checks/tests-guard.ts';
import { brewerBaseEnv } from '../../src/engine/brewer-env.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { stepRunner } from '../../src/engine/step-runner.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { attemptBranch } from '../../src/workspace/attempt-worktrees.ts';
import type { AttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { waitUntil } from '../helpers/load.ts';
import { snapshotGit } from '../helpers/snapshot-git.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

// What the brewers commit.
const test = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { add } from './add.mjs';",
  "test('adds two numbers', () => {",
  '  assert.equal(add(1, 2), 3);',
  '});',
  '',
].join('\n');
const otherCase = [
  "test('adds two other numbers', () => {",
  '  assert.equal(add(2, 5), 7);',
  '});',
  '',
].join('\n');
const noExport = 'export const other = 1;\n';
const stub = "export function add() {\n  throw new Error('not implemented');\n}\n";
const implementation = 'export function add(a, b) {\n  return a + b;\n}\n';

// The repository's test map: one module, whose run writes its TAP to report.tap (ADR 0274).
const testMap = JSON.stringify({
  derivedFrom: { globs: ['readme.txt'], paths: ['readme.txt'] },
  modules: [
    {
      name: 'app',
      code: ['add.mjs'],
      tests: { paths: ['add.test.mjs'] },
      testReport: { format: 'tap', path: 'report.tap' },
      coverage: 'none',
    },
  ],
});

const testLine = 'node --test --test-reporter=tap --test-reporter-destination=report.tap';

/**
 * What `node --test` wrote to report.tap, recorded once from a real run of these files, and its
 * exit code; by the test file and the code the run's tree holds. The recording's folder reads
 * `/work/app/` there.
 */
const recorded = (name: string) =>
  readFileSync(join(import.meta.dirname, '..', 'fixtures', 'node-test-tap', `${name}.tap`), 'utf8');

/** A recorded report as the run in `folder` writes it: node names its files by URL and by path. */
const ranIn = (tap: string, folder: string): string =>
  tap
    .replaceAll('file:///work/app/', `${pathToFileURL(folder).href}/`)
    // A location is a quoted YAML string, whose backslashes node doubles.
    .replaceAll("'/work/app/", `'${join(folder, sep).replaceAll('\\', '\\\\')}`);
const runs = [
  { tests: test, code: noExport, tap: recorded('load-error'), exitCode: 1 },
  { tests: test, code: stub, tap: recorded('stub-one'), exitCode: 1 },
  { tests: `${test}${otherCase}`, code: stub, tap: recorded('stub-two'), exitCode: 1 },
  { tests: `${test}${otherCase}`, code: implementation, tap: recorded('green'), exitCode: 0 },
];

const writer = (name: string, fields: Record<string, unknown> = {}) => ({
  path: `brewers/${name}.md`,
  text: brewerText(name, {
    access: 'write',
    tree: 'task',
    git: { commit: true },
    produces: 'commits',
    ...fields,
  }),
});

describe('a test-first recipe through openDriver, on fake worktrees and an in-memory git', () => {
  let dir: TempDir;
  let store: EventStore;

  beforeEach(() => {
    dir = makeTempDir('test-first-driver');
    store = openSqliteEventStore(':memory:');
  });
  afterEach(async () => {
    store.close();
    await removeTree(dir.path);
  });

  it('proves the tests red, guards them, and ends with a red commit followed by a green commit', async () => {
    const clock = () => new Date('2026-10-18T12:00:00.000Z');
    const clone = join(dir.path, 'clone');
    let driver: Driver | undefined;
    const state = () => {
      assert.ok(driver !== undefined);
      return driver.state();
    };
    // The branch of each attempt worktree, by its folder.
    const branchOf = new Map<string, string>();
    const repo = snapshotGit({
      worktreeAt: (cwd) => repo.resolve(`refs/heads/${branchOf.get(cwd) ?? ''}`),
    });
    const initial = repo.commit(
      undefined,
      { 'readme.txt': 'hello\n', '.foedrum/test-map.jsonc': testMap },
      'Initial commit',
    );
    // Each attempt branch starts where its worktree does, and moves with its brewer's commits.
    const tips: Record<string, string> = {};
    const fake = fakeWorktrees({ root: join(dir.path, 'attempts'), commit: initial, tips });
    const manager: AttemptWorktrees = {
      ...fake,
      create: async (ref, base) => {
        const made = await fake.create(ref, base);
        // A check's branch too, which the next step's worktree starts at, as git makes one.
        const commit = repo.resolve(base) ?? made.commit;
        repo.setBranch(made.branch, commit);
        tips[made.branch] = commit;
        branchOf.set(made.path, made.branch);
        return { ...made, commit };
      },
    };
    const commit = (
      ref: { batchId: string; stepId: string; attempt: number },
      files: Record<string, string>,
      subject: string,
    ) => {
      const branch = attemptBranch(ref);
      const sha = repo.commit(repo.resolve(`refs/heads/${branch}`), files, subject);
      repo.setBranch(branch, sha);
      tips[branch] = sha;
    };
    const brewer = fakeBrewerRunner(({ ref }) => {
      if (ref.stepId === 'gauge' && ref.attempt === 1) {
        // The test imports a function the stub file does not export: a load error.
        commit(ref, { 'add.test.mjs': test, 'add.mjs': noExport }, 'Red: test adds two numbers');
      } else if (ref.stepId === 'gauge' && ref.attempt === 3) {
        // The guard refused the weakened test, so the Gauger's round it was handed to adds a case
        // of its own (ADR 0528): the stub fails it, so the round is proven red.
        commit(ref, { 'add.test.mjs': `${test}${otherCase}` }, 'Red: test adds two other numbers');
      } else if (ref.stepId === 'gauge') {
        commit(ref, { 'add.mjs': stub }, 'Red: a stub that throws');
      } else if (ref.attempt === 1) {
        commit(
          ref,
          { 'add.test.mjs': test.replace('assert.equal(add(1, 2), 3);', 'assert.ok(true);') },
          'Weaken the test',
        );
      } else {
        commit(ref, { 'add.mjs': implementation }, 'Green: add two numbers');
      }
      return behave.succeed();
    });
    // The test run: what node --test wrote for the files at the worktree's branch.
    const exec: ExecProcess = async (file, args, { cwd }) => {
      assert.deepEqual([file, args], [testLine, []]);
      const files = repo.get(repo.resolve(`refs/heads/${branchOf.get(cwd) ?? ''}`) ?? '')?.files;
      const run = runs.find(
        ({ tests, code }) => files?.['add.test.mjs'] === tests && files['add.mjs'] === code,
      );
      assert.ok(run !== undefined, `no recorded run for the files at ${cwd}`);
      mkdirSync(cwd, { recursive: true });
      writeFileSync(join(cwd, 'report.tap'), ranIn(run.tap, cwd));
      return { exitCode: run.exitCode, stdout: '', stderr: '', output: '' };
    };
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/nip.jsonc',
          text: recipeText('nip', [
            {
              id: 'gauge',
              brewer: 'gauger',
              model: 'standard',
              effort: 'larger',
              when: 'recipe.testFirst',
            },
            {
              id: 'red',
              check: 'test',
              expect: 'fail',
              of: 'gauge',
              when: 'recipe.testFirst',
              onFail: { goto: 'gauge', maxRounds: 1 },
            },
            { id: 'implement', brewer: 'cellarman', model: 'standard', effort: 'larger' },
            { id: 'green', check: 'test', onFail: { goto: 'implement', maxRounds: 1 } },
            // This driver has no code host, so the batch goes Stuck here (ADR 0084).
            { action: 'openPullRequest' },
          ]),
        },
      ],
      brewers: [
        writer('gauger'),
        writer('cellarman', { guards: ['requiresOutDoc', 'testsUnchanged'] }),
      ],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const mapAt = testMaps({
      git: repo.git,
      clone: () => clone,
      keptIn: () => 'repo',
      brewery: () => undefined,
    });
    const checks = createCheckRunner({
      state,
      checks: loaded.checks,
      repositoryChecks: () => ({
        build: null,
        typecheck: null,
        lint: null,
        format: null,
        test: testLine,
      }),
      testReport: () => undefined,
      testMap: { at: mapAt },
      exec,
      git: repo.git,
      clone: () => clone,
      env: { base: brewerBaseEnv(process.env, process.platform), forced: {} },
      clock,
    });
    const guarded = guardTests({
      runner: brewer,
      state,
      protects: ({ batchId, stepId }) => {
        const recipe = state().batches.get(batchId)?.recipe?.name ?? '';
        const guards = loaded.brewers.find(recipe, stepId)?.brewer.guards ?? [];
        return guards.includes('testsUnchanged') ? loaded.checks.redProof(recipe)?.of : undefined;
      },
      git: repo.git,
      clone: () => clone,
      testMap: mapAt,
    });
    driver = await openDriver({
      store,
      runner: stepRunner({
        brewer: guarded,
        check: checks,
        isCheck: ({ stepId }) => loaded.checks.find('nip', stepId) !== undefined,
      }),
      recipes: loaded.recipes,
      clock,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
    });
    try {
      const intake = createCommandLog({ store, recipes: loaded.recipes });
      intake.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, clock());
      const route = { kind: 'route', batchId: '12-1', recipe: 'nip', reason: 'label' } as const;
      intake.issue({ ...route, source: 'label' }, clock());
      // drive() returns while a check runs, and finishes it once ended.
      await waitUntil('the batch to stop brewing', async () => {
        if (state().batches.get('12-1')?.lane.kind !== 'brewing') return true;
        await driver?.drive();
        return false;
      });
      // Every step ran; the pull request has no code host to open on.
      const lane = state().batches.get('12-1')?.lane;
      assert.equal(
        lane?.kind === 'stuck' && lane.reason.kind === 'blocked' && lane.reason.stepId,
        'open-pull-request',
        JSON.stringify(lane),
      );
    } finally {
      driver.close();
    }

    const events = store.eventsAfter(0).map(({ event }) => event);
    const ends = events.flatMap((event) =>
      event.type === 'step.finished'
        ? [
            [
              `${event.stepId}#${event.attempt}`,
              event.outcome.kind === 'failed' ? event.outcome.reason : event.outcome.kind,
            ],
          ]
        : [],
    );
    assert.deepEqual(
      ends.map(([attempt]) => attempt),
      [
        'gauge#1',
        'red#1',
        'gauge#2',
        'red#2',
        'implement#1',
        'gauge#3',
        'red#3',
        'implement#2',
        'green#1',
        'open-pull-request#1',
      ],
    );
    assert.match(
      String(ends[1]?.[1]),
      /^the red proof of step gauge failed: the run has a load, compile, import or collection error: SyntaxError/,
    );
    assert.equal(ends[3]?.[1], 'succeeded');
    assert.equal(
      ends[4]?.[1],
      'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, add.test.mjs: assert.equal(add(1, 2), 3);',
    );
    // The refusal went to the Gauger once, and its round was proven red (ADR 0528).
    assert.equal(ends[5]?.[1], 'succeeded');
    assert.equal(ends[6]?.[1], 'succeeded');
    assert.equal(ends[7]?.[1], 'succeeded');
    assert.equal(ends[8]?.[1], 'succeeded');

    // Each brewer attempt that succeeded recorded the tip of its branch when it finished, the commit
    // its step's commits end at once the cleanup has removed the branch (ADR 0478).
    for (const [stepId, attempt] of [
      ['gauge', 1],
      ['gauge', 2],
      ['gauge', 3],
      ['implement', 2],
    ] as const) {
      const recorded = events.flatMap((event) =>
        event.type === 'step.finished' && event.stepId === stepId && event.attempt === attempt
          ? [event.tip]
          : [],
      );
      const branch = `refs/heads/foedrum/12-1/${stepId}/${attempt}`;
      assert.deepEqual(recorded, [repo.resolve(branch)], `${stepId}#${attempt}`);
    }

    // The green check ran on the bottle's branch: the red commits, then the green one.
    const greenStart = events.flatMap((event) =>
      event.type === 'step.started' && event.stepId === 'green' && event.worktree
        ? [event.worktree.commit]
        : [],
    );
    assert.equal(greenStart.length, 1);
    assert.deepEqual(repo.subjects(greenStart[0] ?? ''), [
      'Green: add two numbers',
      'Red: test adds two other numbers',
      'Red: a stub that throws',
      'Red: test adds two numbers',
      'Initial commit',
    ]);
  });
});
