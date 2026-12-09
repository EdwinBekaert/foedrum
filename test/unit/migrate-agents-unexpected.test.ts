// What migrate-agents --write prints for a failure that carries no error code: that it was unexpected,
// never the error's message, which may hold a path.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { migrateAgents } from '../../scripts/migrate-agents.ts';
import type { Git } from '../../scripts/worktrees-clean.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('migrateAgents --write on an error without a code', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('migrate-agents-unexpected');
  });
  afterEach(() => dir.remove());

  it('prints that it was unexpected, not the error’s message or the path in it', async () => {
    const workRoot = join(dir.path, 'work');
    mkdirSync(join(workRoot, 'state'), { recursive: true });
    const git: Git = async () => {
      throw new Error(`cannot start in ${workRoot}`);
    };

    const result = await migrateAgents(
      { root: join(dir.path, 'brewery'), workRoot, write: true, lockWaitMs: 0 },
      git,
    );

    const printed = result.lines.join('\n');
    assert.equal(result.ok, false);
    assert.match(printed, /^failed: an unexpected error/m);
    assert.ok(!printed.includes(workRoot), printed);
  });
});
