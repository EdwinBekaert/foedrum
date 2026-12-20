// How npm run check names its sharded test runs, and what the budget reporter does with what a
// shard sends it.

import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { checkSteps } from '../../scripts/check.ts';
import { budgetReporter, type TestEvent } from '../../scripts/test-budget-reporter.ts';

const npmCli = '/usr/local/lib/node_modules/npm/bin/npm-cli.js';

// The labels between npm run typecheck and lint and the seven guards: the test runs and merge.
const testLabels = (steps: { label: string }[]): string[] =>
  steps.slice(2, -7).map(({ label }) => label);

describe("the labels of npm run check's test steps", () => {
  it('name each shard of every unit file, the property and chaos run and the merge', () => {
    assert.deepEqual(testLabels(checkSteps(npmCli)), [
      'node --test (every test file in test/unit/, shard 1/4, with coverage)',
      'node --test (every test file in test/unit/, shard 2/4, with coverage)',
      'node --test (every test file in test/unit/, shard 3/4, with coverage)',
      'node --test (every test file in test/unit/, shard 4/4, with coverage)',
      'node --test (every test file in test/property/ and test/chaos/, with coverage)',
      'node scripts/merge-coverage.ts',
    ]);
  });

  it('count the test files the change reaches in each run', () => {
    const files = [
      'test/unit/c.test.ts',
      'test/property/p.test.ts',
      'test/unit/a.test.ts',
      'test/unit/b.test.ts',
    ];
    assert.deepEqual(testLabels(checkSteps(npmCli, { kind: 'some', files }, false, 2)), [
      'node --test (2 test files the change reaches, shard 1/2)',
      'node --test (1 test file the change reaches, shard 2/2)',
      'node --test (1 test file the change reaches, one process per file)',
    ]);
  });
});

describe('the budget reporter on what a shard sends it', () => {
  const cwd = resolve('work');

  // Fails the run in CI for any file that took over 1 ms.
  const report = async (event: TestEvent) => {
    let failed = false;
    const reporter = budgetReporter({
      budgetMs: 1,
      cwd,
      slowest: 5,
      ci: true,
      fail: () => {
        failed = true;
      },
    });
    let text = '';
    const source = (async function* () {
      yield event;
    })();
    for await (const chunk of reporter(source)) text += chunk;
    return { failed, text };
  };

  // Recorded from node 24 under --experimental-test-isolation=none: one summary, of the whole
  // run, naming no file. No CPU time comes with it, since no runner started the process.
  const shardSummary: TestEvent = { type: 'test:summary', data: { duration_ms: 944 } };

  it('lists and fails nothing for the one summary, which names no file', async () => {
    assert.deepEqual(await report(shardSummary), { failed: false, text: '' });
  });

  it('would fail that summary if it named a unit file', async () => {
    const file = join(cwd, 'test', 'unit', 'a.test.ts');
    const { failed, text } = await report({
      ...shardSummary,
      data: { ...shardSummary.data, file },
    });
    assert.equal(failed, true);
    assert.match(text, /✖ test\/unit\/a\.test\.ts took 0\.94 s of wall time/);
  });
});
