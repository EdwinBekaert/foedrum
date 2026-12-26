// A claimed pull request (`foedrum pr`) ends its batch when it merges or closes, and its release
// writes no comment on the pull request; a pull request ordered again names its head on the Brewery
// issue it reopens; and `foedrum pr` needs the recipe that reviews a pull request. Folded events,
// the command log and a fake claim host; no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { claimEffects } from '../../src/engine/claim-effects.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  type Claimant,
  type ClaimedBatch,
  claimEffectsDue,
  type PullRequestState,
} from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  APPROVED_HEAD,
  claimOrigin,
  MOVED_HEAD,
  pullRequestFacts,
} from '../helpers/pull-request-claim.ts';

const url = 'https://github.com/acme/web/pull/7';
const other = 'https://github.com/acme/web/pull/8';
const now = new Date('2026-11-10T12:00:00.000Z');
const alice: Claimant = { brewery: 'alice/brewery', login: 'alice' };
const context: Context = {
  now,
  reminderMs: 1,
  routingMs: 1,
  recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['plan'] }) }),
};
const routeBy = '2026-12-31T00:00:00.000Z';
const order = { issue: 7, repo: 'acme/web' };

/** web-7 ordered as a claimed pull request, or as a claimed issue. */
const orderedAs = (kind: 'pull request' | 'issue'): Event =>
  eventBuilders['batch.ordered']({
    batchId: 'web-7',
    order,
    routeBy,
    ...(kind === 'pull request' ? { claimedPullRequest: claimOrigin(APPROVED_HEAD) } : {}),
  });
