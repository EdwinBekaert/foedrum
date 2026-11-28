// The work root and the state branch's worktree, found from the text of foedrum.jsonc and
// .foedrum/local.jsonc, which `foedrum recipe`, `retry`, `skip` and `answer` read to find the
// drivers' locks (#1174, ADR 0429).

import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { stateWorktreeOf, workRootOfFiles } from '../../src/cli/serve-config.ts';
import { config } from '../helpers/serve-brewery.ts';

// Absolute, as local.jsonc's workRoot must be.
const home = resolve('somewhere', 'home');
const workRoot = resolve('somewhere', 'work');
const local = JSON.stringify({ workRoot });

describe('workRootOfFiles and stateWorktreeOf', () => {
  it("find the work root local.jsonc names, and the state branch's worktree under it", () => {
    const files = { config: config(), local };
    assert.equal(workRootOfFiles(files, home), workRoot);
    assert.equal(stateWorktreeOf(files, home), join(workRoot, 'state'));
  });

  it('find none when foedrum.jsonc is missing or does not read', () => {
    for (const text of [undefined, '{']) {
      const files = { config: text, local };
      assert.equal(workRootOfFiles(files, home), undefined);
      assert.equal(stateWorktreeOf(files, home), undefined);
    }
  });

  it('find none when local.jsonc does not read', () => {
    const files = { config: config(), local: '{' };
    assert.equal(workRootOfFiles(files, home), undefined);
    assert.equal(stateWorktreeOf(files, home), undefined);
  });
});
