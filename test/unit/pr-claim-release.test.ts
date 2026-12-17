// The edges of a claimed pull request (`foedrum pr`) its Gauger's tests leave: a cancel releases its
// claim in its own words, a recorded end stops it holding the issue number, a batch with no
// repository claims no pull request, and a context that cannot read one refuses. In-memory store;
// no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { dueStandingOf } from '../../src/engine/claim-orders.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  type Claimant,
  type ClaimedBatch,
  claimEffectsDue,
  claimLabel,
} from '../../src/engine/issue-claims.ts';
import {
  claimedPullRequestOf,
  claimedPullRequestsOf,
  createPullRequestHeadCheck,
} from '../../src/engine/pull-request-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { APPROVED_HEAD, claimOrigin, MOVED_HEAD } from '../helpers/pull-request-claim.ts';
import { stuckBatch } from '../helpers/stuck-reasons.ts';

const t0 = new Date('2026-11-10T12:00:00.000Z');
const url = 'https://github.com/acme/web/pull/7';
const alice: Claimant = { brewery: 'alice/brewery', login: 'alice' };
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'] }) });

describe('the release of a claimed pull request that a person cancelled', () => {
  const cancelled: ClaimedBatch = {
    batchId: 'web-7',
    repo: 'acme/web',
    issue: 7,
    lane: { kind: 'cancelled', by: 'ada', via: 'terminal' },
    intakeLabel: 'foedrum:brew',
    claimedPullRequest: { url, ...claimOrigin(APPROVED_HEAD) },
  };

  it('ends while the pull request is still open, and asks nobody to unassign it', () => {
    const due = claimEffectsDue(cancelled, alice, () => 'open');
    const names = due.map(({ key }) => key.effect);
    assert.ok(names.includes('release.label'), names.join());
    assert.equal(names.at(-1), 'release.ref');
    const comment = due.find(({ key }) => key.effect === 'release.comment')?.effect;
    assert.ok(comment?.kind === 'comment', names.join());
    assert.match(comment.body, /batch `web-7` was cancelled\.$/);
    assert.doesNotMatch(comment.body, /nassign/);
    assert.deepStrictEqual(due.find(({ key }) => key.effect === 'release.label')?.effect, {
      kind: 'remove_label',
      repo: 'acme/web',
      issue: 7,
      label: claimLabel,
    });
  });
});

describe('a claimed pull request in the folded state', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const ordered = () => {
    const log = createCommandLog({ store, recipes });
    const decision = log.issue(
      {
        kind: 'order_again',
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        by: 'ada',
        via: 'terminal',
        claimedPullRequest: claimOrigin(APPROVED_HEAD),
      },
      t0,
    );
    assert.equal(decision.kind, 'accepted');
    return log;
  };

  it('holds its claim while the pull request has no recorded end, though the batch has no pull request of its own', () => {
    const state = ordered().state();
    const batch = state.batches.get('web-7');
    assert.ok(batch !== undefined);
    assert.equal(dueStandingOf(state, batch, 'acme/web'), 'held');
  });

  it('stops holding it once the end is recorded, though the batch is still ordered', () => {
    const log = ordered();
    const recorded = log.issue(
      {
        kind: 'record',
        event: eventBuilders['pull_request.ended']({
          batchId: 'web-7',
          pullRequest: url,
          state: 'merged',
        }),
      },
      t0,
    );
    assert.equal(recorded.kind, 'accepted');
    const state = log.state();
    const batch = state.batches.get('web-7');
    assert.ok(batch !== undefined);
    assert.equal(dueStandingOf(state, batch, 'acme/web'), 'releasing');
  });

  it('is the pull request of its repository and number, and of no batch that claimed none', () => {
    const state = ordered().state();
    const batch = state.batches.get('web-7');
    assert.ok(batch !== undefined);
    assert.deepStrictEqual(claimedPullRequestOf(batch), { url, ...claimOrigin(APPROVED_HEAD) });
    assert.deepStrictEqual(claimedPullRequestsOf(batch), [url]);
    const { claimedPullRequest: _, ...claimedIssue } = batch;
    assert.equal(claimedPullRequestOf(claimedIssue), undefined);
    assert.deepStrictEqual(claimedPullRequestsOf(claimedIssue), []);
  });
});

describe('a batch with no repository', () => {
  it('claimed no pull request, whatever it records, so its head is never read', async () => {
    const batch = stuckBatch({ kind: 'routing', deadlineAt: t0.toISOString() }, ['cancel'], {
      claimedPullRequest: claimOrigin(APPROVED_HEAD),
    });
    assert.equal(claimedPullRequestOf(batch), undefined);
    const asked: string[] = [];
    const check = createPullRequestHeadCheck({
      reads: {
        read: async (repo, number) => {
          asked.push(`${repo}#${number}`);
          return { state: 'open', head: MOVED_HEAD, base: 'main', author: 'bob' };
        },
      },
    });
    assert.equal(await check(batch), undefined);
    assert.deepStrictEqual(asked, []);
  });
});

describe('foedrum pr in a context that cannot read a pull request', () => {
  it('refuses in one line before it claims or records anything', async () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const config = BreweryConfig.parse(
        breweryConfig({
          brewery: 'acme/brewery',
          repositories: {
            'acme/web': repositoryConfig({ alias: 'web', intake: { labels: ['foedrum'] } }),
          },
        }),
      );
      const before = store.lastEventId();
      const result = await runCli(
        ['pr', 'web#7'],
        storeCliContext(store, recipes, { config: () => config }),
      );
      assert.deepStrictEqual(result, {
        exitCode: 1,
        stdout: '',
        stderr: 'foedrum pr: cannot read a pull request here\n',
      });
      assert.equal(store.lastEventId(), before);
    } finally {
      store.close();
    }
  });
});
