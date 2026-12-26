// What the runner for any agent does with an answer it cannot name. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { brewerRunnerWith, realRunnerDeps } from '../../src/brewers/runner.ts';
import type { AttemptStart } from '../../src/engine/brewer-runner.ts';
import type { StreamResult } from '../../src/platform/processes.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';

const assembled = assembleBrewerPrompt('Make the tests pass.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');

const plan: AttemptPlan = {
  cwd: '/work/tree',
  env: { PATH: '/usr/bin' },
  prompt: assembled.prompt,
  call: {
    model: 'claude-haiku-5-5',
    effort: 'low',
    tools: ['Read'],
    session: { kind: 'new', id: '00000000-0000-4000-8000-000000000001' },
  },
  permissions: { allow: ['Read'], deny: [], sandbox: false },
  settingsFile: '/work/attempt/settings.json',
};

const attempt: AttemptStart = {
  ref: { batchId: '21-1', stepId: 'implement', attempt: 1 },
  limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
};

describe('the runner for any agent', () => {
  it('fails the attempt on a kill the stream process names and the runner does not know', async () => {
    const deps = realRunnerDeps(
      { agent: claudeAgent, program: '/opt/claude/bin/claude', plan: async () => plan },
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
