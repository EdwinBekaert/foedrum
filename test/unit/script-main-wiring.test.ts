// The last lines of the scripts that #1530 moved into functions a test calls: a script runs its
// command only when it is the file run, and the real git and file reads reach the functions that take
// them.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { checkTestsIn } from '../../scripts/check.ts';
import { exitCodeWhenMain as layerGuardWhenMain } from '../../scripts/check-test-layers.ts';
import { exitCodeWhenMain as sizesWhenMain } from '../../scripts/instruction-sizes.ts';
import { changedTestsIn } from '../../scripts/test-changed.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

// Built here, so that this file does not import the module it plants in a probe.
const CHILD_PROCESS = ['node', 'child_process'].join(':');

describe('the script main wiring', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('script-main-wiring');
  });
  afterEach(() => dir.remove());

  describe('check-test-layers', () => {
    const plantProbe = () => {
      mkdirSync(join(dir.path, 'unit'));
      writeFileSync(
        join(dir.path, 'unit', 'probe.ts'),
        `export { spawn } from '${CHILD_PROCESS}';\n`,
      );
    };
    const none = { layers: new Map<string, string>(), realGh: new Map<string, string>() };

    it('runs the guard when the file is the script run', () => {
      plantProbe();
      const written: string[] = [];
      assert.equal(
        layerGuardWhenMain(true, dir.path, none, (text) => written.push(text)),
        1,
      );
      assert.equal(written.length, 1);
    });

    it('does nothing when the file is imported', () => {
      plantProbe();
      const written: string[] = [];
      assert.equal(
        layerGuardWhenMain(false, dir.path, none, (text) => written.push(text)),
        undefined,
      );
      assert.deepEqual(written, []);
    });
  });

  describe('instruction-sizes', () => {
    const wiring = () => {
      const err: string[] = [];
      const deps = {
        git: async () => {
          throw new Error('git must not run');
        },
        cwd: dir.path,
        readFile: () => undefined,
        out: () => undefined,
        err: (text: string) => err.push(text),
      };
      return { err, deps };
    };

    it('runs the command when the file is the script run', async () => {
      const { err, deps } = wiring();
      assert.equal(await sizesWhenMain(true, ['--unknown'], deps), 2);
      assert.equal(err.length, 1);
    });

    it('does nothing when the file is imported', async () => {
      const { err, deps } = wiring();
      assert.equal(await sizesWhenMain(false, ['--unknown'], deps), undefined);
      assert.deepEqual(err, []);
    });
  });

  // A folder that is not there makes the real git fail, and both commands then run every test file.
  describe('the real checkout reads', () => {
    it('npm run check reads the checkout through the real git', async () => {
      const affected = await checkTestsIn(join(dir.path, 'gone'))('a-base');
      assert.equal(affected.kind, 'all');
    });

    it('test-changed reads the checkout through the real git', async () => {
      const affected = await changedTestsIn(join(dir.path, 'gone'))('a-base', 'direct');
      assert.equal(affected.kind, 'all');
    });
  });
});
