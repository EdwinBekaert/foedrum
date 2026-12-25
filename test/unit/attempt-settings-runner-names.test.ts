// Every name the runner sets on a brewer, written out: an agent's settings `env` is refused each of
// them, in any case, with one message.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AgentSettings } from '../../src/schemas/attempt-settings.ts';

const base = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'SYSTEMDRIVE',
  'PROGRAMFILES',
  'PROGRAMDATA',
  'HOMEDRIVE',
  'HOMEPATH',
  'USER',
  'LOGNAME',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_GIT_BASH_PATH',
];
const forced = [
  'npm_config_ignore_scripts',
  'DISABLE_AUTOUPDATER',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'GIT_TERMINAL_PROMPT',
  'GIT_CONFIG_COUNT',
  ...Array.from({ length: 10 }, (_, at) => `GIT_CONFIG_KEY_${at}`),
  ...Array.from({ length: 10 }, (_, at) => `GIT_CONFIG_VALUE_${at}`),
];
const testRun = ['FOEDRUM_BREWERY_DIR', 'FOEDRUM_TEST_RUN_OWNER'];

describe('an agent’s env and the names the runner sets on a brewer', () => {
  it('refuses each of them, in any case, at the name', () => {
    for (const name of [...base, ...forced, ...testRun]) {
      for (const spelled of [name.toUpperCase(), name.toLowerCase()]) {
        const result = AgentSettings.safeParse({ env: { [spelled]: 'x' } });
        assert.deepEqual(
          result.error?.issues.map(({ path, message }) => ({ path, message })),
          [{ path: ['env', spelled], message: 'Reserved: the brewer runner sets this variable' }],
          spelled,
        );
      }
    }
  });
});
