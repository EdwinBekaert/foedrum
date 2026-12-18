// `foedrum pr --head <sha>` takes the full sha a pull request page or `git rev-parse` gives, in either
// case, and refuses a short one: a prefix of seven characters can be ground to match a pushed commit,
// so it would not show that the head is the one the person looked at. In-memory store; no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { APPROVED_HEAD, claimOrigin, pullRequestFacts } from '../helpers/pull-request-claim.ts';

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

describe('foedrum pr --head', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const run = (argv: string[]) => {
    const github = fakeGitHub();
    return runCli(
      argv,
      storeCliContext(store, recipes, {
        config: () => config,
        claims: () => github.host,
        pullRequests: () => ({ read: async () => pullRequestFacts(APPROVED_HEAD) }),
      }),
    );
  };

  it('takes the sha in upper case as the head it names, recording the head as GitHub writes it', async () => {
    const result = await run(['pr', 'web#7', '--head', APPROVED_HEAD.toUpperCase()]);
    assert.equal(result.exitCode, 0, result.stderr);
    const event = store.eventsAfter(0).at(-1)?.event;
    assert.deepStrictEqual(
      event?.type === 'batch.ordered' && event.claimedPullRequest,
      claimOrigin(APPROVED_HEAD),
    );
  });

  it('refuses a short sha as a mistake of the command line, ordering nothing', async () => {
    const before = store.lastEventId();
    const result = await run(['pr', 'web#7', '--head', APPROVED_HEAD.slice(0, 7)]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^foedrum pr: invalid .*head.*full commit sha/);
    assert.equal(store.lastEventId(), before);
  });
});
