// `foedrum status` judges a project recipe's limit by that repository's own file, which it pins
// first. Through runCli on a store in memory, with the shelf over a repository's files and a
// `pinFiles` that reads them from a fake git: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { projectReads, projectShelf, unreadFiles } from '../../src/engine/project-shelf.ts';
import { ownRepoOf } from '../../src/engine/repository-of.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { projectFilesReader } from '../../src/workspace/project-files-git.ts';
import { append } from '../helpers/barkeeper.ts';
import { repositoryConfig } from '../helpers/brewery-config.ts';
import { recipeFile } from '../helpers/brewery-files.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { type Folder, projectGit } from '../helpers/project-git.ts';
import {
  API,
  API_CLONE,
  brewery,
  FIRST,
  folder,
  LATER,
  LIGHT,
  WEB,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { loadedFrom } from '../helpers/shelf.ts';

/** A recipe `stout` that brews `concurrency` at once. */
const stout = (concurrency: number) =>
  recipeFile('stout', [brewerStep('brew', 'cellarman', LIGHT), { action: 'openPullRequest' }], {
    testFirst: false,
    concurrency,
  });

/** The events of a brewing batch of `repo`, labelled so that it took its repository's `recipe`. */
const brewing = (issue: number, repo: string, recipe = 'stout', base = FIRST): Event[] => {
  const batchId = `${issue}-1`;
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue, repo } }),
    recipeChosenBy.label({
      batchId,
      recipe,
      origin: 'project',
      base,
      projectFiles: true,
    }),
    // A scheduled step is what puts the batch in the Brewing lane.
    eventBuilders['step.scheduled']({ batchId }),
  ];
};

/**
 * `foedrum status` over `events`, in a Brewery of `repos` whose own `stout` brews five at once.
 * `pinFiles` reads the folder `own` gives for a batch's repository at `FIRST`, or the one `later`
 * gives at `LATER`, by the batch's base, and says why when it cannot.
 */
const status = async (
  events: readonly Event[],
  own: Readonly<Record<string, Folder | undefined>>,
  later: Readonly<Record<string, Folder>> = {},
) => {
  const store = openSqliteEventStore(':memory:');
  append(store, events);
  const repos = Object.keys(own);
  const files = brewery({ recipes: [stout(5)] });
  const reads = projectReads();
  const shelf = projectShelf(loadedFrom(files), {
    brewery: files,
    unsandboxed: false,
    counts: () => true,
    reads,
  });
  const clones: Readonly<Record<string, string>> = { [WEB]: WEB_CLONE, [API]: API_CLONE };
  const project = projectGit(
    Object.fromEntries(
      repos.map((repo) => {
        const held = own[repo];
        const moved = later[repo];
        return [
          clones[repo] ?? '',
          {
            ...(held === undefined ? {} : { [FIRST]: held }),
            ...(moved === undefined ? {} : { [LATER]: moved }),
          },
        ];
      }),
    ),
  );
  const config = BreweryConfig.parse({
    repositories: Object.fromEntries(repos.map((repo) => [repo, repositoryConfig()])),
    openOrders: 10,
  });
  // A serve drives this Brewery, so no line above the limits says that none does.
  const served = { ...store, serveSeen: () => new Date('2026-10-15T12:00:00.000Z') };
  const context = storeCliContext(served, shelf.recipes as never, {
    config: () => config,
    pinFiles: async (state, batchId) => {
      const repo = ownRepoOf(state, batchId) ?? '';
      const commit = state.batches.get(batchId)?.base ?? '';
      try {
        const read = projectFilesReader(project.git);
        reads.set(repo, commit, await read(clones[repo] ?? '', commit));
        return undefined;
      } catch (error) {
        const why = error instanceof Error ? (error.message.split('\n')[0] ?? '') : '';
        reads.fail(repo, commit, why);
        return unreadFiles(repo, commit, why);
      }
    },
  });
  const result = await runCli(['status'], context);
  store.close();
  return result;
};

describe("foedrum status: the limit of a project's recipe", () => {
  it("names the limit line by the concurrency of the project's own recipe file", async () => {
    const result = await status(brewing(12, WEB), { [WEB]: folder(stout(1)) });

    assert.equal(result.exitCode, 0);
    assert.match(
      result.stdout,
      /^recipe stout: 1 of 1 at once \(12-1\); its next orders wait\n\n1 batch\n/,
    );
  });

  it('names it for a batch labelled recipe:project/stout too', async () => {
    const result = await status(brewing(12, WEB, 'project/stout'), { [WEB]: folder(stout(1)) });

    assert.match(
      result.stdout,
      /^recipe project\/stout: 1 of 1 at once \(12-1\); its next orders wait\n\n1 batch\n/,
    );
  });

  it("reads the own file of each repository whose recipe brews, not the first one's alone", async () => {
    const events = [...brewing(22, WEB), ...brewing(21, API)];

    const result = await status(events, { [WEB]: folder(stout(1)), [API]: folder(stout(1)) });

    assert.match(result.stdout, /^recipe stout: 1 of 1 at once \(22-1\); its next orders wait$/m);
    assert.match(result.stdout, /^recipe stout: 1 of 1 at once \(21-1\); its next orders wait$/m);
  });

  it('judges a version by the file at the base of its first brewing batch, not a later one', async () => {
    const events = [...brewing(12, WEB), ...brewing(13, WEB, 'stout', LATER)];

    const result = await status(events, { [WEB]: folder(stout(1)) }, { [WEB]: folder(stout(2)) });

    assert.match(
      result.stdout,
      /^recipe stout: 2 of 1 at once \(12-1, 13-1\); its next orders wait$/m,
    );
  });

  it("says that a repository's files cannot be read above the limit lines", async () => {
    const events = [...brewing(12, WEB), ...brewing(21, API)];

    const result = await status(events, { [WEB]: folder(stout(1)), [API]: undefined });

    const unread = `the files of ${API} at ${FIRST} cannot be read: `;
    assert.match(
      result.stdout,
      new RegExp(`^[^\\n]*${unread}[^\\n]*\\nrecipe stout: 1 of 1 at once \\(12-1\\);`),
    );
  });

  it('says it once for two recipes of one repository whose files cannot be read', async () => {
    const events = [...brewing(12, WEB), ...brewing(13, WEB, 'porter')];

    const result = await status(events, { [WEB]: undefined });

    assert.equal(result.stdout.match(/cannot be read: /g)?.length, 1);
  });

  it("says in one line that a project's files cannot be read, and still prints the board", async () => {
    const result = await status(brewing(12, WEB), { [WEB]: undefined });

    assert.equal(result.exitCode, 0);
    const unread = `the files of ${WEB} at ${FIRST} cannot be read: `;
    assert.match(
      result.stdout,
      new RegExp(`^[^\\n]*${unread}[^\\n]*not a tree object[^\\n]*\\n\\n1 batch\\n`),
    );
  });
});
