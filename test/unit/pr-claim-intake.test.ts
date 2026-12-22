// The intake records how the pull request a batch claimed (`foedrum pr`) ends, in every lane but
// cancelled: its claim waits for that record, and on tap the read of its head's checks stops at it.
// A fake tracker and recorded events; no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type IntakeNotice, type TargetTracker } from '../../src/engine/intake.ts';
import type { PullRequestState } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const brewery = 'alice/brewery';
const now = new Date('2026-10-26T12:00:00.000Z');
const routeBy = '2026-10-26T13:00:00.000Z';
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'] }) });
const order = { issue: 7, repo: 'acme/web' };
const url = 'https://github.com/acme/web/pull/7';
const claimedPullRequest = claimOrigin();

describe('the intake records the end of a claimed pull request', () => {
  let store: EventStore;
  let log: CommandLog;
  let notices: IntakeNotice[];
  let asked: string[];
  let answer: PullRequestState | Error;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    notices = [];
    asked = [];
    answer = 'open';
  });
  afterEach(() => store.close());

  const tracker: TargetTracker = {
    issues: async () => [],
    pullRequest: async (pullRequest) => {
      asked.push(pullRequest);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    labelsAdded: addedByAuthor(() => []),
    blockers: blockersNotRead,
  };
  const ordered = (more: { claimedPullRequest?: typeof claimedPullRequest } = {}): void => {
    store.withTransaction((tx) => {
      tx.append(eventBuilders['batch.ordered']({ batchId: 'web-7', order, routeBy, ...more }));
    });
    log = createCommandLog({ store, recipes });
  };
  /** web-7 brewed its plan and is on tap, with the pull requests `listed` of its own. */
  const putOnTap = (listed: string[] = []): void => {
    store.withTransaction((tx) => {
      tx.append(recipeChosenBy.label({ batchId: 'web-7', recipe: 'pint', reason: 'r' }));
      tx.append(eventBuilders['step.scheduled']({ batchId: 'web-7', stepId: 'plan' }));
      tx.append(eventBuilders['step.started']({ batchId: 'web-7', stepId: 'plan' }));
      tx.append(eventBuilders['step.finished']({ batchId: 'web-7', stepId: 'plan' }));
      tx.append(eventBuilders['batch.on_tap']({ batchId: 'web-7', pullRequests: listed }));
    });
    log = createCommandLog({ store, recipes });
    assert.equal(log.state().batches.get('web-7')?.lane.kind, 'on_tap');
  };
  const poll = () =>
    createIntake({
      log,
      brewery,
      tracker,
      claims: fakeGitHub().host,
      claimant: { brewery, login: 'alice' },
      authors: ['alice'],
      repositories: [],
      capacity: 5,
      clock: () => now,
      report: (notice) => notices.push(notice),
    }).poll();
  const ends = (): Event[] =>
    store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter(({ type }) => type === 'pull_request.ended');

  for (const state of ['merged', 'closed'] as const) {
    it(`records that the pull request is ${state} while the batch is ordered`, async () => {
      ordered({ claimedPullRequest });
      answer = state;
      await poll();
      assert.deepStrictEqual(asked, [url]);
      assert.deepStrictEqual(ends(), [
        eventBuilders['pull_request.ended']({
          batchId: 'web-7',
          pullRequest: url,
          state,
          at: now.toISOString(),
        }),
      ]);
    });
  }

  it('records the end while the batch brews', async () => {
    ordered({ claimedPullRequest });
    log.issue(
      { kind: 'route', batchId: 'web-7', recipe: 'pint', reason: 'label', source: 'label' },
      now,
    );
    assert.equal(log.state().batches.get('web-7')?.lane.kind, 'brewing');
    answer = 'merged';
    await poll();
    assert.deepStrictEqual(
      ends().map(
        (event) => event.type === 'pull_request.ended' && [event.pullRequest, event.state],
      ),
      [[url, 'merged']],
    );
  });

  it('records nothing while the pull request is open, and reads it again at the next pass', async () => {
    ordered({ claimedPullRequest });
    await poll();
    await poll();
    assert.deepStrictEqual(asked, [url, url]);
    assert.deepStrictEqual(ends(), []);
  });

  it('reads an ended pull request once: its record is its answer', async () => {
    ordered({ claimedPullRequest });
    answer = 'merged';
    await poll();
    await poll();
    assert.deepStrictEqual(asked, [url]);
    assert.equal(ends().length, 1);
  });

  it('reports a pull request it cannot read, records nothing and goes on to the next pass', async () => {
    ordered({ claimedPullRequest });
    answer = new Error('GitHub answered 502');
    await poll();
    assert.deepStrictEqual(ends(), []);
    assert.deepStrictEqual(
      notices.map((notice) => notice.kind === 'failed' && notice.what),
      [`reading ${url}`],
    );
    answer = 'closed';
    await poll();
    assert.equal(ends().length, 1);
  });

  it('reads the pull request it claimed on tap too, and records its end', async () => {
    ordered({ claimedPullRequest });
    await poll();
    assert.deepStrictEqual(asked, [url]);
    putOnTap();
    answer = 'merged';
    await poll();
    assert.deepStrictEqual(asked, [url, url]);
    assert.deepStrictEqual(ends(), [
      eventBuilders['pull_request.ended']({
        batchId: 'web-7',
        pullRequest: url,
        state: 'merged',
        at: now.toISOString(),
      }),
    ]);
    // The batch stays on tap: the record ends the reads, not the batch.
    assert.equal(log.state().batches.get('web-7')?.lane.kind, 'on_tap');
  });

  it("reads the pull requests in the lane of a claimed pull request's batch on tap, and the one it claimed", async () => {
    const own = 'https://github.com/acme/web/pull/8';
    ordered({ claimedPullRequest });
    putOnTap([own]);
    answer = 'closed';
    await poll();
    assert.deepStrictEqual([...asked].sort(), [url, own]);
    assert.deepStrictEqual(
      ends()
        .map((event) => event.type === 'pull_request.ended' && event.pullRequest)
        .sort(),
      [url, own],
    );
  });

  it('regression: the batch of a claimed issue on tap reads the pull requests of its lane', async () => {
    const own = 'https://github.com/acme/web/pull/8';
    ordered();
    putOnTap([own]);
    answer = 'merged';
    await poll();
    assert.deepStrictEqual(asked, [own]);
    assert.equal(ends().length, 1);
  });

  it('regression: the batch of a claimed issue, which claimed no pull request, reads none while ordered', async () => {
    ordered();
    answer = 'merged';
    await poll();
    assert.deepStrictEqual(asked, []);
    assert.deepStrictEqual(ends(), []);
  });
});
