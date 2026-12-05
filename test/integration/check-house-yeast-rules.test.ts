// node scripts/check-house-yeast-rules.ts as a real process, run in a folder of the test's own: the
// script reads the rules of the checkout it is in, not of its working folder (#1380, ADR 1380).
// The decisions are unit tests in test/unit/house-yeast-session-rules-check.test.ts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { streamProcess } from '../../src/platform/processes.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const script = join(import.meta.dirname, '..', '..', 'scripts', 'check-house-yeast-rules.ts');

describe('node scripts/check-house-yeast-rules.ts in a process', () => {
  let elsewhere: TempDir | undefined;
  afterEach(() => elsewhere?.remove());

  it('exits 0 and prints nothing while the checkout holds the files the generator writes, from any working folder', async () => {
    elsewhere = makeTempDir('house-yeast-rules');
    const lines: string[] = [];
    const result = await streamProcess(process.execPath, [script], {
      cwd: elsewhere.path,
      env: process.env,
      timeoutMs: 60_000,
      jobObject: true,
      maxLineBytes: 1024 * 1024,
      onLine: (line) => lines.push(line),
    });
    assert.deepEqual({ code: result.exitCode, out: lines.join('\n') }, { code: 0, out: '' });
  });
});
