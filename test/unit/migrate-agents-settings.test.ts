// The settings fact of migrate-agents and the store it moves aside, where the settings file or the
// store is not as a serve leaves it. A fake git answers ok to every call.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { migrateAgents } from '../../scripts/migrate-agents.ts';
import type { Git } from '../../scripts/worktrees-clean.ts';
import { eventBuilders } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const SESSION = '0f8fad5b-d9cb-469f-a165-709f8fad5b01';
// Built at run time, so that no literal here looks like a key.
const CANARY = ['sk', 'ant', 'canary'].join('-');

const STARTED = `${JSON.stringify({
  id: 1,
  event: eventBuilders['step.started']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: 1,
    at: '2026-12-08T10:00:00.000Z',
    session: { id: SESSION, worktree: '/work/attempts/b1/plan/1' },
  }),
})}\n`;

const git: Git = async () => ({ ok: true, stdout: '', stderr: '' });

describe('migrateAgents on a settings file or store that is not as a serve leaves it', () => {
  let dir: TempDir;
  let root: string;
  let workRoot: string;
  let settingsFile: string;

  const run = (write: boolean) => migrateAgents({ root, workRoot, write, lockWaitMs: 0 }, git);
  const putSettings = (text: string): void => {
    mkdirSync(join(settingsFile, '..'), { recursive: true });
    writeFileSync(settingsFile, text);
  };

  beforeEach(() => {
    dir = makeTempDir('migrate-agents-settings');
    root = join(dir.path, 'brewery');
    workRoot = join(dir.path, 'work');
    settingsFile = join(workRoot, 'attempt-settings', 'b1', 'plan', '1.json');
    const log = join(workRoot, 'state', 'batches', 'b1', 'events.jsonl');
    mkdirSync(join(log, '..'), { recursive: true });
    writeFileSync(log, STARTED);
  });
  afterEach(() => dir.remove());

  it('refuses a settings file that is not JSON, without printing its text', async () => {
    putSettings(`{ "apiKeyHelper": "${CANARY}"`);

    const result = await run(false);

    assert.equal(result.ok, false);
    assert.match(result.lines.join('\n'), /^failed: .*settings file is not JSON/m);
    assert.ok(!result.lines.join('\n').includes(CANARY));
  });

  it('takes a settings file that is JSON null as one that sets no apiKeyHelper', async () => {
    putSettings('null');

    const result = await run(false);

    assert.deepEqual(result.lines.slice(0, 1), [
      'id 1: claude_sub (settings apiKeyHelper not set)',
    ]);
  });

  it('refuses a settings file that cannot be read, as it is not a missing one', async () => {
    mkdirSync(settingsFile, { recursive: true });

    const result = await run(false);

    assert.equal(result.ok, false);
    assert.match(result.lines.join('\n'), /^failed: /m);
  });

  it('writes when the Brewery has no store to move aside', async () => {
    putSettings(JSON.stringify({ apiKeyHelper: 'print-key' }));
    const indexPath = join(root, '.foedrum', 'index.db');

    const result = await run(true);

    assert.equal(result.ok, true, result.lines.join('\n'));
    assert.ok(result.lines.includes('id 1: claude_api (settings apiKeyHelper set)'));
    assert.ok(!existsSync(`${indexPath}.before-migrate-agents`));
  });
});
