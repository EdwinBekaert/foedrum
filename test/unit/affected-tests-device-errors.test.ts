// The real character-device check lets an error other than a missing file through, so an
// unreadable path is never taken for a path that is not a placeholder.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { inCheckout } from '../../scripts/affected-tests.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('inCheckout isCharacterDevice errors', () => {
  let dir: TempDir;
  before(() => {
    dir = makeTempDir('device-errors');
    writeFileSync(join(dir.path, 'there.json'), '{}\n');
  });
  after(() => dir.remove());

  it('rejects, not with ENOENT, for a path below a file', async () => {
    const { isCharacterDevice } = await inCheckout(dir.path);
    await assert.rejects(
      isCharacterDevice?.(join(dir.path, 'there.json', 'below')) ?? Promise.resolve(),
      (error: NodeJS.ErrnoException) => error.code === 'ENOTDIR',
    );
  });
});
