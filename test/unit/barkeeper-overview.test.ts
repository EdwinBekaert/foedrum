// `foedrum barkeeper --json`: one overview for the side view, read from the event log alone.
// Through runCli on a store in memory: no process starts, and nothing of GitHub is read.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CliContext, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, BARKEEPER, eventsOf } from '../helpers/barkeeper.ts';
import { failedStop, stopRecipes } from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import {
  barkeeperDecidedEvent,
  eventBuilders,
  recipeChosenBy,
  rightGrantedEvent,
  rightRevokedEvent,
} from '../helpers/events.ts';
import { learnedBatch } from '../helpers/learned-batch.ts';
import { fixPullRequest, openedOnTap } from '../helpers/open-pull-request.ts';
import { endedAs } from '../helpers/pull-request-ledger.ts';

const older = '2026-10-13T12:00:00.000Z';
const middle = '2026-10-13T18:00:00.000Z';
const newer = '2026-10-14T12:00:00.000Z';

interface Overview {
  waits: unknown[];
  decided: unknown[];
  brewing: unknown[];
  pullRequests: unknown[];
  rights: unknown[];
}

const storeOf = (events: readonly Event[]): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, events);
  return store;
};

/** What `foedrum barkeeper --json` prints over `store`. */
const overview = async (
  store: EventStore,
  overrides: Partial<CliContext> = {},
): Promise<Overview> => {
  const result = await runCli(
    ['barkeeper', '--json'],
    storeCliContext(store, stopRecipes, overrides),
  );
  assert.equal(result.exitCode, 0, result.stderr);
  return JSON.parse(result.stdout) as Overview;
};

const counts = ({ waits, decided, brewing, pullRequests, rights }: Overview) =>
  [waits, decided, brewing, pullRequests, rights].map(({ length }) => length);

describe('foedrum barkeeper --json', () => {
  it('the overview lists what waits, what was decided and the rights', async () => {
    const store = storeOf([
      ...failedStop(),
      rightGrantedEvent({ kind: 'retry', by: 'bea', at: older }),
      rightGrantedEvent({ kind: 'skip', by: 'bea', at: older }),
      rightRevokedEvent({ kind: 'skip', by: 'bea', at: newer }),
      // Neither the log's order nor its reverse is the order by when, the newest first.
      barkeeperDecidedEvent({ command: 'pause', reason: 'the base is red', at: older }),
      barkeeperDecidedEvent({ command: 'continue', reason: 'the fix is in', at: newer }),
      barkeeperDecidedEvent({ command: 'retry', reason: 'a runner fell over', at: middle }),
    ]);
    const count = eventsOf(store).length;

    const found = await overview(store, { surface: BARKEEPER });

    assert.deepEqual(counts(found), [1, 3, 0, 0, 1]);
    assert.partialDeepStrictEqual(found, {
      waits: [
        {
          batch: 'b1',
          stop: 'attempts_exhausted',
          options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        },
      ],
      decided: [
        { command: 'continue', reason: 'the fix is in', by: 'ada', at: newer },
        { command: 'retry', reason: 'a runner fell over', by: 'ada', at: middle },
        { command: 'pause', reason: 'the base is red', by: 'ada', at: older },
      ],
      rights: [{ kind: 'retry', by: 'bea', since: older }],
    });
    assert.equal(eventsOf(store).length, count);
    // The engineer's terminal reads the same.
    assert.deepEqual(await overview(store), found);
  });

  it('lists what is brewing and the open pull requests', async () => {
    const merged = 'https://github.com/acme/api/pull/13';
    const brewing = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    const store = storeOf([
      ...openedOnTap(),
      ...openedOnTap('b2', 'ale', 'a'.repeat(40), merged),
      eventBuilders['pull_request.ended']({ batchId: 'b2', pullRequest: merged, state: 'merged' }),
      eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 } }),
      recipeChosenBy.label({ batchId: '7-1', recipe: 'asks', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...brewing, deadlineAt: newer }),
      eventBuilders['step.started']({ ...brewing, at: older }),
    ]);

    const found = await overview(store);

    assert.deepEqual([found.brewing.length, found.pullRequests.length], [1, 1]);
    assert.partialDeepStrictEqual(found, {
      brewing: [{ batch: '7-1' }],
      pullRequests: [{ batch: 'b1', url: fixPullRequest }],
    });
  });

  it('lists each pull request a learning batch opened while it is open, and none that ended', async () => {
    const web = 'https://github.com/acme/web/pull/3';
    const api = 'https://github.com/acme/api/pull/8';
    const lib = 'https://github.com/acme/lib/pull/2';
    const own = 'https://github.com/acme/brewery/pull/4';
    const store = storeOf([
      ...learnedBatch('7-1', 7, [web, own, api, lib]),
      endedAs('7-1', web, 'merged', older),
      endedAs('7-1', lib, 'closed', middle),
    ]);

    const found = await overview(store);

    assert.deepEqual(found.pullRequests.map((each) => (each as { url: string }).url).toSorted(), [
      api,
      own,
    ]);
    assert.partialDeepStrictEqual(found, { pullRequests: [{ batch: '7-1' }, { batch: '7-1' }] });
  });

  it('is empty lists for a Brewery with no event store yet', async () => {
    const found = await overview(storeOf([]), { openStore: () => undefined });
    assert.deepEqual(found.waits, []);
    assert.deepEqual(counts(found), [0, 0, 0, 0, 0]);
  });
});
