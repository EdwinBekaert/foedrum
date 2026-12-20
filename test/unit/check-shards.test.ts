// The step of npm run check that waits for the test runs (#1715).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkSteps, runCheck } from '../../scripts/check.ts';
import { isMerge, isShard } from '../helpers/check-steps.ts';

const npmCli = '/usr/local/lib/node_modules/npm/bin/npm-cli.js';

describe('runCheck with a test run its runner rejects', () => {
  it('still merges the coverage, and fails naming the run with what the runner threw', async () => {
    const calls: string[][] = [];
    let written = '';
    const exitCode = await runCheck({
      env: { npm_execpath: npmCli },
      execPath: '/usr/local/bin/node',
      runProcess: async (_file, args) => {
        calls.push(args);
        // Not an Error, as a runner's rejection need not be one.
        if (isShard({ args }) && args.includes('--test-shard=1/4')) {
          return Promise.reject('the runner gave up');
        }
        return { exitCode: 0, output: '' };
      },
      cwd: '/work/tree',
      // No package.json up from cwd, so there is nothing to hold node_modules to.
      read: async () => undefined,
      write: (text) => {
        written += text;
      },
    });
    const shard = checkSteps(npmCli).find(isShard)?.label;
    assert.equal(exitCode, 1);
    assert.equal(calls.filter((args) => isMerge({ args })).length, 1);
    assert.ok(written.includes(`> ${shard}\nthe runner gave up\n`), written);
    assert.ok(written.endsWith(`✖ npm run check failed: ${shard}\n`), written);
  });
});
