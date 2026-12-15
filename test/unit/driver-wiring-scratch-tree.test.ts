// The scratch tree maker wireDriver makes once from the shell's `commitTree` and gives to the red
// proof, Brett's mutant runs and the survivor claims; a shell without one wires them all without
// it. The driver is made through the factory; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('wireDriver: the scratch tree maker', () => {
  const f = serveFixture();
  const wire = (overrides: Parameters<typeof f.shell>[0]) =>
    wireDriver(
      f.setup,
      f.shell(overrides),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );

  it('wires a driver from a shell that makes scratch trees, asking for none until a mutant runs', async () => {
    const asked: string[] = [];
    const commitTree: CommitTree = async (_commit, use) => use('scratch');
    const { driver } = await wire({
      commitTree: (repository) => {
        asked.push(repository.repo);
        return commitTree;
      },
    });
    assert.ok(driver !== undefined);
    assert.deepEqual(asked, []);
  });

  it('wires a driver from a shell that makes none', async () => {
    const { driver } = await wire({});
    assert.ok(driver !== undefined);
  });
});
