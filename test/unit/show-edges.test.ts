// `foedrum show` through runCli, with gh answering from a fake GitHub API and the event log in
// memory: what a full checkout would not reach. No process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliContext, runCli } from '../../src/cli/run.ts';
import { readBreweryConfig } from '../../src/cli/serve-config.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubShowReads } from '../../src/github/show.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { repositoryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { type FakeGitHubApiOptions, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakePull } from '../helpers/fake-pull.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { openedOnTap, scheduled } from '../helpers/open-pull-request.ts';
import { config, root } from '../helpers/serve-brewery.ts';

const linkOf = (repo: string, number: number): RegExp =>
  new RegExp(`https://github\\.com/${repo}/pull/${number}(?!\\d)`, 'gi');

describe('foedrum show: the edges', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  /** A fake GitHub, and `foedrum <argv>` over it in a Brewery with these `repositories`. */
  const onGitHub = (
    options: Partial<FakeGitHubApiOptions> = {},
    repositories: readonly string[] = ['acme/api'],
  ) => {
    const api = fakeGitHubApi({ login: 'ann', issues: {}, ...options });
    const brewery = readBreweryConfig(
      config({
        repositories: Object.fromEntries(
          repositories.map((repo, at) => [repo, repositoryConfig({ alias: `r${at}` })]),
        ),
      }),
      root,
    );
    const context = (overrides: Partial<CliContext> = {}) =>
      storeCliContext(store, fakeRecipes({}), {
        config: () => brewery,
        showReads: () => {
          const client = createGitHubClient({ exec: ghOver(api.fetch).exec });
          return githubShowReads(createGitHubReads(client), client);
        },
        ...overrides,
      });
    const run = (...argv: string[]) => runCli(argv, context());
    return { api, run, context };
  };

  it('refuses --diff without a number before it reads GitHub', async () => {
    const { api, run } = onGitHub();

    const { exitCode, stderr } = await run('show', '--diff');

    assert.equal(exitCode, 1);
    assert.match(stderr, /--diff .* number/);
    assert.deepEqual(api.requests, []);
  });

  it('says that nothing reaches GitHub in a context without the reads', async () => {
    const { context } = onGitHub();

    const { showReads, ...without } = context();
    assert.ok(showReads);

    const { exitCode, stderr } = await runCli(['show'], without);

    assert.equal(exitCode, 1);
    assert.match(stderr, /nothing here reaches GitHub/);
  });

  it("lists the pull requests of the Brewery's own repository, once when it is named twice", async () => {
    const { api, run } = onGitHub({}, ['acme/brewery']);
    api.pulls.push(fakePull('acme/brewery', 4));

    const { stdout } = await run('show');

    assert.equal([...stdout.matchAll(linkOf('acme/brewery', 4))].length, 1);
  });

  it('names the review of a deleted account as one', async () => {
    const { api, run } = onGitHub({
      instead: (_method, url) =>
        url.pathname.endsWith('/reviews')
          ? { status: 200, body: [{ id: 1, user: null, state: 'APPROVED' }] }
          : undefined,
    });
    api.pulls.push(fakePull('acme/api', 7));

    const { stdout } = await run('show', 'r0#7');

    assert.match(stdout, /- a deleted account: approved$/m);
  });

  it('says so when GitHub lists fewer files than the pull request changes', async () => {
    const { api, run } = onGitHub({
      instead: (_method, url) =>
        url.pathname.endsWith('/files')
          ? { status: 200, body: [{ filename: 'src/a.ts' }] }
          : undefined,
    });
    const files = [{ filename: 'src/a.ts' }, { filename: 'src/b.ts' }];
    api.pulls.push(fakePull('acme/api', 7, { files }));

    const { stdout } = await run('show', 'r0#7');

    assert.match(stdout, /lists only 1 of the 2 changed files/);
  });

  const brewing: [string, () => Event[]][] = [
    [
      'that opened another number',
      () => [
        ...openedOnTap(),
        scheduled('b1', 'plan', 2),
        eventBuilders['step.started']({ batchId: 'b1', stepId: 'plan', attempt: 2 }),
      ],
    ],
    [
      'that claimed another number',
      () => [
        eventBuilders['batch.ordered']({
          batchId: 'api-12-1',
          order: { issue: 12, repo: 'acme/api' },
          claimedPullRequest: { head: 'a'.repeat(40), base: 'main', author: 'zed' },
        }),
        recipeChosenBy.label({ batchId: 'api-12-1', recipe: 'guest-tasting', reason: 'label' }),
        scheduled('api-12-1', 'taste', 1),
        eventBuilders['step.started']({ batchId: 'api-12-1', stepId: 'taste', attempt: 1 }),
      ],
    ],
  ];
  for (const [what, events] of brewing) {
    it(`lists a pull request beside a brewing batch ${what} of its repository`, async () => {
      append(store, events());
      const { api, run } = onGitHub();
      api.pulls.push(fakePull('acme/api', 13));

      const { stdout } = await run('show');

      assert.match(stdout, linkOf('acme/api', 13));
    });
  }
});
