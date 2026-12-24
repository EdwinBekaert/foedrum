// The Lab tech's folder in its worktree is cleared whatever way the attempt ends, so that
// worktree cleanup finds nothing untracked to keep. Played on a fake runner, a fake git and folders
// in the checkout: no git starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { proofWiring } from '../../src/cli/proof-wiring.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  clearLabFolder,
  LAB_BASE,
  LAB_FOLDER,
  withLabFolderCleared,
} from '../../src/engine/proof.ts';
import { LabTechOutDoc } from '../../src/schemas/out-doc.ts';
import { failed, fakeGit, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { type Behaviour, behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';

const folderOf = suiteFolders('proof-lab-folder');

const seen = behave.succeedWith({
  mode: 'text',
  claims: [{ claim: 'It prints json', verdict: 'seen', after: 'a.txt' }],
});

const limits = { ...defaultLimits, outDoc: { file: 'lab-tech.md', schema: LabTechOutDoc } };
const attemptOf = (stepId: string) => ({
  ref: { batchId: '12-1', stepId, attempt: 1 },
  limits,
});

describe('a Lab tech’s folder is cleared when its attempt ends (ADR 1879)', () => {
  const endings: [string, Behaviour, string][] = [
    ['succeeded', seen, 'succeeded'],
    ['blocked', behave.blocked('environment'), 'blocked'],
    ['failed', behave.fail(true), 'failed'],
    ['needing an answer', behave.needInput(), 'needs_input'],
    ['without an out doc', behave.missingOutDoc(), 'failed'],
  ];

  for (const [name, behaviour, kind] of endings) {
    it(`clears the folder once an attempt ${name} has ended, and ends as it did`, async () => {
      const cleared: string[] = [];
      const runner = withLabFolderCleared(fakeBrewerRunner({ verify: [behaviour] }), {
        needs: () => true,
        clear: async (ref) => {
          cleared.push(`${ref.stepId}#${ref.attempt}`);
        },
      });
      const { ending } = await runner.start(attemptOf('verify')).ended;
      assert.equal(ending.kind, kind);
      assert.deepEqual(cleared, ['verify#1']);
    });
  }

  it('clears nothing for an attempt that is no Lab tech’s', async () => {
    const cleared: string[] = [];
    const runner = withLabFolderCleared(
      fakeBrewerRunner({ brew: [behave.blocked('environment')], verify: [seen] }),
      {
        needs: ({ ref }) => ref.stepId === 'verify',
        clear: async (ref) => {
          cleared.push(ref.stepId);
        },
      },
    );
    assert.equal((await runner.start(attemptOf('brew')).ended).ending.kind, 'blocked');
    assert.deepEqual(cleared, []);
    assert.equal((await runner.start(attemptOf('verify')).ended).ending.kind, 'succeeded');
    assert.deepEqual(cleared, ['verify']);
  });

  it('leaves the ending as it was when the folder cannot be cleared', async () => {
    const runner = withLabFolderCleared(
      fakeBrewerRunner({ verify: [behave.blocked('environment', 'No browser')] }),
      {
        needs: () => true,
        clear: async () => {
          throw new Error('the folder is held open');
        },
      },
    );
    const { ending } = await runner.start(attemptOf('verify')).ended;
    assert.ok(ending.kind === 'blocked' && ending.summary === 'No browser', JSON.stringify(ending));
  });

  it('reports the progress of the attempt and stops it as the runner under it does', async () => {
    const progress = { lastProgressAt: new Date(0), turnsWithoutProgress: 0 };
    const inner = fakeBrewerRunner({ verify: [behave.hang(progress)] });
    const runner = withLabFolderCleared(inner, { needs: () => true, clear: async () => {} });
    const attempt = attemptOf('verify');
    const running = runner.start(attempt);
    assert.deepEqual(runner.progress(attempt.ref), progress);
    running.stop();
    await running.ended;
    assert.equal(inner.stopped.length, 1);
  });
});

describe('the driver’s proof wiring clears a Lab tech’s folder on every ending (ADR 1879)', () => {
  const ref = { batchId: '12-1', stepId: 'verify', attempt: 1 };
  const eventsOf = (path: string) => [
    eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: '2026-10-17T13:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'probe', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-10-17T14:00:00.000Z' }),
    eventBuilders['step.started']({
      ...ref,
      worktree: {
        repo: 'acme/web',
        path,
        branch: 'foedrum/12-1/verify/1',
        commit: 'c'.repeat(40),
      },
    }),
  ];

  const labFolderIn = (path: string): string => {
    const base = join(path, LAB_FOLDER, LAB_BASE);
    mkdirSync(join(base, 'node_modules'), { recursive: true });
    writeFileSync(join(path, LAB_FOLDER, 'walkthrough.webm'), 'video');
    writeFileSync(join(path, 'lab-tech.md'), 'the out doc');
    return base;
  };

  /** The clone the attempt's worktree was added to, another than the Brewery's. */
  const CLONE = '/work/acme.web';

  const ended = async (behaviour: Behaviour, path: string, started = true) => {
    const state = fold(started ? eventsOf(path) : []);
    const fake = fakeGit();
    const wiring = proofWiring({
      workRoot: folderOf(),
      clone: folderOf(),
      cloneOf: ({ batchId }) => (batchId === ref.batchId ? CLONE : assert.fail(batchId)),
      stateWorktree: folderOf(),
      git: fake.git,
      state: () => state,
      labTech: () => true,
      resolve: () => '/bin/agent-browser',
    });
    const { ending } = await wiring.runner(fakeBrewerRunner({ verify: [behaviour] })).start({
      ref,
      limits,
    }).ended;
    const removed = fake.calls
      .filter(([, name, sub]) => name === 'worktree' && sub === 'remove')
      .map(([cwd, ...args]) => `${args.join(' ')} in ${cwd}`);
    return { ending, removed };
  };

  it('removes the folder and the base worktree after a step that ends blocked', async () => {
    const path = folderOf();
    const base = labFolderIn(path);
    const { ending, removed } = await ended(behave.blocked('environment'), path);
    assert.equal(ending.kind, 'blocked');
    assert.deepEqual(removed, [`worktree remove --force ${base} in ${CLONE}`]);
    assert.equal(existsSync(join(path, LAB_FOLDER)), false);
    assert.equal(existsSync(join(path, 'lab-tech.md')), true);
  });

  it('removes the base worktree from the clone, where git holds its record, with no hook or fsmonitor', async () => {
    const path = folderOf();
    labFolderIn(path);
    const fake = fakeGit();
    await clearLabFolder(fake.git, CLONE, path);
    const removes = fake.calls.filter(([, name, sub]) => name === 'worktree' && sub === 'remove');
    assert.deepEqual(
      removes.map(([cwd]) => cwd),
      [CLONE],
    );
    assert.equal(fake.options[0]?.config?.['core.fsmonitor'], 'false');
  });

  it('keeps the folder and reports it when git cannot remove the base worktree', async () => {
    const path = folderOf();
    labFolderIn(path);
    await assert.rejects(
      clearLabFolder(fakeGit(() => failed('fatal: is not a working tree\n')).git, CLONE, path),
      /is not a working tree/,
    );
    assert.equal(existsSync(join(path, LAB_FOLDER)), true);
  });

  it('asks git nothing when the walk-through added no base worktree', async () => {
    const path = folderOf();
    mkdirSync(join(path, LAB_FOLDER), { recursive: true });
    writeFileSync(join(path, LAB_FOLDER, 'walkthrough.webm'), 'video');
    const fake = fakeGit();
    await clearLabFolder(fake.git, CLONE, path);
    assert.deepEqual(fake.calls, []);
    assert.equal(existsSync(join(path, LAB_FOLDER)), false);
  });

  it('removes the folder after a step that fails', async () => {
    const path = folderOf();
    labFolderIn(path);
    const { ending } = await ended(behave.fail(true), path);
    assert.equal(ending.kind, 'failed');
    assert.equal(existsSync(join(path, LAB_FOLDER)), false);
  });

  it('ends as it did, with nothing removed, when the attempt has no worktree in the state', async () => {
    const path = folderOf();
    labFolderIn(path);
    const { ending, removed } = await ended(behave.blocked('environment'), path, false);
    assert.equal(ending.kind, 'blocked');
    assert.deepEqual(removed, []);
    assert.equal(existsSync(join(path, LAB_FOLDER)), true);
  });
});
