// Which step is the Taster of the tests, as wireDriver tells the red proof from the loaded recipes:
// the lone Taster right after the red proof. The driver is made through the factory; the red proof
// runs on a fake git, fake worktrees and a fake test run: no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { gitOnHistory, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { waitUntil } from '../helpers/load.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

const base = 'a'.repeat(40);
/** Where the second round started: code another step committed after the first round's tip. */
const codeAt = 'c'.repeat(40);
const deadlineAt = '2026-10-18T12:30:00.000Z';
const batchId = '13-1';

const answer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
const firstRoundDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- /dev/null',
  '+++ b/test/add.test.mjs',
  '@@ -0,0 +1,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
  '',
].join('\n');
/** A round that tightened the assertion the first round added. */
const rewriteDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- a/test/add.test.mjs',
  '+++ b/test/add.test.mjs',
  '@@ -2 +2 @@',
  '-  assert.equal(add(1, 2), 3);',
  "+  assert.equal(add(1, 2), 3, 'sums');",
  '',
].join('\n');

const reading: Git = (_cwd, args) => {
  if (args.some((arg) => arg.startsWith(`${codeAt}:`))) {
    return Promise.resolve(answer("test('adds two numbers', () => {\n});\n"));
  }
  if (args[0] === 'ls-files') return Promise.resolve(answer('package.json\0'));
  if (args.includes('--diff-filter=D')) return Promise.resolve(answer(''));
  if (args[0] === 'ls-tree') return Promise.resolve(answer('README.md\0'));
  if (args.at(-3) === codeAt) return Promise.resolve(answer(rewriteDiff));
  if (args[0] === 'diff' || args.includes('diff')) {
    return Promise.resolve(answer(firstRoundDiff));
  }
  return Promise.reject(new Error(`git ${args.join(' ')}`));
};

const taster = {
  path: 'brewers/taster.md',
  text: brewerText('taster', { output: { doc: 'taste.md', schema: 'tasting' } }),
};
/** A lone Taster right after the red proof, and one more after it. */
const tasting = (id: string) =>
  brewerStep(id, 'taster', {
    model: 'light',
    effort: 'small',
    lens: 'diff/test-design',
    onFindings: { goto: 'gauge', maxRounds: 2 },
  });
const stout = recipeText(
  'stout',
  [
    brewerStep('gauge', 'gauger', { model: 'light', effort: 'small' }),
    checkStep('red', 'test', {
      expect: 'fail',
      of: 'gauge',
      onFail: { goto: 'gauge', maxRounds: 1 },
    }),
    tasting('taste-tests'),
    tasting('taste'),
    { action: 'openPullRequest' },
  ],
  { testFirst: true },
);
const map = JSON.stringify({
  derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
  modules: [
    {
      name: 'api',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'test.tap' },
      coverage: 'none',
    },
  ],
});

describe('wireDriver: the Taster of the tests in the red proof', () => {
  const f = serveFixture();

  /** How the red proof ends a round on code that the findings of step `from` sent back. */
  const redOfRoundSentBy = async (from: string) => {
    const root = f.dir.path;
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({
            repositories: {
              'acme/api': repositoryConfig({
                checks: repositoryChecks({ test: 'npm test' }),
                tools: ['Bash(npm test*)'],
                testMap: 'brewery',
              }),
            },
          }),
          local: local({ workRoot: root, clones: { 'acme/api': join(root, 'clone') } }),
          testMaps: [{ path: 'test-maps/acme/api.jsonc', text: map }],
          brewery: {
            recipes: [{ path: 'recipes/stout.jsonc', text: stout }],
            brewers: [writerFile('gauger'), taster],
            lenses: [{ path: 'lenses/diff/test-design.md', text: '# Lens: test design\n' }],
          },
        },
      }),
    );
    assert.ok(result.kind === 'ready', JSON.stringify(result));
    const setup = { ...result.setup, workRoot: root, stateWorktree: stateWorktreePath(root) };
    const ofBatch = (event: Event): Event => ('batchId' in event ? { ...event, batchId } : event);
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId, order: { issue: 13 }, routeBy: deadlineAt }),
      recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'the label named it' }),
      ...attemptStartedAt('gauge', 1, base, {
        output: { tests: ['adds two numbers'], regressionTests: [] },
      }).map(ofBatch),
      ...attemptStartedAt('gauge', 2, codeAt, { route: { from, why: 'findings' } }).map(ofBatch),
      eventBuilders['step.scheduled']({
        batchId,
        stepId: 'red',
        attempt: 1,
        deadlineAt: '2999-01-01T00:00:00.000Z',
      }),
    ];
    f.store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    const { git } = gitOnHistory(lineOf(base, tipOf(1), codeAt, tipOf(2)), reading);
    const wired = await wireDriver(
      setup,
      f.shell({
        git,
        worktrees: async () => fakeWorktrees({ root: join(root, 'attempts'), commit: tipOf(2) }),
        exec: async (_line, _args, { cwd }) => {
          mkdirSync(cwd, { recursive: true });
          writeFileSync(join(cwd, 'test.tap'), 'TAP version 13\nok 1 - adds two numbers\n1..1\n');
          return { exitCode: 0, stdout: '', stderr: '', output: '' };
        },
      }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    try {
      await waitUntil('the red proof to end', async () => {
        const red = wired.driver.state().batches.get(batchId)?.steps.get('red');
        if (red?.attempts.get(1)?.phase === 'finished') return true;
        await wired.driver.drive();
        return false;
      });
    } finally {
      wired.driver.close();
    }
    return f.store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.finished' && event.stepId === 'red' && event.attempt === 1
          ? [event.outcome]
          : [],
      );
  };

  it('proves a round on code that rewrote a first-round test when the Taster right after the red proof sent it', async () => {
    assert.deepEqual(await redOfRoundSentBy('taste-tests'), [
      { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } },
    ]);
  });

  it('refuses the same round when a later Taster sent it: regression test', async () => {
    assert.deepEqual(await redOfRoundSentBy('taste'), [
      {
        kind: 'failed',
        retryable: false,
        reason:
          'the red proof of step gauge failed: no test fails, so none shows the behaviour missing',
      },
    ]);
  });
});
