// The scratch tree maker wireDriver makes once from the shell's `commitTree` and gives to the red
// proof, Brett's mutant runs and the survivor claims; a shell without one wires them all without
// it. The driver is made through the factory; the red proof runs on a fake git, fake worktrees and
// a fake test run: no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { gitOnHistory, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { waitUntil } from '../helpers/load.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('wireDriver: the scratch tree maker', () => {
  const f = serveFixture();
  const wire = (overrides: Parameters<typeof f.shell>[0]) =>
    wireDriver(
      f.setup,
      f.shell(overrides),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );

  it('wires a driver from a shell that makes scratch trees, asking for none until a mutant runs', async () => {
    const asked: string[] = [];
    const commitTree: CommitTree = async (_commit, use) => use('scratch');
    const { driver } = await wire({
      commitTree: (repository) => {
        asked.push(repository.repo);
        return commitTree;
      },
    });
    assert.ok(driver !== undefined);
    assert.deepEqual(asked, []);
  });

  it('wires a driver from a shell that makes none', async () => {
    const { driver } = await wire({});
    assert.ok(driver !== undefined);
  });

  describe('the red proof of a round a mutant step sent back', () => {
    const base = 'a'.repeat(40);
    const roundStart = tipOf(1);
    const roundTip = tipOf(2);
    const deadlineAt = '2026-10-18T12:30:00.000Z';
    const code = 'export const add = (a, b) => a + b;\n';
    const survivor = {
      file: 'src/add.mjs',
      line: 1,
      description: 'add subtracts',
      original: 'export const add = (a, b) => a + b;',
      replacement: 'export const add = (a, b) => a - b;',
      verdict: { kind: 'survived' },
      durationMs: 0,
    } as const;
    const answer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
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
    const roundDiff = [
      'diff --git a/test/old.test.mjs b/test/old.test.mjs',
      '--- a/test/old.test.mjs',
      '+++ b/test/old.test.mjs',
      '@@ -3,0 +4,3 @@',
      "+test('adds negatives', () => {",
      '+  assert.ok(true);',
      '+});',
      '',
    ].join('\n');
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
    const reading: Git = (_cwd, args) => {
      if (args[0] === 'cat-file' && args.includes(`${roundTip}:src/add.mjs`)) {
        return Promise.resolve(answer(code));
      }
      const startRead = args.find((arg) => arg.startsWith(`${roundStart}:`));
      if (startRead !== undefined) {
        return Promise.resolve(
          answer("test('merges', () => {});\ntest('adds two numbers', () => {});\n"),
        );
      }
      if (args[0] === 'ls-files') return Promise.resolve(answer('package.json\0'));
      if (args.includes('--diff-filter=D')) return Promise.resolve(answer(''));
      if (args[0] === 'ls-tree') return Promise.resolve(answer('README.md\0test/old.test.mjs\0'));
      if (args.at(-3) === roundStart) return Promise.resolve(answer(roundDiff));
      if (args.at(-2) === tipOf(1)) return Promise.resolve(answer(firstRoundDiff));
      if (args[0] === 'diff') return Promise.resolve(answer(firstRoundDiff + roundDiff));
      return Promise.reject(new Error(`git ${args.join(' ')}`));
    };

    it('asks the shell for a scratch tree to run the survivors of Brett in', async () => {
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
              recipes: [
                {
                  path: 'recipes/stout.jsonc',
                  text: recipeText(
                    'stout',
                    [
                      brewerStep('gauge', 'gauger', { model: 'light', effort: 'small' }),
                      checkStep('red', 'test', {
                        expect: 'fail',
                        of: 'gauge',
                        onFail: { goto: 'gauge', maxRounds: 1 },
                      }),
                      { action: 'openPullRequest' },
                    ],
                    { testFirst: true },
                  ),
                },
              ],
              brewers: [
                {
                  path: 'brewers/gauger.md',
                  text: brewerText('gauger', {
                    access: 'write',
                    tree: 'task',
                    git: { commit: true },
                    produces: 'commits',
                  }),
                },
              ],
            },
          },
        }),
      );
      assert.equal(result.kind, 'ready', JSON.stringify(result));
      if (result.kind !== 'ready') return;
      const setup = { ...result.setup, workRoot: root, stateWorktree: stateWorktreePath(root) };
      // The batch the fixture routed is the stout recipe's before this one's: a batch of its own.
      const batchId = '13-1';
      const ofBatch = (event: Event): Event => ('batchId' in event ? { ...event, batchId } : event);
      const brett = { batchId, stepId: 'mutants', attempt: 1 };
      const events: Event[] = [
        eventBuilders['batch.ordered']({ batchId, order: { issue: 13 }, routeBy: deadlineAt }),
        recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'the label named it' }),
        ...attemptStartedAt('gauge', 1, base, {
          output: { tests: ['adds two numbers'], regressionTests: [] },
        }).map(ofBatch),
        eventBuilders['step.scheduled']({ ...brett, deadlineAt }),
        eventBuilders['step.started']({
          ...brett,
          worktree: {
            repo: 'acme/api',
            path: join(root, 'mutants'),
            branch: 'foedrum/12-1/mutants/1',
            commit: roundStart,
          },
        }),
        eventBuilders['step.finished']({
          ...brett,
          outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): survivors' },
          mutants: [survivor],
        }),
        ...attemptStartedAt('gauge', 2, roundStart, {
          route: { from: 'mutants', why: 'findings' },
        }).map(ofBatch),
        // Far ahead of the system clock the red proof reads, so its survivor runs may start.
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
      const asked: string[] = [];
      const opened: string[] = [];
      const edited: boolean[] = [];
      const editedPaths: string[] = [];
      const commitTree: CommitTree = async (commit, use, options = {}) => {
        const path = join(root, 'scratch', String(opened.length + 1));
        opened.push(commit);
        edited.push(options.edit !== undefined);
        if (options.edit !== undefined) editedPaths.push(path);
        mkdirSync(path, { recursive: true });
        writeFileSync(join(path, 'mutated'), options.edit?.rewrite(code) ?? code);
        return use(path);
      };
      const { git } = gitOnHistory(lineOf(base, tipOf(1), roundTip), reading);
      const wired = await wireDriver(
        setup,
        f.shell({
          git,
          commitTree: (repository) => {
            asked.push(repository.repo);
            return commitTree;
          },
          worktrees: async () => fakeWorktrees({ root: join(root, 'attempts'), commit: roundTip }),
          // The mutated file fails the new test, as the survivor's edit makes the test fail.
          exec: async (_line, _args, { cwd }) => {
            mkdirSync(cwd, { recursive: true });
            const mutated = editedPaths.some((path) => cwd.startsWith(path));
            writeFileSync(
              join(cwd, 'test.tap'),
              [
                'TAP version 13',
                'ok 1 - merges',
                'ok 2 - adds two numbers',
                mutated
                  ? "not ok 3 - adds negatives\n  ---\n  location: 'test/old.test.mjs:4:1'\n  code: 'ERR_ASSERTION'\n  error: 'expected the sum'\n  ..."
                  : 'ok 3 - adds negatives',
                '1..3',
                '',
              ].join('\n'),
            );
            return { exitCode: mutated ? 1 : 0, stdout: '', stderr: '', output: '' };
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
      const ended = f.store
        .eventsAfter(0)
        .flatMap(({ event }) =>
          event.type === 'step.finished' && event.stepId === 'red' ? [event.outcome] : [],
        );
      assert.deepEqual(ended, [{ kind: 'succeeded', output: { shownBy: ['adds negatives'] } }]);
      assert.ok(asked.length > 0);
      assert.deepEqual([...new Set(asked)], ['acme/api']);
      // The unmutated run that times the survivor, and the survivor's own run.
      assert.deepEqual(opened, [roundTip, roundTip]);
      assert.deepEqual([...edited].sort(), [false, true]);
    });
  });
});