/** web-7 on tap with its pull request `url`. */
const onTap = (kind: 'pull request' | 'issue'): Event[] => [
  orderedAs(kind),
  recipeChosenBy.label({ batchId: 'web-7', recipe: 'pint', reason: 'r' }),
  eventBuilders['step.scheduled']({ batchId: 'web-7', stepId: 'plan' }),
  eventBuilders['step.started']({ batchId: 'web-7', stepId: 'plan' }),
  eventBuilders['step.finished']({ batchId: 'web-7', stepId: 'plan' }),
  eventBuilders['batch.on_tap']({ batchId: 'web-7', pullRequests: [url] }),
];
const ended = (pullRequest: string, state: 'merged' | 'closed'): Command => ({
  kind: 'record',
  event: eventBuilders['pull_request.ended']({ batchId: 'web-7', pullRequest, state }),
});
const cancelledBy = eventBuilders['batch.cancelled']({
  batchId: 'web-7',
  by: 'foedrum',
  via: 'terminal',
  at: now.toISOString(),
});
/** What decide answers when the end of `pullRequest` is recorded on the log. */
const eventsOf = (log: Event[], command: Command): Event[] => {
  const decision = decide(fold(log), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? [...decision.events] : [];
};

describe('a batch of a claimed pull request when the pull request ends', () => {
  const waiting = (pullRequest: string): Event =>
    eventBuilders['batch.waiting']({
      batchId: 'web-7',
      on: { kind: 'merge', pullRequest },
      remindAt: routeBy,
    });
  for (const state of ['merged', 'closed'] as const) {
    for (const [lane, log] of [
      ['ordered', [orderedAs('pull request')]],
      ['conditioning', [orderedAs('pull request'), waiting(url)]],
      [
        'brewing',
        [
          orderedAs('pull request'),
          recipeChosenBy.label({ batchId: 'web-7', recipe: 'pint', reason: 'r' }),
          eventBuilders['step.scheduled']({ batchId: 'web-7', stepId: 'plan' }),
          eventBuilders['step.started']({ batchId: 'web-7', stepId: 'plan' }),
        ],
      ],
      ['stuck', [orderedAs('pull request'), eventBuilders['batch.stuck']({ batchId: 'web-7' })]],
    ] as const) {
      it(`ends the ${lane} batch as a cancel signed foedrum does, when it is ${state}`, () => {
        assert.deepStrictEqual(eventsOf([...log], ended(url, state)), [
          eventBuilders['pull_request.ended']({ batchId: 'web-7', pullRequest: url, state }),
          cancelledBy,
        ]);
      });
    }
  }

  it('leaves a batch a person cancelled with that cancel', () => {
    const cancelled = eventBuilders['batch.cancelled']({
      batchId: 'web-7',
      by: 'ada',
      via: 'plugin',
      at: now.toISOString(),
    });
    const events = eventsOf([orderedAs('pull request'), cancelled], ended(url, 'closed'));
    assert.deepStrictEqual(
      events.map(({ type }) => type),
      ['pull_request.ended'],
    );
  });

  it('leaves a batch on tap, which has ended already', () => {
    const events = eventsOf(onTap('pull request'), ended(url, 'merged'));
    assert.deepStrictEqual(
      events.map(({ type }) => type),
      ['pull_request.ended'],
    );
  });

  it("leaves a batch of a claimed issue alone when a pull request it waits for ends: it is no claimed pull request's", () => {
    const events = eventsOf([orderedAs('issue'), waiting(other)], ended(other, 'merged'));
    assert.deepStrictEqual(
      events.map(({ type }) => type),
      ['pull_request.ended'],
    );
  });
});

describe('the release of a claimed pull request that ended its batch', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const claimed = (more: Partial<ClaimedBatch> = {}): ClaimedBatch => ({
    batchId: 'web-7',
    repo: 'acme/web',
    issue: 7,
    lane: { kind: 'cancelled', by: 'foedrum', via: 'terminal' },
    order: { issue: 40 },
    intakeLabel: 'foedrum:brew',
    claimedPullRequest: { url, ...claimOrigin(APPROVED_HEAD) },
    ...more,
  });
  const due = (batch: ClaimedBatch, state: PullRequestState) =>
    claimEffectsDue(batch, alice, () => state);
  const names = (list: ReturnType<typeof due>) => list.map(({ key }) => key.effect);

  it('is due once the pull request ended it, with the Brewery issue closed once and a comment that says why', () => {
    const list = due(claimed(), 'merged');
    assert.deepStrictEqual(names(list), [
      'release.label',
      'release.intake',
      'release.order_comment',
      'release.order',
      'release.ref',
    ]);
    const comment = list.find(({ key }) => key.effect === 'release.order_comment')?.effect;
    assert.deepStrictEqual(comment, {
      kind: 'comment',
      repo: 'alice/brewery',
      issue: 40,
      body: 'Batch `web-7` ended with its pull request, which was merged, so this issue is closed.',
    });
  });

  it('says closed when the pull request was closed', () => {
    const comment = due(claimed(), 'closed').find(
      ({ key }) => key.effect === 'release.order_comment',
    )?.effect;
    assert.match(comment?.kind === 'comment' ? comment.body : '', /which was closed,/);
  });

  it('still names the person and the surface of a cancel while the pull request is open', () => {
    const batch = claimed({ lane: { kind: 'cancelled', by: 'ada', via: 'plugin' } });
    const comment = due(batch, 'open').find(
      ({ key }) => key.effect === 'release.order_comment',
    )?.effect;
    assert.deepStrictEqual(
      comment?.kind === 'comment' && comment.body,
      'Batch `web-7` was cancelled by alice via plugin, so this issue is closed.',
    );
  });

  for (const state of ['open', 'merged', 'closed'] as const) {
    it(`writes no comment on the pull request when it is ${state} and the batch was cancelled`, () => {
      assert.ok(!names(due(claimed(), state)).includes('release.comment'));
    });
  }

  it('writes no comment on the pull request of a batch on tap either, only on its Brewery issue, which it closes once', () => {
    const batch = claimed({ lane: { kind: 'on_tap', pullRequests: [] } });
    const list = due(batch, 'merged');
    assert.deepStrictEqual(names(list), [
      'release.label',
      'release.order_comment',
      'release.order',
      'release.ref',
    ]);
    const comment = list.find(({ key }) => key.effect === 'release.order_comment')?.effect;
    assert.equal(comment?.kind === 'comment' && comment.repo, 'alice/brewery');
    assert.equal(comment?.kind === 'comment' && comment.issue, 40);
    assert.match(comment?.kind === 'comment' ? comment.body : '', /on tap/);
  });

  it('writes its comment on a claimed issue, as before', () => {
    const { claimedPullRequest: _, ...issue } = claimed();
    assert.ok(names(due(issue, 'open')).includes('release.comment'));
  });

  it('is released, from the folded state, once the pull request ended the batch', () => {
    const log = createCommandLog({ store, recipes: context.recipes });
    const decision = log.issue(
      {
        kind: 'order_again',
        batchId: 'web-7',
        order,
        by: 'ada',
        via: 'terminal',
        claimedPullRequest: claimOrigin(APPROVED_HEAD),
      },
      now,
    );
    assert.equal(decision.kind, 'accepted');
    const github = fakeGitHub();
    const effects = claimEffects({
      claimant: alice,
      marks: github.marks(alice.login),
      claims: github.host,
      intakeLabel: () => 'foedrum:brew',
    });
    assert.ok(!effects.due(log.state(), 'web-7').some(({ effect }) => effect === 'release.ref'));
    const recorded = log.issue(ended(url, 'merged'), now);
    assert.equal(recorded.kind, 'accepted');
    assert.equal(log.state().batches.get('web-7')?.lane.kind, 'cancelled');
    assert.ok(effects.due(log.state(), 'web-7').some(({ effect }) => effect === 'release.ref'));
  });
});

