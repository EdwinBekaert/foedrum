// What claude's object refuses when a session opens that no runner asks it for. No process starts.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';

describe("claude's session with the engineer", () => {
  it('opens no new session without its first message', () => {
    assert.throws(
      () =>
        claudeAgent.openSession({
          cwd: resolve('work', 'tree'),
          model: 'claude-haiku-5-5',
          effort: 'low',
          rights: { allow: ['read'], deny: [], sandbox: false },
          session: { kind: 'new', id: '0f8fad5b-d9cb-469f-a165-70867728950e' },
          settingsFile: resolve('work', 'settings.json'),
          env: {},
        }),
      { message: 'claude first message is not valid: ""' },
    );
  });
});
