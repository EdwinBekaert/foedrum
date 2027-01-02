// What the loader says of one batch whose repository's files it reads at the commit the batch
// records: not read yet, read, or why they cannot be.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { projectLoader, waitSayer } from '../../src/cli/project-loader.ts';
import { fold } from '../../src/engine/fold.ts';
import { askedOf } from '../../src/engine/shelf.ts';
import type { Git } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { projectGit } from '../helpers/project-git.ts';
import { FIRST, projectSetup, projectStout, WEB_CLONE } from '../helpers/project-serve.ts';

// Windows refuses a work root without its drive.
const WORK_ROOT = resolve('made-up', 'work');

/** Batch `12-1` of the Brewery's one repository, which recorded that its files count at `FIRST`. */
const state = () =>
  fold([
    eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: '2026-12-27T13:00:00.000Z',
    }),
    recipeChosenBy.label({
      batchId: '12-1',
      recipe: 'stout',
      reason: 'label',
      base: FIRST,
      projectFiles: true,
      origin: 'project',
    }),
  ]);

describe('the loader of one batch', () => {
  it('says the files of a batch that was not read yet wait for a read, until its read', async () => {
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: projectStout() } });
    const setup = projectSetup(WORK_ROOT);
    const loader = projectLoader(project.git, () => setup);

    assert.match(loader.unread(state(), '12-1') ?? '', /not read yet/);
    await loader.readOf(state(), '12-1');

    assert.equal(loader.unread(state(), '12-1'), undefined);
  });

  it('notes why a read of the batch failed, and forgets it once the commit can be read', async () => {
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: projectStout() } });
    project.lost.add(FIRST);
    const setup = projectSetup(WORK_ROOT);
    const loader = projectLoader(project.git, () => setup);

    await loader.readOf(state(), '12-1');
    assert.match(loader.unread(state(), '12-1') ?? '', /cannot be read/);

    project.lost.delete(FIRST);
    await loader.readOf(state(), '12-1');
    assert.equal(loader.unread(state(), '12-1'), undefined);
  });

  it('gives the first line alone of an error of several lines as why the files cannot be read', async () => {
    const setup = projectSetup(WORK_ROOT);
    const git: Git = async () => {
      throw new Error('git could not start\nhint: run git fsck');
    };
    const loader = projectLoader(git, () => setup);

    await loader.readOf(state(), '12-1');

    assert.equal(
      loader.unread(state(), '12-1'),
      `its files at ${FIRST} cannot be read: git could not start`,
    );
  });

  it('rejects a read that an abort stopped, rather than noting the files as unreadable', async () => {
    const stop = new AbortController();
    const setup = projectSetup(WORK_ROOT);
    const git: Git = async () => {
      stop.abort();
      return { code: 128, stdout: '', stderr: 'fatal: stopped\n' };
    };
    const loader = projectLoader(git, () => setup);

    await assert.rejects(loader.readFor(state(), stop.signal), { name: 'AbortError' });
    assert.equal(setup.projects?.failed('acme/web', FIRST), undefined);
  });

  it('reads nothing for a cancelled batch, and says nothing of it', async () => {
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: projectStout() } });
    project.lost.add(FIRST);
    const setup = projectSetup(WORK_ROOT);
    const loader = projectLoader(project.git, () => setup);
    const cancelled = fold([
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'stout', base: FIRST, projectFiles: true }),
      eventBuilders['batch.cancelled']({ batchId: '12-1' }),
    ]);

    await loader.readFor(cancelled);

    assert.equal(loader.unread(cancelled, '12-1'), undefined);
    assert.deepStrictEqual(project.listed, []);
  });

  it('keeps the files it read for the setup that reloaded settings make', async () => {
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: projectStout() } });
    const setup = projectSetup(WORK_ROOT);
    await projectLoader(project.git, () => setup).readOf(state(), '12-1');

    const next = setup.again(setup.files);

    assert.ok(next.kind === 'ready');
    const asked = askedOf(state(), '12-1', next.setup.repositories);
    assert.equal(next.setup.recipes.origin?.('stout', asked), 'project');
  });
});

describe('the line that a batch waits for its files', () => {
  it('is said again for the same reason once the batch had stopped waiting', () => {
    const lines: string[] = [];
    const sayWaits = waitSayer((line) => lines.push(line));

    sayWaits('12-1', 'batch 12-1', 'no files');
    sayWaits('12-1', 'batch 12-1', 'no files');
    sayWaits('12-1', 'batch 12-1', undefined);
    sayWaits('12-1', 'batch 12-1', 'no files');

    assert.deepStrictEqual(lines, ['batch 12-1 waits: no files', 'batch 12-1 waits: no files']);
  });
});