describe('a claimed pull request ordered again onto the Brewery issue an earlier batch left', () => {
  const again = (more: Partial<ClaimedBatch> = {}): ClaimedBatch => ({
    batchId: 'web-7-2',
    repo: 'acme/web',
    issue: 7,
    lane: { kind: 'ordered', routeBy },
    order: { earlier: { issue: 40 } },
    intakeLabel: 'foedrum:brew',
    claimedPullRequest: { url, ...claimOrigin(APPROVED_HEAD) },
    ...more,
  });
  const names = (batch: ClaimedBatch) =>
    claimEffectsDue(batch, alice, () => 'open').map(({ key }) => key.effect);

  it('reopens it and says on it which head the batch claimed the pull request at', () => {
    const list = claimEffectsDue(again(), alice, () => 'open');
    assert.deepStrictEqual(
      list.map(({ key }) => key.effect),
      ['claim.label', 'order.reopen', 'order.head'],
    );
    assert.deepStrictEqual(list.at(-1)?.effect, {
      kind: 'comment',
      repo: 'alice/brewery',
      issue: 40,
      body: `Batch \`web-7-2\` claimed the pull request acme/web#7 again, at its head ${APPROVED_HEAD}. Its batches brew here, and stop when the head moves.`,
    });
  });

  it('names the head of the batch that reopens it, not the head the earlier batch approved', () => {
    const batch = again({ claimedPullRequest: { url, ...claimOrigin(MOVED_HEAD) } });
    const comment = claimEffectsDue(batch, alice, () => 'open').find(
      ({ key }) => key.effect === 'order.head',
    )?.effect;
    const body = comment?.kind === 'comment' ? comment.body : '';
    assert.ok(body.includes(MOVED_HEAD), body);
    assert.ok(!body.includes(APPROVED_HEAD), body);
  });

  it('opens its own when the earlier one is gone, which names the head itself', () => {
    assert.deepStrictEqual(names(again({ order: { earlier: { issue: 40, gone: true } } })), [
      'claim.label',
      'order.reopen',
      'order.issue',
    ]);
  });

  it('says nothing of a head on the issue a claimed issue reopens', () => {
    const { claimedPullRequest: _, ...issue } = again();
    assert.ok(!names(issue).includes('order.head'), names(issue).join());
    assert.ok(names(issue).includes('order.reopen'), names(issue).join());
  });
});

describe('foedrum pr without the recipe that reviews a pull request', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const config = BreweryConfig.parse(
    breweryConfig({
      brewery: 'acme/brewery',
      repositories: {
        'acme/web': repositoryConfig({ alias: 'web', intake: { labels: ['foedrum'] } }),
      },
    }),
  );
  const run = (recipes: ReturnType<typeof fakeRecipes>, brewery = config) => {
    const github = fakeGitHub();
    const read: number[] = [];
    const result = runCli(
      ['pr', 'web#7'],
      storeCliContext(store, recipes, {
        config: () => brewery,
        claims: () => github.host,
        pullRequests: () => ({
          read: async (_repo, number) => {
            read.push(number);
            return pullRequestFacts(APPROVED_HEAD);
          },
        }),
      }),
    );
    return { github, read, result };
  };
  const pint = fakeRecipe({ steps: ['plan'] });

  it('refuses, naming guest-tasting, before it reads or claims or records anything', async () => {
    const before = store.lastEventId();
    const { github, read, result } = run(fakeRecipes({ pint }));
    assert.deepStrictEqual(await result, {
      exitCode: 1,
      stdout: '',
      stderr:
        'foedrum pr: the Brewery has no recipe guest-tasting, which reviews a pull request: acme/web#7 is not claimed\n',
    });
    assert.deepStrictEqual(read, []);
    assert.equal(github.refs.size, 0);
    assert.equal(store.lastEventId(), before);
  });

  it('foedrum pr routes a pull request to pullRequestRecipe, and names it when the Brewery has none', async () => {
    const brewery = { ...config, pullRequestRecipe: 'house-guest' };
    const without = await run(fakeRecipes({ pint, 'guest-tasting': pint }), brewery).result;
    assert.equal(without.exitCode, 1, without.stdout);
    assert.match(without.stderr, /^foedrum pr: the Brewery has no recipe house-guest\b/);
    const { github, result } = run(fakeRecipes({ pint, 'house-guest': pint }), brewery);
    const claimed = await result;
    assert.equal(claimed.exitCode, 0, claimed.stderr);
    assert.deepStrictEqual([...github.refs.keys()], ['acme/web#7']);
  });

  it('leaves foedrum order of an issue alone, which needs no such recipe', async () => {
    const github = fakeGitHub();
    const result = await runCli(
      ['order', 'web#8'],
      storeCliContext(store, fakeRecipes({ pint }), {
        config: () => config,
        claims: () => github.host,
      }),
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual([...github.refs.keys()], ['acme/web#8']);
  });

  it('orders the pull request once the Brewery has the recipe', async () => {
    const { github, read, result } = run(fakeRecipes({ pint, 'guest-tasting': pint }));
    assert.equal((await result).exitCode, 0);
    assert.deepStrictEqual(read, [7]);
    assert.deepStrictEqual([...github.refs.keys()], ['acme/web#7']);
  });
});
