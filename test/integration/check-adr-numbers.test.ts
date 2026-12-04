// node scripts/check-adr-numbers.ts as a real process: the script and its core module are copied
// beside a docs/adr/ folder of the test's own, since the script reads the folder next to itself.
// The decisions are unit tests in test/unit/check-adr-numbers.test.ts.

import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { streamProcess } from '../../src/platform/processes.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const root = join(import.meta.dirname, '..', '..');

describe('node scripts/check-adr-numbers.ts in a process', () => {
  let project: TempDir | undefined;
  afterEach(() => project?.remove());

  const runIn = async (records: string[]) => {
    project = makeTempDir('adr-numbers');
    mkdirSync(join(project.path, 'scripts', 'adr-index'), { recursive: true });
    mkdirSync(join(project.path, 'docs', 'adr'), { recursive: true });
    cpSync(
      join(root, 'scripts', 'check-adr-numbers.ts'),
      join(project.path, 'scripts', 'check-adr-numbers.ts'),
    );
    cpSync(
      join(root, 'scripts', 'adr-index', 'core.ts'),
      join(project.path, 'scripts', 'adr-index', 'core.ts'),
    );
    for (const name of records) writeFileSync(join(project.path, 'docs', 'adr', name), '');
    const lines: string[] = [];
    const result = await streamProcess(
      process.execPath,
      [join(project.path, 'scripts', 'check-adr-numbers.ts')],
      {
        cwd: project.path,
        env: process.env,
        timeoutMs: 60_000,
        jobObject: true,
        maxLineBytes: 1024 * 1024,
        onLine: (line) => lines.push(line),
      },
    );
    return { code: result.exitCode, out: lines.join('\n') };
  };

  it('exits 1 naming both files of two records with one number', async () => {
    assert.deepEqual(await runIn(['0541-first.md', '0541-second.md']), {
      code: 1,
      out: 'docs/adr/0541-first.md and 0541-second.md: two records numbered 0541',
    });
  });

  it('exits 0 and prints nothing for two records whose numbers are one apart', async () => {
    assert.deepEqual(await runIn(['0541-first.md', '0542-second.md']), { code: 0, out: '' });
  });
});
