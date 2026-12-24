// `foedrum notify --test` through the wiring main.ts runs (cliFromCheckout): an example message
// through this machine's notify command, over a fake runner; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import type { ExecOptions, ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { noDenylist } from '../helpers/canned-gh.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('foedrum notify --test (#1062)', () => {
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('cli-notify');
    writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
    mkdirSync(join(brewery.path, '.foedrum'));
  });
  afterEach(() => removeTree(brewery.path));

  /** Runs the command in a Brewery whose local.jsonc holds `machine`; the runner ends with `exitCode`. */
  const notifyTest = async (machine: Record<string, unknown>, exitCode = 0) => {
    writeFileSync(join(brewery.path, '.foedrum', 'local.jsonc'), JSON.stringify(machine));
    const runs: { file: string; args: readonly string[]; options: ExecOptions }[] = [];
    const exec: ExecProcess = async (file, args, options) => {
      runs.push({ file, args, options });
      return { exitCode, stdout: '', stderr: '', output: '' };
    };
    const result = await cliFromCheckout(['notify', '--test'], brewery.path, {
      exec,
      resolve: (name) => `/made-up/bin/${name}`,
      denylist: noDenylist,
    });
    return { result, runs };
  };

  it('sends an example through the command, on its standard input', async () => {
    const { result, runs } = await notifyTest({ notify: 'send-it --topic ann' });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(runs.length, 1);
    const [{ file, args, options } = assert.fail('the command did not run')] = runs;
    assert.equal(file, 'send-it --topic ann');
    assert.deepStrictEqual(args, []);
    assert.equal(options.shell, true);
    assert.match(options.stdin ?? '', /\S#[1-9][0-9]* waits for you: \S/);
    assert.match(options.stdin ?? '', /https:\/\/\S/);
    const { timeoutMs = Number.POSITIVE_INFINITY } = options;
    assert.ok(timeoutMs > 0 && timeoutMs <= 60_000, `timeoutMs ${timeoutMs}`);
  });

  it('exits 1 and says so when the command fails', async () => {
    const { result, runs } = await notifyTest({ notify: 'send-it' }, 2);
    assert.equal(runs.length, 1);
    assert.equal(result.exitCode, 1, result.stdout);
    assert.match(result.stderr, /notify/i);
  });

  it('exits 1, naming local.jsonc, and runs nothing without the setting', async () => {
    const { result, runs } = await notifyTest({});
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /notify/);
    assert.match(result.stderr, /local\.jsonc/);
    assert.deepStrictEqual(runs, []);
  });
});
