// Which clone wireDriver gives the Lab tech's cleanup: the target repository's, where git holds the
// record of the base's worktree, never the Brewery's checkout. The brewer, git and the worktrees are
// fakes, and the agent-browser on PATH is an empty file that nothing starts: no process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { LAB_BASE, LAB_FOLDER } from '../../src/engine/proof.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import type { Git } from '../../src/workspace/git.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { waitUntil } from '../helpers/load.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('wireDriver: the cleanup of a Lab tech’s folder', () => {
  const f = serveFixture();
  const { PATH } = process.env;

  beforeEach(() => {
    const bin = join(f.dir.path, 'bin');
    mkdirSync(bin);
    // The name each platform's lookup finds.
    for (const name of ['agent-browser', 'agent-browser.cmd']) {
      writeFileSync(join(bin, name), '', { mode: 0o755 });
    }
    process.env.PATH = bin;
  });
  afterEach(() => {
    process.env.PATH = PATH;
  });

  it('removes the base’s worktree in the clone of the batch’s repository', async () => {
    const root = f.dir.path;
    const clone = join(root, 'clone-of-web');
    const inputs = serveInputs();
    const result = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        local: local({ workRoot: root, clones: { 'acme/web': clone } }),
        brewery: {
          recipes: [
            {
              path: 'recipes/stout.jsonc',
              text: recipeText('stout', [
                // The id of the step the fixture's batch has scheduled.
                brewerStep('brew', 'lab-tech', { model: 'light', effort: 'small' }),
              ]),
            },
          ],
          brewers: [
            {
              path: 'brewers/lab-tech.md',
              text: brewerText('lab-tech', { output: { doc: 'lab-tech.md', schema: 'labTech' } }),
            },
          ],
        },
      },
    });
    assert.equal(result.kind, 'ready', JSON.stringify(result));
    if (result.kind !== 'ready') return;
    const setup = { ...result.setup, workRoot: root, stateWorktree: stateWorktreePath(root) };
    assert.notEqual(dirname(dirname(setup.store)), clone);

    const attempts = join(root, 'attempts');
    const base = join(attempts, '12-1', 'brew', '1', LAB_FOLDER, LAB_BASE);
    const removes: { cwd: string; args: readonly string[] }[] = [];
    const git: Git = async (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'remove') removes.push({ cwd, args });
      return { code: 0, stdout: '', stderr: '' };
    };
    const wired = await wireDriver(
      setup,
      f.shell({
        git,
        worktrees: async () => fakeWorktrees({ root: attempts }),
        runner: (_claude, plan) =>
          f.planningRunner(plan, async () => {
            // As the walk-through leaves it: the base's worktree in the Lab tech's folder.
            mkdirSync(base, { recursive: true });
            return {
              ending: { kind: 'blocked', blockerKind: 'environment', summary: 'No browser opens' },
            };
          }),
      }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    try {
      await waitUntil('the Lab tech’s step to end', async () => {
        const step = wired.driver.state().batches.get('12-1')?.steps.get('brew');
        if (step?.attempts.get(1)?.phase === 'finished') return true;
        await wired.driver.drive();
        return false;
      });
    } finally {
      wired.driver.close();
    }
    assert.deepEqual(removes, [{ cwd: clone, args: ['worktree', 'remove', '--force', base] }]);
    assert.equal(existsSync(dirname(base)), false);
  });
});
