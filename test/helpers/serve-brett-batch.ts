// A batch of one Brewery recipe whose Brett step runs through `foedrum serve`'s wiring, for tests
// of what the engine does around the brewers' own answers: fake scratch trees in a test folder, a
// test command that passes whatever the tree holds but a changed `add`, and git that holds one file.
// No process starts.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runServe, type ServeShell } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Git } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { testGuidance } from './brewery-files.ts';
import { fakeBranchPush } from './fake-branch-push.ts';
import { ghOver } from './fake-gh.ts';
import { fakeGitHubApi } from './fake-github-api.ts';
import { fakeLock } from './fake-lock.ts';
import { FAKE_COMMIT, fakeWorktreeMerge, fakeWorktrees } from './fake-worktrees.ts';
import { brewerStep } from './recipe-steps.ts';
import { brewer, config, local, serveInputs } from './serve-brewery.ts';
import type { TempDir } from './temp-dir.ts';

const t0 = new Date('2026-11-03T12:00:00.000Z');

/** The cellarman brews, a blocking Brett mutates its change and sends its survivors back to brew. */
export const blockingBrett = JSON.stringify({
  name: 'tasting',
  type: 'brew',
  description: 'Brews an order, then has a blocking Brett mutate its change.',
  guidance: testGuidance,
  steps: [
    brewerStep('brew', 'cellarman', { model: 'light', effort: 'small' }),
    brewerStep('brett', 'brett', {
      model: 'standard',
      effort: 'moderate',
      blocking: true,
      onBlocked: { findings: { goto: 'brew', maxRounds: 1 } },
    }),
    { action: 'openPullRequest' },
  ],
  testFirst: false,
});

const map = JSON.stringify({
  derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
  modules: [
    {
      name: 'web',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'report.tap' },
      coverage: 'none',
    },
  ],
});

export const code = [
  'export const add = (a, b) => a + b;',
  'export const clamp = (n) => (n > 10 ? 10 : n);',
  '',
].join('\n');

const diff = [
  'diff --git a/src/add.mjs b/src/add.mjs',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/add.mjs',
  '@@ -0,0 +1,2 @@',
  '+export const add = (a, b) => a + b;',
  '+export const clamp = (n) => (n > 10 ? 10 : n);',
  '',
].join('\n');

/** Batch 12-1 brewed by runServe with `recipe`, each attempt ending with `output`'s out doc. */
export const brewServed = async (
  { dir, store }: { dir: TempDir; store: EventStore },
  recipe: string,
  output: (ref: AttemptRef) => Extract<AttemptEnd['ending'], { kind: 'succeeded' }>['output'],
) => {
  const files = serveInputs().files;
  const result = serveSetup(
    serveInputs({
      files: {
        ...files,
        config: config({}, { testMap: 'brewery' }),
        local: local({ workRoot: dir.path }),
        brewery: {
          ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
          recipes: [{ path: 'recipes/tasting.jsonc', text: recipe }],
          brewers: [{ path: 'brewers/cellarman.md', text: brewer }],
        },
        testMaps: [{ path: 'test-maps/acme/web.jsonc', text: map }],
      },
    }),
  );
  assert.ok(result.kind === 'ready', JSON.stringify(result));
  const { setup } = result;
  const log = createCommandLog({ store, recipes: setup.recipes });
  log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, t0);
  log.issue(
    { kind: 'route', batchId: '12-1', recipe: 'tasting', reason: 'label', source: 'label' },
    t0,
  );
  const api = fakeGitHubApi({
    login: 'ann',
    issues: {
      'acme/brewery': [
        { number: 12, labels: [], author: 'ann', title: 'Add clamp', body: 'Add clamp.' },
      ],
    },
  });
  const controller = new AbortController();
  let ticks = 0;
  const runner: BrewerRunner = {
    start: ({ ref }) => ({
      ended: Promise.resolve({ ending: { kind: 'succeeded', output: output(ref) } }),
      stop: () => {},
    }),
    progress: () => undefined,
  };
  // Each scratch tree a folder of the test's, with the commit's file and the mutant's edit.
  let trees = 0;
  const commitTree: CommitTree = async (commit, use, options = {}) => {
    assert.equal(commit, FAKE_COMMIT);
    trees += 1;
    const path = join(dir.path, 'scratch', String(trees));
    const file = join(path, 'src', 'add.mjs');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, code);
    if (options.edit !== undefined) {
      writeFileSync(join(path, ...options.edit.file.split('/')), options.edit.rewrite(code));
    }
    return use(path);
  };
  // The test command: two tests of add and one of clamp below ten, written as TAP.
  const exec: ExecProcess = async (file, _args, options) => {
    assert.equal(file, 'npm test');
    const source = readFileSync(join(options.cwd, 'src', 'add.mjs'), 'utf8');
    const adds = source.includes('a + b;');
    const points = [
      `${adds ? 'ok' : 'not ok'} 1 - adds two numbers`,
      `${adds ? 'ok' : 'not ok'} 2 - adds negatives`,
      'ok 3 - clamps small numbers',
    ];
    writeFileSync(join(options.cwd, 'report.tap'), `TAP version 13\n${points.join('\n')}\n1..3\n`);
    return { exitCode: adds ? 0 : 1, stdout: '', stderr: '', output: '' };
  };
  const git: Git = async (_cwd, args) => {
    if (args.includes('diff')) return { code: 0, stdout: diff, stderr: '' };
    if (args.includes('cat-file') && args.includes(`${FAKE_COMMIT}:src/add.mjs`)) {
      return { code: 0, stdout: code, stderr: '' };
    }
    // The test files named exist at the commit, however the engine asks.
    if (args.includes('ls-tree') || args.includes('ls-files')) {
      const named = args.findLast((arg) => arg.endsWith('.test.ts')) ?? '';
      return { code: 0, stdout: `${named}\n`, stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const shell: ServeShell = {
    out: () => {},
    signal: controller.signal,
    clock: () => t0,
    wait: async () => {
      ticks += 1;
      const lane = createCommandLog({ store, recipes: setup.recipes }).state().batches.get('12-1')
        ?.lane.kind;
      if (lane === 'on_tap' || lane === 'stuck' || ticks > 30) controller.abort();
    },
    lock: () => fakeLock('cellar'),
    openStore: () => store,
    stateBranch: () => ({
      start: async () => ({ decision: 'ready' }),
      flush: async () => ({ kind: 'unchanged' }),
    }),
    worktrees: async () => fakeWorktrees({ root: join(dir.path, 'acme.web', 'attempts') }),
    merge: () => fakeWorktreeMerge(),
    push: () => fakeBranchPush(),
    commitTree: () => commitTree,
    runner: () => runner,
    exec,
    setup: () => Promise.reject(new Error('no repository setup runs here')),
    gh: ghOver(api.fetch).exec,
    git,
  };
  assert.equal(await runServe(setup, shell), 0);
  const events = store.eventsAfter(0);
  const batch = createCommandLog({ store, recipes: setup.recipes }).state().batches.get('12-1');
  assert.ok(batch !== undefined);
  return { events, batch, trees, api };
};
