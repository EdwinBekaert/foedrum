// How a session stopped while open ends: a hung-up claude's exit code varies, so what it left
// decides. A fake foreground claude and fake files; no process starts.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { interactiveBrewerRunnerWith } from '../../src/brewers/interactive-runner.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';

const assembled = assembleBrewerPrompt('Brew the order.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');
const { prompt } = assembled;

describe('interactiveBrewerRunnerWith, stopped under an open session', () => {
  it("keeps claude's exit code as the reason when the out doc is invalid", async () => {
    let close: (code: number) => void = () => {};
    const runner = interactiveBrewerRunnerWith({
      claude: '/bin/claude',
      agent: claudeAgent,
      plan: async () => ({
        cwd: resolve('work', 'tree'),
        env: {},
        prompt,
        call: {
          model: 'claude-haiku-5-5',
          effort: 'low',
          tools: ['Read'],
          session: { kind: 'resume', id: '0f8fad5b-d9cb-469f-a165-70867728950e' },
        },
        permissions: { allow: ['Read'], deny: [], sandbox: false },
        settingsFile: resolve('work', 'settings.json'),
      }),
      headless: () => assert.fail('a resumed session runs in the foreground'),
      foreground: () =>
        new Promise((settle) => {
          close = settle;
        }),
      terminalEnv: {},
      platform: 'linux',
      files: {
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        writePrompt: () => {},
        readOutDoc: () => ({ kind: 'text', text: 'no frontmatter' }),
        clearOutDoc: () => {},
        restoreOutDoc: () => {},
      },
      commits: async () => ({ kind: 'counted', count: 1 }),
      scan: async () => ({ kind: 'scanned', findings: [] }),
      touches: async () => ({ kind: 'read', present: new Set() }),
      now: () => new Date('2026-10-23T12:00:00.000Z'),
      say: () => {},
    });
    const run = runner.start({
      ref: { batchId: '12-1', stepId: 'brew', attempt: 1 },
      limits: {
        outDoc: { file: 'brew.md', schema: OutDocFrontmatter },
        commitsSince: 'a'.repeat(40),
      },
    });
    await new Promise((settle) => setImmediate(settle));
    run.stop();
    close(129);
    assert.deepStrictEqual((await run.ended).ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the brewer process exited with code 129',
    });
  });
});
