import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import type { ResumeSetup, ResumeShell } from '../../src/cli/resume.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { t0 } from './serve-fixture.ts';
import { claudeOnDisk } from './session-agent.ts';

/**
 * A `foedrum resume` of the Brewery in `/brewery` that opens no process: `written` collects the
 * settings files it would write.
 */
export const fakeResumeShell = (
  store: EventStore,
  setup: ResumeSetup,
  recreate: Awaited<ReturnType<ResumeShell['worktrees']>>['recreate'],
) => {
  const written: { apiKeyHelper?: string }[] = [];
  const shell: ResumeShell = {
    cwd: join(sep, 'brewery'),
    running: () => assert.fail('no running batch is taken over'),
    openStore: () => ({ ...store, close: () => {} }),
    setup: async () => ({ kind: 'ready', setup }),
    worktrees: async () => ({
      recreate,
      checkout: () => assert.fail('no Brewery order is resumed here'),
    }),
    ...claudeOnDisk,
    writeSettings: (_file, settings) => {
      written.push(settings as { apiKeyHelper?: string });
    },
    writeSystemPrompt: () => {},
    terminal: { tty: true },
    env: {},
    platform: 'linux',
    claude: async () => 0,
    now: () => t0,
    heartbeat: () => () => {},
    say: () => {},
    pid: 4242,
  };
  return { shell, written };
};
