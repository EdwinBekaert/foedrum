// What the loader says of one batch whose repository's files it reads at the commit the batch
// records: not read yet, read, or why they cannot be.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { projectLoader } from '../../src/cli/project-loader.ts';
import { fold } from '../../src/engine/fold.ts';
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
});
