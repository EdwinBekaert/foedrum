// A Gauger round the Cellarman's findings route sent back, through `foedrum serve` (ADR 0474): the
// serve wiring tells the red proof which step is the Cellarman's, so the round that only updated an
// older test is proven by passing. An in-memory store, fake worktrees, a fake GitHub and a fake
// test command; no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Git } from '../../src/workspace/git.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
import { brewer, config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('runServe', () => {
  const f = serveFixture();
  const { shell } = f;

  describe('a Gauger round the Cellarman sent back (ADR 0474)', () => {
    // The step `sender` finds the tests wrong and sends the Gauger's round back, once.
    const recipe = (sender: 'implement' | 'review') =>
      JSON.stringify({
        name: 'nip',
        type: 'brew',
        description: 'Proves the tests red, then brews; a step may send them back.',
        guidance: testGuidance,
        steps: [
          brewerStep('gauge', 'gauger', { model: 'light', effort: 'small' }),
          checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
          brewerStep('implement', 'cellarman', {
            model: 'light',
            effort: 'small',
            ...routes(sender, 'implement'),
          }),
          brewerStep('review', 'reviewer', {
            model: 'light',
            effort: 'small',
            ...routes(sender, 'review'),
          }),
          { action: 'openPullRequest' },
        ],
      });
    const routes = (sender: string, id: string) =>
      sender === id ? { onBlocked: { findings: { goto: 'gauge', maxRounds: 1 } } } : {};
    const guarded = brewer.replace(
      '"maxAttempts": 1',
      '"maxAttempts": 1,\n  "guards": ["testsUnchanged"]',
    );
    // A brewer of the same step shape with no guard: the round it sends back is not the Cellarman's,
    // and is proven by passing as well (a Taster's or a mutant step's findings route does the same).
    const reviewer = brewer.replace('"name": "cellarman"', '"name": "reviewer"');
    const gauger = brewer
      .replace('"name": "cellarman"', '"name": "gauger"')
      .replace('"brew.md", "schema": "outDoc"', '"gauge.md", "schema": "gauge"');
    const webMap = JSON.stringify({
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
    const failing =
      "TAP version 13\nnot ok 1 - adds two numbers\n  ---\n  error: 'not implemented'\n  ...\n1..1\n";
    // The report places the test at the declaration the round rewrote, an older test's.
    const passing =
      "TAP version 13\nok 1 - adds two numbers\n  ---\n  location: 'add.test.mjs:1:1'\n  ...\n1..1\n";
    // The Gauger's round: a line of a test file the base already holds.
    const updatedLine = "test('adds two numbers', () => assert.equal(add(1, 2), 3, 'adds'));";
    const updated = `diff --git a/add.test.mjs b/add.test.mjs\n--- a/add.test.mjs\n+++ b/add.test.mjs\n@@ -1 +1 @@\n-test('adds two numbers', () => assert.equal(add(1, 2), 3));\n+${updatedLine}\n`;
    const gauged = {
      status: 'done',
      summary: 'Named the tests',
      tests: ['adds two numbers'],
      regressionTests: [],
      assumptions: [],
    };

    // The clone: a test map at every commit, the test file in the base, the Gauger's updated line
    // on its branches, and nothing on the Cellarman's.
    const clonedGit: Git = async (_cwd, args) => {
      const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
      const path = args.at(-1) ?? '';
      const [mapBlob, testBlob] = ['a'.repeat(40), 'b'.repeat(40)];
      const end = args.indexOf('--');
      if (args.includes('ls-tree')) {
        if (args.includes('--name-only')) return ok('add.test.mjs\0');
        const at = args[end - 1] ?? '';
        if (path === '.foedrum/test-map.jsonc') return ok(`100644 blob ${mapBlob}\t${path}\0`);
        return at.startsWith('refs/heads/') ? ok(`100644 blob ${testBlob}\t${path}\0`) : ok('');
      }
      if (args[0] === 'cat-file') return ok(path === mapBlob ? webMap : `${updatedLine}\n`);
      if (args[0] === 'ls-files') return ok('package.json\0');
      if (args[0] === 'rev-list') return ok('');
      if (args.includes('--diff-filter=D') || args.includes('--name-only')) return ok('');
      return ok(args[end - 1]?.includes('/implement/') ? '' : updated);
    };

    const brew = async (sender: 'implement' | 'review') => {
      const files = serveInputs().files;
      const result = serveSetup(
        serveInputs({
          files: {
            ...files,
            config: config({}, {}),
            local: local({ workRoot: f.dir.path }),
            brewery: {
              recipes: [{ path: 'recipes/nip.jsonc', text: recipe(sender) }],
              brewers: [
                { path: 'brewers/cellarman.md', text: guarded },
                { path: 'brewers/gauger.md', text: gauger },
                { path: 'brewers/reviewer.md', text: reviewer },
              ],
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
      // The sender's first attempt finds an older test wrong; every other attempt succeeds.
      const brewing: BrewerRunner = {
        start: ({ ref }) => {
          const ending =
            ref.stepId === sender && ref.attempt === 1
              ? ({
                  kind: 'blocked',
                  blockerKind: 'findings',
                  summary: 'An older test must change',
                } as const)
              : ({ kind: 'succeeded', output: gauged } as const);
          return { ended: Promise.resolve({ ending }), stop: () => {} };
        },
        progress: () => undefined,
      };
      const taps = [failing, passing];
      const exec: ExecProcess = async (_file, _args, options) => {
        const stdout = taps.shift() ?? passing;
        if (options.cwd !== undefined) {
          mkdirSync(options.cwd, { recursive: true });
          writeFileSync(join(options.cwd, 'report.tap'), stdout);
        }
        return { exitCode: 1, stdout, stderr: '', output: stdout };
      };
      const code = await runServe(
        result.setup,
        shell({
          runner: () => brewing,
          exec,
          git: clonedGit,
          wait: async () => {
            f.calls.push('wait');
            const lane = log.state().batches.get('14-1')?.lane.kind;
            if (lane === 'on_tap' || lane === 'stuck' || f.calls.length > 40) f.controller.abort();
          },
        }),
      );
      assert.equal(code, 0);
      return log.state().batches.get('14-1');
    };

    const redEnding = (batch: Awaited<ReturnType<typeof brew>>, attempt: number) => {
      const red = batch?.steps.get('red')?.attempts.get(attempt);
      return red?.phase === 'finished' ? red.outcome : undefined;
    };

    it("proves the Gauger's round by passing when the step that sent it back has the testsUnchanged guard", async () => {
      const batch = await brew('implement');
      assert.equal(batch?.lane.kind, 'on_tap');
      assert.deepEqual(redEnding(batch, 2), {
        kind: 'succeeded',
        output: { shownBy: ['adds two numbers'] },
      });
    });

    it("proves the same round by passing when the step that sent it back has no such guard, so is not the Cellarman's", async () => {
      const batch = await brew('review');
      assert.deepEqual(redEnding(batch, 2), {
        kind: 'succeeded',
        output: { shownBy: ['adds two numbers'] },
      });
    });
  });
});
