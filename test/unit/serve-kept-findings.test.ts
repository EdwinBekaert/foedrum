// A Taster's findings that name a test the Gauger wrote go back to the Gauger through `foedrum
// serve` (ADR 0528): the driver wiring reads the tests the guard keeps from git, in the recipe the
// Taster's attempt was scheduled under, and the engine sends the batch to the Gauger along the
// Taster's route. An in-memory store, fake worktrees, a fake GitHub, a fake test command and git
// that answers before any process starts (ADR 0021).

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Git } from '../../src/workspace/git.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import { FAKE_COMMIT, fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
import { brewer, config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const recipe = JSON.stringify({
  name: 'nip',
  type: 'brew',
  description: 'Proves the tests red, brews, and tastes once more after a round back.',
  guidance: testGuidance,
  steps: [
    brewerStep('gauge', 'gauger', { model: 'light', effort: 'small' }),
    checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
    brewerStep('implement', 'cellarman', { model: 'light', effort: 'small' }),
    brewerStep('taste', 'taster', {
      lens: 'diff/correctness',
      model: 'light',
      effort: 'small',
      onFindings: { goto: 'implement', maxRounds: 1 },
    }),
    { action: 'openPullRequest' },
  ],
});
const taster = `---
{
  "name": "taster",
  "description": "Reviews the change.",
  "version": 1,
  "inputs": [{ "name": "order", "from": "order" }],
  "output": { "doc": "taste.md", "schema": "tasting" },
  "produces": "report",
  "tools": { "allow": ["Read"] },
  "access": "read",
  "tree": "task",
  "deadline": "10m",
  "maxAttempts": 1
}
---
Review the change made for the order in {order}.
`;
const cellarman = brewer.replace(
  '"maxAttempts": 1',
  '"maxAttempts": 1,\n  "guards": ["testsUnchanged"]',
);
const gauger = brewer.replace('"name": "cellarman"', '"name": "gauger"');
const testMap = JSON.stringify({
  derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
  modules: [
    {
      name: 'web',
      code: ['add.mjs'],
      tests: { paths: ['add.test.mjs'] },
      testReport: { format: 'tap', path: 'report.tap' },
      coverage: 'none',
    },
  ],
});
const failingTap =
  "TAP version 13\nnot ok 1 - adds two numbers\n  ---\n  error: 'not implemented'\n  ...\n1..1\n";
// The Gauger's red commit: one line of a new test file. Nothing else changes any file.
const gaugedLine = "test('adds two numbers', () => assert.equal(add(1, 2), 3));";
const gaugeDiff = `diff --git a/add.test.mjs b/add.test.mjs\n--- /dev/null\n+++ b/add.test.mjs\n@@ -0,0 +1 @@\n+${gaugedLine}\n`;

const found = (file: string, line: number) => ({
  file,
  line,
  severity: 'major' as const,
  why: 'the assertion cannot fail',
  introduced: true,
});

describe('runServe, a Taster that names a test the Gauger wrote (ADR 0528)', () => {
  const f = serveFixture();

  /** Serve brewing batch 14-1 until it stops, the Taster ending blocked with `findings`. */
  const brewWith = async (findings: readonly ReturnType<typeof found>[]) => {
    const files = serveInputs().files;
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          config: config({}, { testReport: { format: 'tap' } }),
          local: local({ workRoot: f.dir.path }),
          brewery: {
            recipes: [{ path: 'recipes/nip.jsonc', text: recipe }],
            brewers: [
              { path: 'brewers/cellarman.md', text: cellarman },
              { path: 'brewers/gauger.md', text: gauger },
              { path: 'brewers/taster.md', text: taster },
            ],
            lenses: [{ path: 'lenses/diff/correctness.md', text: '# Lens: correctness\n' }],
          },
        },
      }),
    );
    assert.ok(result.kind === 'ready', JSON.stringify(result));
    const log = createCommandLog({ store: f.store, recipes: result.setup.recipes });
    log.issue({ kind: 'order', batchId: '14-1', order: { issue: 14 } }, t0);
    log.issue(
      { kind: 'route', batchId: '14-1', recipe: 'nip', reason: 'label', source: 'label' },
      t0,
    );
    const brewed: string[] = [];
    const runner: BrewerRunner = {
      start: ({ ref }) => {
        // Batch 12-1 of the fixture brews too.
        if (ref.batchId === '14-1') brewed.push(ref.stepId);
        const end: AttemptEnd =
          ref.stepId === 'taste'
            ? {
                ending: {
                  kind: 'blocked',
                  blockerKind: 'findings',
                  summary: 'The tests cannot fail',
                  findings: [...findings],
                },
              }
            : { ending: { kind: 'succeeded', output: { status: 'done', summary: 'Brewed' } } };
        return { ended: Promise.resolve(end), stop: () => {} };
      },
      progress: () => undefined,
    };
    const exec: ExecProcess = async (_file, _args, options) => {
      if (options.cwd !== undefined) {
        mkdirSync(options.cwd, { recursive: true });
        writeFileSync(join(options.cwd, 'report.tap'), failingTap);
      }
      return { exitCode: 1, stdout: failingTap, stderr: '', output: failingTap };
    };
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    const [mapBlob, testBlob] = ['a'.repeat(40), 'b'.repeat(40)];
    const git: Git = async (_cwd, args) => {
      const path = args.at(-1) ?? '';
      if (args.includes('ls-tree')) {
        // The Gauger's test file is at its tip and on the Cellarman's branch, not where it started.
        const at = args[args.indexOf('--') - 1] ?? '';
        if (path !== '.foedrum/test-map.jsonc' && at === FAKE_COMMIT) return ok('');
        const blob = path === '.foedrum/test-map.jsonc' ? mapBlob : testBlob;
        return ok(`100644 blob ${blob}\t${path}\u0000`);
      }
      if (args[0] === 'cat-file') return ok(path === mapBlob ? testMap : `${gaugedLine}\n`);
      if (args[0] === 'ls-files') return ok('package.json\u0000');
      if (args.includes('--diff-filter=D')) return ok('');
      // Every attempt of the Cellarman changes nothing of the Gauger's tests.
      return ok(/\/implement\/\d+$/.test(args[args.indexOf('--') - 1] ?? '') ? '' : gaugeDiff);
    };
    const code = await runServe(
      result.setup,
      f.shell({
        runner: () => runner,
        worktrees: async () => fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') }),
        exec,
        git,
        wait: async () => {
          f.calls.push('wait');
          const lane = log.state().batches.get('14-1')?.lane.kind;
          if (lane === 'on_tap' || lane === 'stuck' || f.calls.length > 60) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0);
    return { brewed, batch: log.state().batches.get('14-1') };
  };

  it("sends the batch to the Gauger, along the Taster's route, and records which findings are its own", async () => {
    const { brewed, batch } = await brewWith([found('add.test.mjs', 1), found('add.mjs', 7)]);
    // The Gauger's round counts as the route's only round: the second Taster stops the batch.
    assert.deepEqual(brewed, ['gauge', 'implement', 'taste', 'gauge', 'implement', 'taste']);
    const first = batch?.steps.get('taste')?.attempts.get(1);
    assert.deepEqual(first?.phase === 'finished' && first.findings?.ofGauger, [0]);
    const round = batch?.steps.get('gauge')?.attempts.get(2);
    assert.deepEqual(round?.route, { from: 'taste', why: 'findings' });
    assert.equal(batch?.lane.kind === 'stuck' && batch.lane.reason.kind, 'blocked');
  });

  it('sends the batch to the Cellarman, as before, when no finding names a test the Gauger wrote: regression test', async () => {
    const { brewed, batch } = await brewWith([found('add.mjs', 7)]);
    assert.deepEqual(brewed, ['gauge', 'implement', 'taste', 'implement', 'taste']);
    const first = batch?.steps.get('taste')?.attempts.get(1);
    assert.equal(first?.phase === 'finished' && first.findings?.ofGauger, undefined);
  });
});
