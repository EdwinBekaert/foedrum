// What the status comment and `foedrum status` say of a batch that waits for its repository's
// files, beside what serve's own runs show: a reason that changes with no new event, one order's
// status, and files that cannot even be asked for. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CliContext, runCli } from '../../src/cli/run.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { statusEffects } from '../../src/engine/status-comment.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { shownComment } from '../helpers/shown-comment.ts';

const BASE = '3'.repeat(40);

describe('the status comment of a batch that waits for its files', () => {
  it('follows why it waits, though no event says so', async () => {
    const state = fold([eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } })]);
    let why: string | undefined;
    const { comments, shown } = shownComment();
    const effects = statusEffects({
      brewery: 'acme/brewery',
      comments,
      recipes: fakeRecipes({}),
      clock: () => new Date('2026-10-15T12:00:00.000Z'),
      unread: () => (why === undefined ? undefined : { commit: BASE, why }),
    });
    const said = async (): Promise<string> => {
      for (const key of effects.due(state, '12-1')) {
        await effects.target.apply(effectKey.encode(key));
      }
      return shown();
    };

    assert.doesNotMatch(await said(), /cannot be read/);
    why = 'no such clone';
    assert.match(await said(), new RegExp(`${BASE}\\S* cannot be read: no such clone`));
    why = 'the disk is full';
    assert.match(await said(), /cannot be read: the disk is full/);
  });
});

describe("foedrum status of one order whose repository's files cannot be read", () => {
  /**
   * `foedrum status web#12`, where `pinFiles` is `pin` and the recipes note what it failed on;
   * `later` is recorded after the batch's first events.
   */
  const status = async (
    pin: (note: () => void) => Promise<string | undefined>,
    later: Event[] = [],
  ) => {
    const store = openSqliteEventStore(':memory:');
    append(store, [
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12, repo: 'acme/web' } }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'stout', base: BASE, projectFiles: true }),
      eventBuilders['step.scheduled']({ batchId: '12-1' }),
      ...later,
    ]);
    let noted: string | undefined;
    const recipes: ReturnType<CliContext['recipes']> = {
      ...fakeRecipes({}),
      projectFiles: () => true,
      unreadOwn: () => noted,
    };
    const config = BreweryConfig.parse(
      breweryConfig({ repositories: { 'acme/web': repositoryConfig({ alias: 'web' }) } }),
    );
    const context = storeCliContext(store, recipes, {
      config: () => config,
      pinFiles: () =>
        pin(() => {
          noted = 'no such clone';
        }),
    });
    const result = await runCli(['status', 'web#12'], context);
    store.close();
    return result;
  };

  it('reads the files and says on the row of its batch why it cannot', async () => {
    const { exitCode, stdout, stderr } = await status(async (note) => {
      note();
      return 'unread';
    });

    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /12-1.*waits: its files at 3{40} cannot be read \(no such clone\)/);
  });

  it('reads no files of a done batch, whose row says of none that it waits', async () => {
    const pullRequest = 'https://github.com/acme/web/pull/1';
    let asked = 0;
    const { exitCode, stdout, stderr } = await status(
      async (note) => {
        asked++;
        note();
        return 'unread';
      },
      [
        eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [pullRequest] }),
        eventBuilders['pull_request.ended']({ batchId: '12-1', pullRequest, state: 'merged' }),
      ],
    );

    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /12-1/);
    assert.doesNotMatch(stdout, /cannot be read/);
    assert.equal(asked, 0);
  });

  it('still prints the batch when asking for its files fails', async () => {
    const { exitCode, stdout, stderr } = await status(async () => {
      throw new Error('foedrum.jsonc does not load');
    });

    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /12-1/);
    assert.doesNotMatch(stdout, /cannot be read/);
  });
});
