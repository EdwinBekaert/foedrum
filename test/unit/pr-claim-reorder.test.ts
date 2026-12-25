// A claimed pull request ordered again by anything but `foedrum pr` would brew with no head a person
// approved, so `order` and `recipe` refuse it, by its Brewery issue or its alias, while `foedrum pr`
// and an issue's own order again still go through. In-memory store; no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { APPROVED_HEAD, claimOrigin, pullRequestFacts } from '../helpers/pull-request-claim.ts';

const t0 = new Date('2026-11-10T12:00:00.000Z');
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan'] }),
  'guest-tasting': fakeRecipe({ steps: ['plan'] }),
});
const config = BreweryConfig.parse(
  breweryConfig({
    brewery: 'acme/brewery',
    repositories: {
      'acme/web': repositoryConfig({ alias: 'web', intake: { labels: ['foedrum'] } }),
    },
  }),
);

describe('a claimed pull request ordered again without foedrum pr', () => {
  let store: EventStore;
  let github: FakeGitHub;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    github = fakeGitHub();
  });
  afterEach(() => store.close());

  /**
   * `kind` is how web-7 was first ordered: claimed as a pull request at the approved head, or as an
   * issue. Its Brewery issue is #40, and its cancel and release were all applied.
   */
  const cancelledAs = (kind: 'pull request' | 'issue') => {
    const log = createCommandLog({ store, recipes });
    const issue = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    issue({
      kind: 'order_again',
      batchId: 'web-7',
      order: { issue: 7, repo: 'acme/web' },
      by: 'ada',
      via: 'terminal',
      ...(kind === 'pull request' ? { claimedPullRequest: claimOrigin(APPROVED_HEAD) } : {}),
    });
    issue({ kind: 'cancel', batchId: 'web-7', by: 'ada', via: 'terminal' });
    // A claimed pull request's release writes no comment on the pull request.
    const effects = {
      'order.issue': 40,
      'release.label': null,
      ...(kind === 'issue' ? { 'release.comment': null } : {}),
      'release.intake': null,
      'release.order_comment': 'done',
      'release.order': 'done',
      'release.ref': null,
    };
    for (const [effect, result] of Object.entries(effects)) {
      const key = effectKey.encode({ batchId: 'web-7', effect });
      issue({ kind: 'record', event: eventBuilders['effect.applied']({ key, result }) });
    }
  };

  const run = (argv: string[]) =>
    runCli(
      argv,
      storeCliContext(store, recipes, {
        config: () => config,
        claims: () => github.host,
        pullRequests: () => ({ read: async () => pullRequestFacts(APPROVED_HEAD) }),
      }),
    );
  const refusal = (command: string, name: string) => ({
    exitCode: 1,
    stdout: '',
    stderr: `foedrum ${command}: ${name} is a claimed pull request; foedrum pr web#7 orders it again at the head you approve\n`,
  });

  it('is refused by order and recipe, by its Brewery issue and by its alias, claiming and ordering nothing', async () => {
    cancelledAs('pull request');
    const before = store.lastEventId();
    for (const [argv, command] of [
      [['order', '#40'], 'order'],
      [['order', 'web#7'], 'order'],
      [['recipe', '#40', 'pint', 'why'], 'recipe'],
    ] as const) {
      const result = await run([...argv]);
      assert.deepStrictEqual(result, refusal(command, 'web#7'), argv.join(' '));
    }
    assert.equal(store.lastEventId(), before);
    assert.equal(github.refs.size, 0);
  });

  it('is refused by order and recipe before any batch claimed it, claiming and ordering nothing', async () => {
    github.issue('acme/web', 7).pullRequest = true;
    const before = store.lastEventId();
    for (const [argv, command] of [
      [['order', 'web#7'], 'order'],
      [['recipe', 'web#7', 'pint', 'why'], 'recipe'],
    ] as const) {
      const stderr = `foedrum ${command}: web#7 is a pull request; foedrum pr web#7 orders a guest tasting of it\n`;
      assert.deepStrictEqual(await run([...argv]), { exitCode: 1, stdout: '', stderr });
    }
    assert.equal(store.lastEventId(), before);
    assert.equal(github.refs.size, 0);
  });

  it('is ordered again by foedrum pr, at the head the person approves now', async () => {
    cancelledAs('pull request');
    assert.equal((await run(['pr', 'web#7'])).exitCode, 0);
    const event = store.eventsAfter(0).at(-1)?.event;
    assert.deepStrictEqual(
      event?.type === 'batch.ordered' && [event.batchId, event.claimedPullRequest],
      ['web-7-2', claimOrigin(APPROVED_HEAD)],
    );
  });

  it('leaves an issue of the same repository ordered again by its Brewery issue, as before', async () => {
    cancelledAs('issue');
    assert.equal((await run(['order', '#40'])).exitCode, 0);
    const event = store.eventsAfter(0).at(-1)?.event;
    assert.deepStrictEqual(event?.type === 'batch.ordered' && event.batchId, 'web-7-2');
  });
});
