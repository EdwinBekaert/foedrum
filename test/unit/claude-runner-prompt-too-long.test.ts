// The runner's end for a prompt the API refused as too long, from a plan that knows the size of no
// input: the summary still names the step and the whole prompt's size, and claude starts once.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { brewerRunnerWith, type RunnerDeps } from '../../src/brewers/runner.ts';
import type { AttemptStart } from '../../src/engine/brewer-runner.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { assistantLine, initLine, resultLine } from '../helpers/claude-stream-lines.ts';

const assembled = assembleBrewerPrompt('Propose what the Brewery keeps.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');
const { prompt } = assembled;

const attempt: AttemptStart = {
  ref: { batchId: '380-1', stepId: 'crop', attempt: 1 },
  limits: { outDoc: { file: 'crop.md', schema: OutDocFrontmatter } },
};

const plan: AttemptPlan = {
  cwd: '/work/tree',
  env: { PATH: '/usr/bin' },
  prompt,
  call: {
    model: 'claude-haiku-5-5',
    effort: 'low',
    tools: ['Read'],
    session: { kind: 'new', id: '00000000-0000-4000-8000-000000000001' },
  },
  permissions: { allow: ['Read'], deny: [], sandbox: false },
  settingsFile: '/work/attempt/settings.json',
};

describe('claudeBrewerRunner: a prompt the API refused as too long, with no input sizes', () => {
  it('blocks, naming the step and the size of the whole prompt, and starts claude once', async () => {
    const text = 'Prompt is too long';
    const lines = [
      initLine(['Read']),
      assistantLine('msg_1', [{ type: 'text', text }], { error: 'invalid_request' }),
      resultLine({ is_error: true, terminal_reason: 'api_error', result: text }),
    ];
    let starts = 0;
    const deps: RunnerDeps = {
      agent: claudeAgent,
      program: '/opt/claude/bin/claude',
      plan: async () => plan,
      stream: async (_file, _args, options) => {
        starts += 1;
        for (const line of lines) options.onLine(line);
        return { exitCode: 1, stderr: '' };
      },
      files: {
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        readOutDoc: () => ({ kind: 'missing' }),
        clearOutDoc: () => {},
        restoreOutDoc: () => {},
        copyOutDoc: () => {},
      },
      now: () => new Date('2026-12-17T12:00:00.000Z'),
      wait: async () => {},
      commits: async () => ({ kind: 'counted', count: 0 }),
      scan: async () => ({ kind: 'scanned', findings: [] }),
      touches: async (_clone, _commit, paths) => ({ kind: 'read', present: new Set(paths) }),
    };
    const end = await brewerRunnerWith(deps).start(attempt).ended;
    assert.equal(end.ending.kind, 'blocked');
    const summary = end.ending.kind === 'blocked' ? end.ending.summary : '';
    assert.match(summary, /too long/);
    assert.ok(summary.includes('crop'), summary);
    assert.ok(summary.includes(String(prompt.length)), summary);
    assert.doesNotMatch(summary, /did not set up the session/);
    assert.equal(starts, 1);
  });
});
