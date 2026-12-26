// `foedrum group` from the Barkeeper: one ticket from several issues, which are labelled, kept open
// and closed once the ticket's work merged. Through runCli, and the driver for the closes, with a
// fake GitHub: no process starts.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { breweryCloseEffects, closeStillDue } from '../../src/engine/brewery-closes.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { findSecrets } from '../../src/formats/secrets.ts';
import { append, eventsOf } from '../helpers/barkeeper.ts';
import {
  API,
  BREWERY,
  brewed,
  commentsOn,
  GROUPED,
  githubWith,
  issueDesk,
  LOGIN,
  posted,
  refused,
  storeWithRights,
  succeeds,
  typed,
  WEB,
} from '../helpers/barkeeper-issues.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import type { FakeGitHub } from '../helpers/fake-github.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';

const TITLE = 'Add a dark mode';
const group = ['group', TITLE, '3', '5'];
const now = new Date('2026-11-01T09:00:00.000Z');

/** The issues `numbers` of `repo` are open and carry no label. */
const untouched = (github: FakeGitHub, repo: string, numbers: readonly number[]): void => {
  for (const number of numbers) {
    const { labels, state = 'open', comments } = github.issue(repo, number);
    assert.deepEqual([labels, state, comments], [[], 'open', []], `${repo}#${number}`);
  }
};

