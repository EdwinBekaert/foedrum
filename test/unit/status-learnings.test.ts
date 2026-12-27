// `foedrum status <order>` of a learning batch: the pull requests its write step opened. Through
// runCli on a store in memory: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { learnedBatch, learningRecipes } from '../helpers/learned-batch.ts';
import { endedAs } from '../helpers/pull-request-ledger.ts';

const web = 'https://github.com/acme/web/pull/3';
const own = 'https://github.com/acme/brewery/pull/4';
const api = 'https://github.com/acme/api/pull/8';

/** What `foedrum status 7` prints over `events`. */
const status = async (events: readonly Event[]): Promise<string> => {
  const store = openSqliteEventStore(':memory:');
  append(store, events);
  const result = await runCli(['status', '7'], storeCliContext(store, learningRecipes));
  assert.equal(result.exitCode, 0, result.stderr);
  return result.stdout;
};

describe('foedrum status <order> of a learning batch', () => {
  it('shows each pull request its write step opened while they are open', async () => {
    const text = await status(learnedBatch('7-1', 7, [web, own]));
    assert.ok(text.includes(web) && text.includes(own), text);
    assert.doesNotMatch(text, /no pull request/);
  });

  it('shows what the write step opened on its second success, not on its first', async () => {
    const events = learnedBatch('7-1', 7, [web]);
    const ref = { batchId: '7-1', stepId: 'write', attempt: 2 };
    const at = '2026-10-15T13:00:00.000Z';
    // The step runs again before the batch goes on tap, which is the last event.
    events.splice(
      -1,
      0,
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({ ...ref, at }),
      eventBuilders['step.finished']({
        ...ref,
        at,
        outcome: { kind: 'succeeded', output: { pullRequests: [api] } },
      }),
    );
    const text = await status(events);
    assert.ok(text.includes(api), text);
    assert.ok(!text.includes(web), text);
  });

  it('says which of them merged and which closed without merging', async () => {
    const text = await status([
      ...learnedBatch('7-1', 7, [web, own]),
      endedAs('7-1', own, 'closed', '2026-10-16T12:00:00.000Z'),
      endedAs('7-1', web, 'merged', '2026-10-16T13:00:00.000Z'),
    ]);
    assert.match(text, new RegExp(`merged: ${web}`));
    assert.match(text, new RegExp(`closed without merging: ${own}`));
  });

  it('waits for the one still open, and names how each other one ended', async () => {
    const text = await status([
      ...learnedBatch('7-1', 7, [web, api, own]),
      endedAs('7-1', own, 'closed', '2026-10-16T12:00:00.000Z'),
      endedAs('7-1', web, 'merged', '2026-10-16T13:00:00.000Z'),
    ]);
    const ended = `merged: ${web}; closed without merging: ${own}`;
    assert.match(text, new RegExp(`merge a pull request: ${api}; ${ended}`));
    assert.doesNotMatch(text, /\bdone\b/);
  });

  it('regression: says there is no pull request where the write step opened none', async () => {
    assert.match(await status(learnedBatch('7-1', 7, [])), /\bdone\b.*no pull request/);
  });
});
