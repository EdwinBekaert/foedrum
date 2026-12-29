// Which batches get a repository's own files: not one whose files do not count, though another had
// the same commit read, and none of a repository that left the Brewery's settings, which is said.
// Git is a fake; no process starts.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { projectLoader } from '../../src/cli/project-loader.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { askedOf } from '../../src/engine/shelf.ts';
import { recordedKey } from '../../src/engine/stocktake-record.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { projectGit } from '../helpers/project-git.ts';
import {
  API,
  FIRST,
  projectSetup,
  projectStout,
  WEB,
  WEB_CLONE,
} from '../helpers/project-serve.ts';

// Windows refuses a work root without its drive.
const WORK_ROOT = resolve('made-up', 'work');

/**
 * Batch `12-1`, which recorded that the files of `acme/web` count at `FIRST`, and stocktake `13-1`,
 * which chose no files when it was routed and recorded that commit too.
 */
const state = fold([
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
  recipeChosenBy.label({
    batchId: '12-1',
    recipe: 'stout',
    base: FIRST,
    projectFiles: true,
    origin: 'project',
  }),
  eventBuilders['batch.ordered']({ batchId: '13-1', order: { issue: 13 } }),
  recipeChosenBy.label({ batchId: '13-1', recipe: 'stocktake' }),
  eventBuilders['effect.applied']({
    key: effectKey.encode(recordedKey('13-1')),
    result: {
      repo: WEB,
      commit: FIRST,
      steps: [{ step: 'hunt', lens: 'diff/malt' }],
      earlier: null,
    },
  }),
]);

/** What each batch gets of `stout`, once the files of `12-1` are read in a Brewery set up so. */
const stoutFor = async (projectFiles: boolean) => {
  const setup = projectSetup(WORK_ROOT, {
    settings: projectFiles ? {} : { [WEB]: { projectFiles: false } },
  });
  const project = projectGit({ [WEB_CLONE]: { [FIRST]: projectStout() } });
  await projectLoader(project.git, () => setup).readOf(state, '12-1');
  return ['12-1', '13-1'].map((batchId) => {
    const asked = askedOf(state, batchId, setup.repositories);
    return [setup.recipes.find('stout', asked)?.firstStep, setup.recipes.origin?.('stout', asked)];
  });
};

describe('a commit of a repository that one batch had read', () => {
  it('gives its files to the batch that recorded them alone, once the repository turned them off', async () => {
    assert.deepStrictEqual(await stoutFor(false), [
      ['draft', 'project'],
      ['brew', 'brewery'],
    ]);
  });

  it('gives its files to a stocktake too while the repository has them on', async () => {
    assert.deepStrictEqual(await stoutFor(true), [
      ['draft', 'project'],
      ['draft', 'project'],
    ]);
  });

  it("names the Brewery as the origin of its recipe when asked for no batch, though a repository's was read", async () => {
    const setup = projectSetup(WORK_ROOT);
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: projectStout() } });
    await projectLoader(project.git, () => setup).readOf(state, '12-1');

    assert.equal(setup.recipes.origin?.('stout'), 'brewery');
  });
});

describe('a batch whose choice of a recipe recorded a base and no word on the files', () => {
  it('gets none of them, though another batch had that commit read', async () => {
    const both = fold(
      [
        eventBuilders['batch.ordered']({ batchId: '14-1', order: { issue: 14 } }),
        recipeChosenBy.label({ batchId: '14-1', recipe: 'stout', base: FIRST }),
      ],
      state,
    );
    const setup = projectSetup(WORK_ROOT);
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: projectStout() } });
    await projectLoader(project.git, () => setup).readFor(both);

    const firstSteps = ['12-1', '14-1'].map(
      (batchId) =>
        setup.recipes.find('stout', askedOf(both, batchId, setup.repositories))?.firstStep,
    );

    assert.deepStrictEqual(firstSteps, ['draft', 'brew']);
  });
});

describe('a batch of a repository that was removed from the settings', () => {
  it('waits with a reason that names the repository and where to put it back', async () => {
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: projectStout() } });
    // The order names its repository, which the settings list no more.
    const removed = fold([
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12, repo: WEB } }),
      recipeChosenBy.label({
        batchId: '12-1',
        recipe: 'stout',
        base: FIRST,
        projectFiles: true,
        origin: 'project',
      }),
    ]);
    const setup = projectSetup(WORK_ROOT, { repositories: [API] });
    const loader = projectLoader(project.git, () => setup);

    await loader.readFor(removed);

    assert.equal(
      loader.unread(removed, '12-1'),
      `its files at ${FIRST} cannot be read: ${WEB} is not under repositories in foedrum.jsonc: put it back there`,
    );
    assert.deepStrictEqual(project.listed, []);
  });
});
