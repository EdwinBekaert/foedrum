// `takeFileLock` (#1623): a held lock answers `undefined`, a file that is no database throws.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { takeFileLock } from '../../src/platform/file-lock.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

describe('takeFileLock', () => {
  it('answers undefined while another connection holds the lock', () => {
    const dir = makeTempDir('file-lock');
    try {
      const path = join(dir.path, 'x.lock');
      const held = takeFileLock(path, 0);
      assert.ok(held);
      try {
        assert.equal(takeFileLock(path, 0), undefined);
      } finally {
        held.release();
      }
      const again = takeFileLock(path, 0);
      assert.ok(again);
      again.release();
    } finally {
      dir.remove();
    }
  });

  it('throws for a failure that is not a busy lock', () => {
    const dir = makeTempDir('file-lock');
    try {
      const path = join(dir.path, 'x.lock');
      writeFileSync(
        path,
        'this is not a database file, it only has to be long enough to be read'.repeat(8),
      );
      assert.throws(() => takeFileLock(path, 0), /not a database/);
    } finally {
      dir.remove();
    }
  });
});