describe('grouping issues', () => {
  const drivers: Driver[] = [];
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
  });

  /** A driver over `store` that closes what merged, ticked once. */
  const tick = async (
    store: EventStore,
    github: FakeGitHub,
    marks = issueDesk(github),
  ): Promise<void> => {
    for (const driver of drivers.splice(0)) driver.close();
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes: fakeRecipes({}),
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: breweryCloseEffects({ marks, brewery: BREWERY, login: LOGIN }),
      report: () => {},
    });
    drivers.push(driver);
    await driver.tick();
  };

  /** The comments on `repo#number` that name the ticket's merged pull request. */
  const naming = (github: FakeGitHub, repo: string, number: number): string[] =>
    commentsOn(github, repo, number).filter((body) => body.includes('acme/web#31'));

  const stateOf = (github: FakeGitHub, repo: string, number: number): string =>
    github.issue(repo, number).state ?? 'open';

  it('grouping issues links and labels each original and closes none', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    succeeds(await typed(storeWithRights(['group']), github, group));

    const [ticket, ...others] = github.opened(BREWERY);
    assert.deepEqual(others, []);
    assert.equal(ticket?.title, TITLE);
    for (const number of [3, 5]) {
      assert.match(ticket?.body ?? '', new RegExp(`#${number}\\b`));
      const original = github.issue(BREWERY, number);
      assert.ok(ticket?.body.includes(original.body ?? ''), `the text of #${number} is changed`);
      assert.ok(original.labels.includes(GROUPED), `#${number} is not labelled`);
      assert.equal(stateOf(github, BREWERY, number), 'open');
    }
    assert.ok(!github.issue(BREWERY, ticket?.number ?? 0).labels.includes(GROUPED));
  });

  it("grouping a target repository's issues opens the ticket in that repository", async () => {
    const github = githubWith(WEB, [3, 5]);
    succeeds(await typed(storeWithRights(['group']), github, ['group', TITLE, 'web#3', 'web#5']));

    assert.equal(github.opened(WEB).length, 1);
    assert.deepEqual(github.opened(BREWERY), []);
    for (const number of [3, 5]) assert.ok(github.issue(WEB, number).labels.includes(GROUPED));
  });

  it("the originals close once the ticket's pull request merged", async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));
    await tick(store, github);
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'open', 'closed before the ticket merged');
      assert.deepEqual(naming(github, BREWERY, number), []);
    }

    // The work of another issue of the same repository merges first.
    const other = 'https://github.com/acme/web/pull/33';
    brewed(store, '9-1', { issue: 9 }, 'merged', { pullRequest: other });
    await tick(store, github);
    assert.equal(stateOf(github, BREWERY, 9), 'closed');
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'open', "closed with another issue's work");
      assert.deepEqual(commentsOn(github, BREWERY, number), []);
    }

    brewed(store, '6-1', { issue: 6 }, 'merged');
    await tick(store, github);
    // A driver started again writes nothing twice.
    await tick(store, github);

    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'closed');
      assert.equal(naming(github, BREWERY, number).length, 1);
    }
  });

  it("a close stays due on the ticket's batch while an original is not closed", async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));
    brewed(store, '6-1', { issue: 6 }, 'merged');
    const stillDue = (): boolean => {
      const state = fold(eventsOf(store));
      return closeStillDue(state, state.batches.get('6-1') ?? assert.fail('no batch 6-1'));
    };
    const desk = issueDesk(github);

    // The ticket's own issue closes, and GitHub takes no close of an original.
    await tick(store, github, {
      ...desk,
      setIssueState: async (repo, number, state, signal) => {
        if (number !== 6) throw new Error('GitHub is unreachable');
        await desk.setIssueState(repo, number, state, signal);
      },
    });
    assert.equal(stateOf(github, BREWERY, 6), 'closed');
    assert.equal(stateOf(github, BREWERY, 3), 'open');
    assert.equal(stillDue(), true);

    await tick(store, github);
    for (const number of [3, 5]) assert.equal(stateOf(github, BREWERY, number), 'closed');
    assert.equal(stillDue(), false);
  });

  it('the originals stay open until every pull request of the ticket merged', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));
    const second = 'https://github.com/acme/api/pull/32';

    brewed(store, '6-1', { issue: 6 }, 'merged', { alsoOpen: second });
    await tick(store, github);
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'open', 'closed with one still open');
      assert.deepEqual(naming(github, BREWERY, number), []);
    }

    append(store, [
      eventBuilders['pull_request.ended']({
        batchId: '6-1',
        pullRequest: second,
        state: 'merged',
      }),
    ]);
    await tick(store, github);
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'closed');
      assert.equal(naming(github, BREWERY, number).length, 1);
    }
  });

  it('the originals of a split ticket stay open until every sub-order merged', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));
    const routeBy = '2026-11-01T10:00:00.000Z';
    const subOrders = [
      { issue: 12, url: 'https://github.com/acme/web/pull/31' },
      { issue: 13, url: 'https://github.com/acme/web/pull/32' },
    ];
    append(store, [
      eventBuilders['batch.ordered']({ batchId: '6-1', order: { issue: 6 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '6-1',
        subOrders: subOrders.map(({ issue }) => ({ issue, repo: WEB })),
        dependencies: [],
      }),
      eventBuilders['batch.on_tap']({ batchId: '6-1', pullRequests: [] }),
      ...subOrders.flatMap(({ issue, url }) => {
        const batchId = `${issue}-1`;
        return [
          eventBuilders['batch.ordered']({
            batchId,
            order: { issue },
            parentBatchId: '6-1',
            routeBy,
          }),
          eventBuilders['effect.applied']({
            key: effectKey.encode(pullRequestKey(batchId)),
            result: url,
          }),
          eventBuilders['batch.on_tap']({ batchId, pullRequests: [url] }),
        ];
      }),
    ]);
    const merge = async ({ issue, url }: (typeof subOrders)[number]): Promise<void> => {
      append(store, [
        eventBuilders['pull_request.ended']({
          batchId: `${issue}-1`,
          pullRequest: url,
          state: 'merged',
        }),
      ]);
      await tick(store, github);
    };
    const [first, last] = subOrders;
    assert.ok(first && last);

    await merge(first);
    assert.equal(stateOf(github, BREWERY, 12), 'closed');
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'open', 'closed with a sub-order open');
      assert.deepEqual(commentsOn(github, BREWERY, number), []);
    }

    await merge(last);
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'closed');
      assert.equal(naming(github, BREWERY, number).length, 1);
    }
  });

  it('the originals of a split ticket stay open while its own batch is not on tap', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));
    const url = 'https://github.com/acme/web/pull/31';
    append(store, [
      eventBuilders['batch.ordered']({ batchId: '6-1', order: { issue: 6 } }),
      eventBuilders['order.decomposed']({
        batchId: '6-1',
        subOrders: [{ issue: 12, repo: WEB }],
        dependencies: [],
      }),
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        parentBatchId: '6-1',
      }),
      eventBuilders['effect.applied']({
        key: effectKey.encode(pullRequestKey('12-1')),
        result: url,
      }),
      eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [url] }),
      eventBuilders['pull_request.ended']({
        batchId: '12-1',
        pullRequest: url,
        state: 'merged',
      }),
    ]);
    await tick(store, github);
    assert.equal(stateOf(github, BREWERY, 12), 'closed');
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'open', 'closed before the ticket was on tap');
      assert.deepEqual(commentsOn(github, BREWERY, number), []);
    }

    append(store, [eventBuilders['batch.on_tap']({ batchId: '6-1', pullRequests: [] })]);
    await tick(store, github);
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'closed');
      assert.equal(naming(github, BREWERY, number).length, 1);
    }
  });

  it("only the ticket's latest batch closes the originals, not an earlier one that merged", async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));

    // The ticket is ordered again before the driver sees that its first batch merged.
    brewed(store, '6-1', { issue: 6 }, 'merged');
    append(store, [eventBuilders['batch.ordered']({ batchId: '6-2', order: { issue: 6 } })]);
    await tick(store, github);
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'open', 'closed by the earlier batch');
      assert.deepEqual(commentsOn(github, BREWERY, number), []);
    }

    const url = 'https://github.com/acme/web/pull/33';
    append(store, [
      eventBuilders['effect.applied']({
        key: effectKey.encode(pullRequestKey('6-2')),
        result: url,
      }),
      eventBuilders['batch.on_tap']({ batchId: '6-2', pullRequests: [url] }),
      eventBuilders['pull_request.ended']({ batchId: '6-2', pullRequest: url, state: 'merged' }),
    ]);
    await tick(store, github);
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'closed');
      const comments = commentsOn(github, BREWERY, number);
      assert.equal(comments.length, 1);
      assert.match(comments[0] ?? '', /acme\/web#33\b/);
    }
  });

  it("the originals of a target repository close with its ticket, not with the Brewery's issue of the same number", async () => {
    const github = githubWith(WEB, [3, 5]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, ['group', TITLE, 'web#3', 'web#5']));

    brewed(store, '6-1', { issue: 6 }, 'merged');
    await tick(store, github);
    for (const number of [3, 5]) assert.equal(stateOf(github, WEB, number), 'open');

    brewed(store, 'web-6', { issue: 6, repo: WEB }, 'merged');
    await tick(store, github);
    for (const number of [3, 5]) {
      assert.equal(stateOf(github, WEB, number), 'closed');
      assert.equal(naming(github, WEB, number).length, 1);
    }
  });

  it('a ticket whose pull request closed unmerged closes no original', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));

    brewed(store, '6-1', { issue: 6 }, 'closed');
    await tick(store, github);

    for (const number of [3, 5]) {
      assert.equal(stateOf(github, BREWERY, number), 'open');
      assert.deepEqual(naming(github, BREWERY, number), []);
    }
  });

  it('a restart halfway through grouping opens no second ticket', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    const desk = issueDesk(github);
    const stopped = await typed(store, github, group, {
      issueMarks: () => ({
        ...desk,
        addLabel: async (repo, number, label) => {
          if (number === 5) throw new Error('GitHub is unreachable');
          await desk.addLabel(repo, number, label);
        },
      }),
    });
    assert.notEqual(stopped.exitCode, 0, stopped.stdout);

    succeeds(await typed(store, github, group));

    assert.equal(github.opened(BREWERY).length, 1);
    for (const number of [3, 5]) assert.ok(github.issue(BREWERY, number).labels.includes(GROUPED));
  });

  it('a ticket opened just before the process died is found again, not opened twice', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    const desk = issueDesk(github);
    const died = await typed(store, github, group, {
      issueMarks: () => ({
        ...desk,
        openIssue: async (repo, title, body, labels) => {
          await desk.openIssue(repo, title, body, labels);
          throw new Error('the process died');
        },
      }),
    });
    assert.notEqual(died.exitCode, 0, died.stdout);
    assert.equal(github.opened(BREWERY).length, 1);

    succeeds(await typed(store, github, group));

    assert.equal(github.opened(BREWERY).length, 1);
    for (const number of [3, 5]) assert.ok(github.issue(BREWERY, number).labels.includes(GROUPED));
  });

  it('grouping needs two different issues', async () => {
    for (const issues of [['3'], ['3', '#3']]) {
      const github = githubWith(BREWERY, [3]);
      const result = await typed(storeWithRights(['group']), github, ['group', TITLE, ...issues]);
      assert.notEqual(result.exitCode, 0, result.stdout);
      assert.match(result.stderr, /two/i);
      assert.deepEqual(github.opened(BREWERY), []);
      untouched(github, BREWERY, [3]);
    }
  });

  it('issues of two repositories are not grouped, though their numbers match', async () => {
    for (const issues of [
      ['web#3', '5'],
      ['3', 'web#3'],
      ['web#3', 'api#5'],
    ]) {
      const github = githubWith(BREWERY, [3, 5]);
      Object.assign(github.issue(WEB, 3), { title: 'Report 3', body: 'x' });
      Object.assign(github.issue(WEB, 5), { title: 'Report 5', body: 'x' });
      Object.assign(github.issue(API, 5), { title: 'Report 5', body: 'x' });
      const result = await typed(storeWithRights(['group']), github, ['group', TITLE, ...issues]);
      refused(result, /repositor/i);
      for (const repo of [BREWERY, WEB, API]) assert.deepEqual(github.opened(repo), []);
      untouched(github, BREWERY, [3, 5]);
      untouched(github, WEB, [3, 5]);
      untouched(github, API, [5]);
    }
  });

  it('an issue a ticket already holds is not grouped into another', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    Object.assign(github.issue(BREWERY, 5), { labels: [GROUPED] });
    refused(await typed(storeWithRights(['group']), github, group), /#5\b/);
    assert.deepEqual(github.opened(BREWERY), []);
    untouched(github, BREWERY, [3]);
  });

  it('a pull request, a closed issue or a deleted one is not grouped', async () => {
    for (const unfit of [
      { pullRequest: true },
      { state: 'closed' as const },
      { state: 'gone' as const },
    ]) {
      const github = githubWith(BREWERY, [3, 5]);
      Object.assign(github.issue(BREWERY, 5), unfit);
      const result = await typed(storeWithRights(['group']), github, group);
      refused(result, /#5\b/);
      assert.deepEqual(github.opened(BREWERY), [], JSON.stringify(unfit));
      untouched(github, BREWERY, [3]);
    }
  });

  it("leaves a secret in a reporter's text out of what it posts, however far up a long text", async () => {
    // Built at run time, so no key stands in this file.
    const secret = ['ghp', 'a1B2'.repeat(9)].join('_');
    assert.notDeepEqual(
      findSecrets(secret, () => false),
      [],
    );
    const github = githubWith(BREWERY, [3, 5]);
    const long = `${secret}\n${'the page stays white\n'.repeat(1000)}`;
    Object.assign(github.issue(BREWERY, 3), { body: long });
    Object.assign(github.issue(BREWERY, 5), {
      title: `Fails with ${secret}`,
      body: `it says ${secret}\nand stays white`,
    });

    succeeds(await typed(storeWithRights(['group']), github, group));

    const [ticket] = github.opened(BREWERY);
    assert.ok(ticket?.body.includes('the page stays white'));
    assert.ok(ticket?.body.includes('and stays white'));
    assert.ok(!posted(github, BREWERY, [3, 5]).includes(secret), 'the secret is posted');
  });

  it("refuses a ticket longer than GitHub takes rather than cut a reporter's text", async () => {
    const reports = (length: number): FakeGitHub => {
      const github = githubWith(BREWERY, [3, 5]);
      for (const number of [3, 5]) {
        const body = 'the page stays white\n'.repeat(Math.ceil(length / 21));
        Object.assign(github.issue(BREWERY, number), { body });
      }
      return github;
    };
    // GitHub takes 65,536 characters in an issue's body.
    const fits = reports(28_000);
    succeeds(await typed(storeWithRights(['group']), fits, group));
    assert.equal(fits.opened(BREWERY).length, 1);

    const tooLong = reports(40_000);
    const store = storeWithRights(['group']);
    const count = eventsOf(store).length;
    refused(await typed(store, tooLong, group), /long/i);
    assert.deepEqual(tooLong.opened(BREWERY), []);
    untouched(tooLong, BREWERY, [3, 5]);
    assert.equal(eventsOf(store).length, count);
  });
});
