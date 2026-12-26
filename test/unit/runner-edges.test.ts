// What the runner for any agent does with an answer it cannot name, and the headless runner of a
// resume with a runner for the checks too. No process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { headlessRunner } from '../../src/brewers/interactive-runner.ts';
import { brewerRunnerWith, realRunnerDeps } from '../../src/brewers/runner.ts';
import type { AttemptStart } from '../../src/engine/brewer-runner.ts';
import type { ExecProcess, StreamResult } from '../../src/platform/processes.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { agentPlan } from '../helpers/agent-plan.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const attempt: AttemptStart = {
  ref: { batchId: '21-1', stepId: 'implement', attempt: 1 },
  limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
};

describe('the runner for any agent', () => {
  it('fails the attempt on a kill the stream process names and the runner does not know', async () => {
    const deps = realRunnerDeps(
      { agent: claudeAgent, program: '/opt/claude/bin/claude', plan: async () => agentPlan() },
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

describe('headlessRunner with a runner for the checks', () => {
  it('ends at a setup that does not pass, with no check run', async () => {
    const dir = makeTempDir('headless-checks');
    try {
      const ran: string[] = [];
      const answering =
        (exitCode: number): ExecProcess =>
        async (command) => {
          ran.push(command);
          return { exitCode, stdout: '', stderr: '', output: '' };
        };
      const planned = agentPlan({
        settingsFile: join(dir.path, 'settings.json'),
        setup: {
          run: { command: 'npm ci', timeoutMs: 600_000, unsandboxed: false },
          deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
          env: { PATH: '/usr/bin' },
        },
      });
      const runner = headlessRunner('/opt/claude/bin/claude', answering(1), answering(0));
      const { ending } = await runner(async () => planned).start(attempt).ended;
      assert.deepEqual(ran, ['npm ci']);
      assert.equal(ending.kind, 'blocked');
    } finally {
      dir.remove();
    }
  });
});
