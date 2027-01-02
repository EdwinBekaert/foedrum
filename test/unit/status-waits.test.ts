// What the status comment and `foedrum status` say of a batch that waits for its repository's
// files, beside what serve's own runs show: a reason that changes with no new event, one order's
// status, and files that cannot even be asked for. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CliContext, runCli } from '../../src/cli/run.ts';
import { formatStatus } from '../../src/cli/status.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { statusEffects } from '../../src/engine/status-comment.ts';
import { recordedKey } from '../../src/engine/stocktake-record.ts';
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

/** The events of the brewing batch of `acme/web#<issue>`, which works with its files at `base`. */
const brewing = (issue: number, base: string): Event[] => {
  const batchId = `${issue}-1`;
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue, repo: 'acme/web' } }),
    recipeChosenBy.label({ batchId, recipe: 'stout', base, projectFiles: true }),
    eventBuilders['step.scheduled']({ batchId }),
  ];
};

/**
 * `foedrum <argv>` over the batch of issue 12 and then `later`, where `pinFiles` is `pin` and the
 * recipes note the commit it failed on.
 */
const status = async (
  argv: string[],
  pin: (note: () => void) => Promise<string | undefined>,
  later: Event[] = [],
) => {
  const store = openSqliteEventStore(':memory:');
  append(store, [...brewing(12, BASE), ...later]);
  const noted = new Map<string, string>();
  const recipes: ReturnType<CliContext['recipes']> = {
    ...fakeRecipes({}),
    projectFiles: () => true,
    unreadOwn: (_repo, commit) => noted.get(commit),
  };
  const config = BreweryConfig.parse(
    breweryConfig({ repositories: { 'acme/web': repositoryConfig({ alias: 'web' }) } }),
  );
  const context = storeCliContext(store, recipes, {
    config: () => config,
    pinFiles: (state, batchId) =>
      pin(() => {
        noted.set(state.batches.get(batchId)?.base ?? BASE, 'no such clone');
      }),
  });
  const result = await runCli(argv, context);
  store.close();
  return result;
};

describe("foedrum status of the whole Brewery, a repository's files unreadable", () => {
  it('reads the files of each open batch, not only of the one a limit asks', async () => {
    const other = '4'.repeat(40);

    const { exitCode, stdout, stderr } = await status(
      ['status'],
      async (note) => {
        note();
        return 'unread';
      },
      brewing(13, other),
    );

    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /13-1.*waits: its files at 4{40} cannot be read \(no such clone\)/);
  });
});

describe("foedrum status of one order whose repository's files cannot be read", () => {
  it('reads the files and says on the row of its batch why it cannot', async () => {
    const { exitCode, stdout, stderr } = await status(['status', 'web#12'], async (note) => {
      note();
      return 'unread';
    });

    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /12-1.*waits: its files at 3{40} cannot be read \(no such clone\)/);
  });

  it('says on the row of a stocktake, which chose no files, that it waits for those of its commit', async () => {
    const { exitCode, stdout, stderr } = await status(
      ['status'],
      async (note) => {
        note();
        return 'unread';
      },
      [
        eventBuilders['batch.ordered']({ batchId: '13-1', order: { issue: 13, repo: 'acme/web' } }),
        recipeChosenBy.label({ batchId: '13-1', recipe: 'stocktake' }),
        eventBuilders['effect.applied']({
          key: effectKey.encode(recordedKey('13-1')),
          result: {
            repo: 'acme/web',
            commit: BASE,
            steps: [{ step: 'hunt', lens: 'diff/malt' }],
            earlier: null,
          },
        }),
      ],
    );

    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /13-1.*waits: its files at 3{40} cannot be read \(no such clone\)/);
  });

  it("writes a control character in git's error as an escape into the row itself", () => {
    const text = formatStatus(
      fold(brewing(12, BASE)),
      [],
      new Map(),
      [],
      undefined,
      undefined,
      undefined,
      false,
      () => ({ ...fakeRecipes({}), unreadOwn: () => 'no such\u001b[2J clone' }),
      [{ repo: 'acme/web' }],
    );

    assert.match(text, /cannot be read \(no such\\u001b\[2J clone\)/);
    assert.equal(text.includes('\u001b'), false);
  });

  it('reads no files of a done batch, whose row says of none that it waits', async () => {
    const pullRequest = 'https://github.com/acme/web/pull/1';
    let asked = 0;
    const { exitCode, stdout, stderr } = await status(
      ['status', 'web#12'],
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

  it('says nothing of the files on a done batch that shares its commit with an open one', async () => {
    const pullRequest = 'https://github.com/acme/web/pull/1';
    const { exitCode, stdout, stderr } = await status(
      ['status', '--all'],
      async (note) => {
        note();
        return 'unread';
      },
      [
        eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [pullRequest] }),
        eventBuilders['pull_request.ended']({ batchId: '12-1', pullRequest, state: 'merged' }),
        ...brewing(13, BASE),
      ],
    );

    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /13-1.*waits: its files at 3{40} cannot be read/);
    assert.match(stdout, /12-1/);
    assert.doesNotMatch(stdout, /12-1.*cannot be read/);
  });

  it('still prints the batch when asking for its files fails', async () => {
    const { exitCode, stdout, stderr } = await status(['status', 'web#12'], async () => {
      throw new Error('foedrum.jsonc does not load');
    });

    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /12-1/);
    assert.doesNotMatch(stdout, /cannot be read/);
  });
});
