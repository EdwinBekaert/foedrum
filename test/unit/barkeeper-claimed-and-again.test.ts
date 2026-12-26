// Issue commands that meet a claimed order's Brewery issue or a run before them, and the overview's
// cap on decisions. Through runCli with a fake GitHub: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Overview } from '../../src/cli/overview.ts';
import { runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { append } from '../helpers/barkeeper.ts';
import {
  BREWERY,
  GROUPED,
  githubWith,
  refused,
  storeWithRights,
  succeeds,
  typed,
  WEB,
} from '../helpers/barkeeper-issues.ts';
import { stopRecipes } from '../helpers/barkeeper-stops.ts';
import { claimed } from '../helpers/claimed-orders.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { barkeeperDecidedEvent, eventBuilders } from '../helpers/events.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';

const TITLE = 'One ticket';

describe("a claimed order's Brewery issue", () => {
  /** acme/web#5 is claimed, and Brewery issue #40 is its order. */
  const claimedStore = (): EventStore => {
    const store = storeWithRights(['group', 'close']);
    append(store, claimed('web-5', 5, 40));
    return store;
  };

  it('is neither closed nor grouped by the Barkeeper past a pause of the order', async () => {
    const store = claimedStore();
    append(store, [eventBuilders['order.paused']({ order: { issue: 5, repo: WEB } })]);
    const github = githubWith(BREWERY, [40, 41]);

    refused(await typed(store, github, ['close', '40']), /paused it/);
    refused(await typed(store, github, ['group', TITLE, '40', '41']), /paused it/);

    assert.equal(github.issue(BREWERY, 40).state ?? 'open', 'open');
    assert.deepEqual(github.opened(BREWERY), []);
  });

  it('is not grouped while the batch of its order has not ended', async () => {
    const github = githubWith(BREWERY, [40, 41]);

    const result = await typed(claimedStore(), github, ['group', TITLE, '40', '41']);

    refused(result, /#40 has the batch web-5.*cancel it first/);
    assert.deepEqual(github.opened(BREWERY), []);
  });

  it('holds nothing of an issue of a target repository with the same number', async () => {
    const github = githubWith(WEB, [40, 41]);
    succeeds(await typed(claimedStore(), github, ['group', TITLE, 'web#40', 'web#41']));
    assert.equal(github.opened(WEB).length, 1);
  });
});

describe('group run again after its ticket', () => {
  const group = ['group', TITLE, '3', '5'];

  const grouped = async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));
    const [ticket] = github.opened(BREWERY);
    assert.ok(ticket);
    return { github, store, ticket: github.issue(BREWERY, ticket.number) };
  };

  const free = (github: FakeGitHub): void => {
    for (const number of [3, 5]) github.issue(BREWERY, number).labels.length = 0;
  };

  it('opens a new one for originals a person freed, and then says they are in that one', async () => {
    for (const state of ['open', 'closed'] as const) {
      const { github, store, ticket } = await grouped();
      ticket.state = state;
      free(github);

      succeeds(await typed(store, github, group));

      const [, second, ...others] = github.opened(BREWERY);
      assert.ok(second, `no second ticket, the first ${state}`);
      assert.deepEqual(others, []);
      for (const number of [3, 5])
        assert.ok(github.issue(BREWERY, number).labels.includes(GROUPED));
      const again = await typed(store, github, group);
      assert.match(again.stdout, new RegExp(`are in #${second.number} already`));
      assert.equal(github.opened(BREWERY).length, 2);
    }
  });

  it('is refused once that ticket closed while the originals are still held', async () => {
    const { github, store, ticket } = await grouped();
    ticket.state = 'closed';

    refused(await typed(store, github, group), /another ticket holds it/);

    assert.equal(github.opened(BREWERY).length, 1);
  });

  it('is refused once a person freed only the last of the originals', async () => {
    const { github, store } = await grouped();
    github.issue(BREWERY, 5).labels.length = 0;

    refused(await typed(store, github, group), /#3 is labelled foedrum:grouped/);

    assert.equal(github.opened(BREWERY).length, 1);
  });
});

describe('file run again after its issue', () => {
  const file = ['file', 'A title', 'A text.'];

  it('files anew once that issue was closed or deleted, and then names the new one', async () => {
    for (const state of ['closed', 'gone'] as const) {
      const github = fakeGitHub();
      const store = storeWithRights(['file']);
      succeeds(await typed(store, github, file));
      const [first] = github.opened(BREWERY);
      assert.ok(first);
      github.issue(BREWERY, first.number).state = state;

      succeeds(await typed(store, github, file));

      const [, second] = github.opened(BREWERY);
      assert.ok(second, `no second issue, the first ${state}`);
      const again = await typed(store, github, file);
      assert.match(again.stdout, new RegExp(`filed already as #${second.number}\\b`));
      assert.equal(github.opened(BREWERY).length, 2);
    }
  });
});

describe('the decisions of the overview', () => {
  it('are the newest twenty, with how many more there are', async () => {
    const store = storeWithRights([]);
    const at = (hour: number) => `2026-10-13T${String(hour).padStart(2, '0')}:00:00.000Z`;
    // The two oldest stand in the middle of the log.
    const hours = [...Array(10).keys()].map((n) => n + 2);
    const later = [...Array(10).keys()].map((n) => n + 12);
    append(
      store,
      [...hours, 0, 1, ...later].map((hour) => barkeeperDecidedEvent({ at: at(hour) })),
    );
    const context = () => storeCliContext(store, stopRecipes);

    const json = await runCli(['barkeeper', '--json'], context());
    succeeds(json);
    const { decided, moreDecided } = JSON.parse(json.stdout) as Overview;
    assert.equal(decided.length, 20);
    assert.equal(moreDecided, 2);
    assert.equal(decided.at(-1)?.at, at(2));
  });
});
