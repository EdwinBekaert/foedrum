// The main of node scripts/migrate-agents.ts: what it reads from the Brewery's files, what it passes
// to the migration and which exit code it gives. A fake migration answers; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  type CliDeps,
  exitCodeWhenMain,
  type MigrateOptions,
} from '../../scripts/migrate-agents.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('node scripts/migrate-agents.ts, its main', () => {
  let dir: TempDir;
  let workRoot: string;
  let calls: MigrateOptions[];
  let out: string[];
  let err: string[];
  let answer: { ok: boolean; lines: string[] };

  const run = (isMain: boolean, argv: string[]) => {
    const deps: CliDeps = {
      root: dir.path,
      home: join(dir.path, 'home'),
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      migrate: async (options) => {
        calls.push(options);
        return answer;
      },
    };
    return exitCodeWhenMain(isMain, argv, deps);
  };

  beforeEach(() => {
    dir = makeTempDir('migrate-agents-main');
    workRoot = join(dir.path, 'work');
    mkdirSync(join(dir.path, '.foedrum'), { recursive: true });
    writeFileSync(join(dir.path, 'foedrum.jsonc'), config());
    writeFileSync(join(dir.path, '.foedrum', 'local.jsonc'), JSON.stringify({ workRoot }));
    calls = [];
    out = [];
    err = [];
    answer = { ok: true, lines: ['id 1: claude_sub (apiKeySource none)'] };
  });
  afterEach(() => dir.remove());

  it('does nothing when the script is only imported', async () => {
    assert.equal(await run(false, ['--write']), undefined);

    assert.deepEqual({ calls, out, err }, { calls: [], out: [], err: [] });
  });

  it('runs a dry run in the work root local.jsonc names, and prints what the migration says', async () => {
    assert.equal(await run(true, []), 0);

    assert.deepEqual(calls, [{ root: dir.path, workRoot, write: false }]);
    assert.deepEqual(out, ['migrate-agents: id 1: claude_sub (apiKeySource none)']);
    assert.deepEqual(err, []);
  });

  it('writes with --write', async () => {
    await run(true, ['--write']);

    assert.deepEqual(
      calls.map(({ write }) => write),
      [true],
    );
  });

  it('finds the work root under home when there is no local.jsonc', async () => {
    mkdirSync(join(dir.path, 'nolocal'), { recursive: true });
    writeFileSync(join(dir.path, 'nolocal', 'foedrum.jsonc'), config());
    const deps: CliDeps = {
      root: join(dir.path, 'nolocal'),
      home: join(dir.path, 'home'),
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      migrate: async (options) => {
        calls.push(options);
        return answer;
      },
    };

    assert.equal(await exitCodeWhenMain(true, [], deps), 0);

    assert.ok(calls[0]?.workRoot.startsWith(join(dir.path, 'home')), JSON.stringify(calls));
  });

  it('exits 1 when the migration refuses, after printing why', async () => {
    answer = { ok: false, lines: ['refused: a driver holds its lock'] };

    assert.equal(await run(true, ['--write']), 1);

    assert.deepEqual(out, ['migrate-agents: refused: a driver holds its lock']);
  });

  it('exits 2 on an option it does not know, with the usage, and migrates nothing', async () => {
    assert.equal(await run(true, ['--force']), 2);

    assert.equal(calls.length, 0);
    assert.match(
      err.join('\n'),
      /unknown option "--force"[\s\S]*usage: node scripts\/migrate-agents\.ts/,
    );
  });

  it('exits 2 when the Brewery files name no work root', async () => {
    writeFileSync(join(dir.path, 'foedrum.jsonc'), '{');

    assert.equal(await run(true, []), 2);

    assert.equal(calls.length, 0);
    assert.match(err.join('\n'), /name no work root/);
  });
});
