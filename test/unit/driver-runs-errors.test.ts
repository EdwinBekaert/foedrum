// What driverRuns does when the work root's drivers folder is not there, or is not a folder (#1174):
// the first says none runs, the second is an error to report, never a driver that is not running.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { driverRuns } from '../../src/engine/driver-lock.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('driverRuns with a drivers folder it cannot list', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('driver-runs-errors');
  });
  afterEach(() => dir.remove());

  it('says none runs in a work root with no drivers folder', () => {
    assert.equal(driverRuns(dir.path), false);
  });

  it('throws what the folder listing threw when drivers is a file, not a folder', () => {
    writeFileSync(join(dir.path, 'drivers'), 'not a folder');
    assert.throws(() => driverRuns(dir.path), { code: 'ENOTDIR' });
  });

  it('says none runs in an empty drivers folder', () => {
    mkdirSync(join(dir.path, 'drivers'));
    assert.equal(driverRuns(dir.path), false);
  });
});
