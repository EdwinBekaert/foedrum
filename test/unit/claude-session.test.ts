// What a session with the engineer refuses and leaves out: a new claude session with no first
// message, and a variable of the plan's environment that has no value. No process starts.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { interactiveBrewerRunnerWith } from '../../src/brewers/interactive-runner.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';

const id = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('a session with the engineer', () => {
  it('opens no new claude session without its first message', () => {
    assert.throws(
      () =>
        claudeAgent.openSession({
          cwd: resolve('work', 'tree'),
          model: 'claude-haiku-5-5',
          effort: 'low',
          rights: { allow: ['read'], deny: [], sandbox: false },
          session: { kind: 'new', id },
          settingsFile: resolve('work', 'settings.json'),
          env: {},
        }),
      { message: 'claude first message is not valid: ""' },
    );
  });

  it("leaves a variable of the plan's environment that has no value out of the session's", async () => {
    const assembled = assembleBrewerPrompt('Brew the order.', []);
    assert.ok(assembled.kind === 'assembled');
    const environments: object[] = [];
    const runner = interactiveBrewerRunnerWith({
      claude: '/bin/claude',
      agent: claudeAgent,
      plan: async () => ({
        cwd: resolve('work', 'tree'),
        env: { PATH: '/usr/bin', LEFT_OUT: undefined },
        prompt: assembled.prompt,
        call: {
          model: 'claude-haiku-5-5',
          effort: 'low',
          tools: ['Read'],
          session: { kind: 'resume', id },
        },
        permissions: { allow: ['read'], deny: [], sandbox: false },
        settingsFile: resolve('work', 'settings.json'),
      }),
      headless: () => assert.fail('a resumed session runs in the foreground'),
      foreground: async (_program, _args, _cwd, env) => {
        environments.push(env);
        return 0;
      },
      terminalEnv: { TERM: 'xterm' },
      platform: 'linux',
      files: {
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        writePrompt: () => {},
        readOutDoc: () => ({ kind: 'missing' }),
        clearOutDoc: () => {},
        restoreOutDoc: () => {},
      },
      commits: async () => assert.fail('no commit is counted'),
      scan: async () => assert.fail('nothing is scanned'),
      touches: async () => assert.fail('no plan path is read'),
      now: () => new Date('2026-10-23T12:00:00.000Z'),
      say: () => {},
    });
    await runner.start({
      ref: { batchId: '12-1', stepId: 'brew', attempt: 1 },
      limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
    }).ended;
    assert.deepStrictEqual(environments, [{ PATH: '/usr/bin', TERM: 'xterm' }]);
  });
});
