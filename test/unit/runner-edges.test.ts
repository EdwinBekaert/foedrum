// What the runner for any agent does with an answer it cannot name. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { brewerRunnerWith, realRunnerDeps } from '../../src/brewers/runner.ts';
import type { AttemptStart } from '../../src/engine/brewer-runner.ts';
import type { StreamResult } from '../../src/platform/processes.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { attemptPlan } from '../helpers/attempt-plan.ts';

const attempt: AttemptStart = {
  ref: { batchId: '21-1', stepId: 'implement', attempt: 1 },
  limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
};

describe('the runner for any agent', () => {
  it('fails the attempt on a kill the stream process names and the runner does not know', async () => {
    const deps = realRunnerDeps(
      { agent: claudeAgent, program: '/opt/claude/bin/claude', plan: async () => attemptPlan() },
      async () => assert.fail('git was run'),
    );
    const answer = { exitCode: null, stderr: '', killed: 'unplugged' };
    const runner = brewerRunnerWith({
      ...deps,
      stream: async () => answer as unknown as StreamResult,
      files: { ...deps.files, writeSettings: () => {} },
    });
    const { ending } = await runner.start(attempt).ended;
    assert.equal(ending.kind, 'failed');
    assert.match(ending.kind === 'failed' ? ending.reason : '', /Unhandled kill "unplugged"/);
  });
});
