// `foedrum pr <alias>#<n> [--head <sha>]` through runCli: it reads the pull request, claims it with
// the issue-claim ref as `foedrum order` claims an issue, and orders it with the head, base and
// author it had, recorded on batch.ordered. An in-memory store, a fake claim host and a fake
// pull request read; no network.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  APPROVED_HEAD,
  claimOrigin,
  type FactsWithBranch,
  MOVED_HEAD,
  pullRequestFacts,
} from '../helpers/pull-request-claim.ts';

const cwd = join(sep, 'work', 'brewery');
const t0 = new Date('2026-10-15T12:00:00.000Z');
const iso = (minutes: number): string => new Date(t0.getTime() + minutes * 60_000).toISOString();
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'] }),
  'guest-tasting': fakeRecipe({ steps: ['plan'] }),
});
const HEAD = APPROVED_HEAD;
const MOVED = MOVED_HEAD;
const ordered = 'ordered: to be routed by 2026-10-15 13:00 UTC';

/** Pull request 7 of acme/web as GitHub says it stands: open, by bob, into main. */
const open = pullRequestFacts(HEAD);

describe('foedrum pr: claim a pull request and order it', () => {
  let store: EventStore;
  let github: FakeGitHub;
  /** The pull requests the fake code host answers, by `<repo>#<n>`; any other is its 404. */
  let pulls: Map<string, FactsWithBranch>;
  /** Each read of a pull request, as `<repo>#<n>`. */
  let read: string[];
  const config = BreweryConfig.parse(
    breweryConfig({
      brewery: 'acme/brewery',
      repositories: {
        'acme/web': repositoryConfig({ alias: 'web', intake: { labels: ['foedrum'] } }),
      },
    }),
  );
  const record = (brewery: string, issue: number): string =>
    JSON.stringify({ brewery, issue, claimedAt: iso(-60) });

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    github = fakeGitHub();
    pulls = new Map([['acme/web#7', open]]);
    read = [];
  });
  afterEach(() => store.close());

  const context = (overrides: Partial<CliContext> = {}): CliContext => ({
    cwd,
    gatherDoctorFacts: async () => linux(),
    openStore: () => assert.fail('pr opens the store for writing'),
    openWritableStore: () => ({ ...store, close: () => {} }),
    recipes: () => recipes,
    brewers: () => assert.fail('no brewer files to read'),
    lenses: () => assert.fail('no lens files to read'),
    user: () => 'ada',
    surface: 'terminal',
    now: () => t0,
    zone: () => 'UTC',
    readKeptBranches: async () => assert.fail('no kept branch to read'),
    resolveRewindCommits: async () => assert.fail('no commit to resolve'),
    config: () => config,
    claims: (given) => {
      assert.equal(given, config);
      return github.host;
    },
    pullRequests: (given) => {
      assert.equal(given, config);
      return {
        read: async (repo, number) => {
          read.push(`${repo}#${number}`);
          const found = pulls.get(`${repo}#${number}`);
          if (found === undefined) throw new Error(`GitHub answered 404 for ${repo}#${number}`);
          return found;
        },
      };
    },
    queue: () => assert.fail('no queue to read'),
    serve: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    brew: async () => assert.fail('no brew here'),
    watch: async () => assert.fail('no watch here'),
    resume: async () => assert.fail('no session to resume'),
    applyEffects: async () => [],
    driverRuns: () => true,
    setupProblems: async () => [],
    init: async () => assert.fail('no init here'),
    version: () => assert.fail('no version here'),
    env: {},
    ...overrides,
  });
  const run = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
    runCli(argv, context(overrides));
  const lastId = () => store.lastEventId();
  const last = (): Event | undefined => store.eventsAfter(0).at(-1)?.event;
  const ok = (stdout: string): CliResult => ({ exitCode: 0, stdout, stderr: '' });
  const refused = (reason: string): CliResult => ({
    exitCode: 1,
    stdout: '',
    stderr: `foedrum pr: ${reason}\n`,
  });
  /** A refusal of pr whose one line matches `reason`, which the order's own refusals do not fix. */
  const refusedWith = (result: CliResult, ...reasons: RegExp[]): void => {
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^foedrum pr: [^\n]+\n$/);
    for (const reason of reasons) assert.match(result.stderr, reason);
  };
  const reached = (): number => [...github.calls.values()].reduce((sum, n) => sum + n, 0);
  /** What a refused pr leaves behind: no event, no claim ref and no call to the claim host. */
  const leftNothing = (before: number): void => {
    assert.equal(lastId(), before);
    assert.equal(github.refs.size, 0);
    assert.equal(reached(), 0);
  };

  it('claims an open pull request and orders it as <alias>-<n>, recording its head, base and author, who ordered it and from where', async () => {
    assert.deepStrictEqual(await run(['pr', 'web#7']), ok(`web#7 ${ordered}\n`));
    assert.deepStrictEqual(
      last(),
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy: iso(60),
        at: t0.toISOString(),
        by: 'ada',
        via: 'terminal',
        claimedPullRequest: claimOrigin(HEAD),
      }),
    );
    assert.deepStrictEqual(read, ['acme/web#7']);
  });

  it('claims it with the issue-claim ref of its number, whose record names the Brewery and says when', async () => {
    await run(['pr', 'web#7']);
    assert.deepStrictEqual([...github.refs.keys()], ['acme/web#7']);
    assert.deepStrictEqual(JSON.parse(github.refs.get('acme/web#7') ?? 'null'), {
      brewery: 'acme/brewery',
      issue: 7,
      claimedAt: t0.toISOString(),
    });
  });

  it('orders a pull request whose claim is its own already', async () => {
    github.setRef('acme/web', 7, record('acme/brewery', 7));
    assert.deepStrictEqual(await run(['pr', 'web#7']), ok(`web#7 ${ordered}\n`));
  });

  it('records the head it was given with --head when that is the head of the pull request', async () => {
    assert.deepStrictEqual(await run(['pr', 'web#7', '--head', HEAD]), ok(`web#7 ${ordered}\n`));
    const event = last();
    assert.deepStrictEqual(
      event?.type === 'batch.ordered' && event.claimedPullRequest,
      claimOrigin(HEAD),
    );
  });

  it('refuses --head with another sha, naming both, before it claims or records anything', async () => {
    const before = lastId();
    refusedWith(await run(['pr', 'web#7', '--head', MOVED]), new RegExp(HEAD), new RegExp(MOVED));
    leftNothing(before);
  });

  it('refuses a pull request another Brewery holds, naming it, and appends nothing', async () => {
    const before = lastId();
    github.setRef('acme/web', 7, record('other/brewery', 7));
    assert.deepStrictEqual(
      await run(['pr', 'web#7']),
      refused('acme/web#7 is claimed by other/brewery'),
    );
    github.setRef('acme/web', 7, 'not a record');
    assert.deepStrictEqual(
      await run(['pr', 'web#7']),
      refused('acme/web#7 is claimed by a ref whose record cannot be read'),
    );
    assert.equal(lastId(), before);
    assert.equal(github.refs.get('acme/web#7'), 'not a record');
  });

  for (const state of ['merged', 'closed'] as const) {
    it(`refuses a pull request that is ${state}, claiming nothing`, async () => {
      const before = lastId();
      pulls.set('acme/web#7', { ...open, state });
      refusedWith(await run(['pr', 'web#7']), /acme\/web#7/, new RegExp(state));
      leftNothing(before);
    });
  }

  it('refuses with the cause when GitHub gives no pull request of that number, claiming nothing', async () => {
    const before = lastId();
    refusedWith(await run(['pr', 'web#8']), /acme\/web#8/, /GitHub answered 404/);
    leftNothing(before);
  });

  it('refuses a number without an alias, which names no target repository, before it reads anything', async () => {
    const before = lastId();
    refusedWith(await run(['pr', '#7']), /<alias>#<n>/);
    assert.deepStrictEqual(read, []);
    leftNothing(before);
  });

  it('refuses an alias foedrum.jsonc does not name, before it reads anything', async () => {
    assert.deepStrictEqual(
      await run(['pr', 'www#7']),
      refused('foedrum.jsonc names no repository with the alias www'),
    );
    assert.deepStrictEqual(read, []);
  });

  it("refuses with each problem of the Brewery's files before it reads or claims anything", async () => {
    const before = lastId();
    const problems = [
      'models.jsonc: not valid JSON',
      'foedrum.jsonc: list the GitHub users who may order work under "users"',
    ];
    assert.deepStrictEqual(await run(['pr', 'web#7'], { setupProblems: async () => problems }), {
      exitCode: 1,
      stdout: '',
      stderr: problems.map((problem) => `foedrum pr: ${problem}\n`).join(''),
    });
    assert.deepStrictEqual(read, []);
    leftNothing(before);
  });

  it('fails with one line when the claim host fails, appending nothing', async () => {
    const before = lastId();
    const down = {
      ...github.host,
      create: async () => {
        throw new Error('gh: HTTP 502');
      },
    };
    assert.deepStrictEqual(
      await run(['pr', 'web#7'], { claims: () => down }),
      refused('gh: HTTP 502'),
    );
    assert.equal(lastId(), before);
  });

  describe('a pull request a Brewery batch opened', () => {
    const url = 'https://github.com/acme/web/pull/7';
    /** A batch of the Brewery on tap with the pull request at `opened`. */
    const onTapWith = (opened: string): void =>
      store.withTransaction((tx) => {
        const order = { issue: 3, repo: 'acme/web' };
        tx.append(eventBuilders['batch.ordered']({ batchId: 'web-3', order, routeBy: iso(60) }));
        tx.append(eventBuilders['batch.on_tap']({ batchId: 'web-3', pullRequests: [opened] }));
      });
    /** That pr refused web#7, naming it and the batch, and claimed and recorded nothing. */
    const refusesAsBrewed = async (batchId: string): Promise<void> => {
      const before = lastId();
      refusedWith(await run(['pr', 'web#7']), /acme\/web#7/, new RegExp(batchId));
      leftNothing(before);
    };

    it('is refused when a batch of the store is on tap with it', async () => {
      onTapWith(url);
      await refusesAsBrewed('web-3');
    });

    it('is refused when the store holds its URL in another case than foedrum.jsonc writes the repository', async () => {
      onTapWith('https://github.com/Acme/Web/pull/7');
      await refusesAsBrewed('web-3');
    });

    it('is refused when the ledger of a batch of a Brewery issue opened it, though that batch is not on tap', async () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['batch.ordered']({
            batchId: 'foedrum-90',
            order: { issue: 90 },
            routeBy: iso(60),
          }),
        );
        tx.append(
          eventBuilders['effect.applied']({
            key: effectKey.encode({ batchId: 'foedrum-90', effect: 'pull_request' }),
            result: url,
          }),
        );
        tx.append(
          eventBuilders['batch.cancelled']({
            at: iso(0),
            batchId: 'foedrum-90',
            by: 'ada',
            via: 'terminal',
          }),
        );
      });
      await refusesAsBrewed('foedrum-90');
    });

    it('is refused by its head branch when the store holds no batch of it', async () => {
      pulls.set('acme/web#7', { ...open, branch: 'foedrum/acme.brewery/web-3/acme.web' });
      await refusesAsBrewed('web-3');
    });

    it('is not one from a branch that only starts with the word foedrum: regression test', async () => {
      pulls.set('acme/web#7', { ...open, branch: 'foedrum-docs/typo' });
      assert.deepStrictEqual(await run(['pr', 'web#7']), ok(`web#7 ${ordered}\n`));
    });

    it('is not one whose number a batch opened in another repository: regression test', async () => {
      onTapWith('https://github.com/acme/api/pull/7');
      assert.deepStrictEqual(await run(['pr', 'web#7']), ok(`web#7 ${ordered}\n`));
    });
  });

  describe('a pull request with earlier batches', () => {
    // web-7 was cancelled and its claim released; web-9 brews.
    beforeEach(() => {
      const log = createCommandLog({ store, recipes });
      const issue = (command: Parameters<typeof log.issue>[0]) =>
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      for (const number of [7, 9]) {
        issue({
          kind: 'order',
          batchId: `web-${number}`,
          order: { issue: number, repo: 'acme/web' },
        });
      }
      issue({ kind: 'cancel', batchId: 'web-7', by: 'octocat', via: 'comment' });
      for (const effect of ['release.label', 'release.comment', 'release.intake', 'release.ref']) {
        const key = effectKey.encode({ batchId: 'web-7', effect });
        issue({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: null }) });
      }
      issue({ kind: 'route', batchId: 'web-9', recipe: 'pint', reason: 'label', source: 'label' });
      pulls.set('acme/web#9', open);
    });

    it('orders a pull request again as <alias>-<n>-<k>, with the head it has now', async () => {
      pulls.set('acme/web#7', { ...open, head: MOVED });
      assert.deepStrictEqual(await run(['pr', 'web#7']), ok(`web#7 ${ordered}\n`));
      const event = last();
      assert.deepStrictEqual(
        event?.type === 'batch.ordered' && [event.batchId, event.claimedPullRequest],
        ['web-7-2', claimOrigin(MOVED)],
      );
    });

    it('refuses a pull request whose batch brews, claiming nothing', async () => {
      const before = lastId();
      assert.deepStrictEqual(await run(['pr', 'web#9']), refused('acme/web#9 is still brewing'));
      assert.equal(lastId(), before);
      assert.equal(github.refs.size, 0);
      assert.equal(reached(), 0);
    });
  });

  describe('a pull request whose batch is on tap with the pull request still open', () => {
    // web-7 was claimed at HEAD, its Brewery issue 40 opened, and its review is on tap: the claim is
    // released then, whatever the pull request is, so the author's next head can be ordered.
    const release = ['release.label', 'release.order_comment', 'release.order', 'release.ref'];
    let log: ReturnType<typeof createCommandLog>;
    const applied = (effect: string, result: unknown = null): void => {
      const key = effectKey.encode({ batchId: 'web-7', effect });
      assert.equal(
        log.issue({ kind: 'record', event: eventBuilders['effect.applied']({ key, result }) }, t0)
          .kind,
        'accepted',
      );
    };

    beforeEach(() => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['batch.ordered']({
            batchId: 'web-7',
            order: { issue: 7, repo: 'acme/web' },
            routeBy: iso(60),
            claimedPullRequest: claimOrigin(HEAD),
          }),
        );
        tx.append(recipeChosenBy.label({ batchId: 'web-7', recipe: 'guest-tasting', reason: 'r' }));
        tx.append(eventBuilders['step.scheduled']({ batchId: 'web-7', stepId: 'plan' }));
        tx.append(eventBuilders['step.started']({ batchId: 'web-7', stepId: 'plan' }));
        tx.append(eventBuilders['step.finished']({ batchId: 'web-7', stepId: 'plan' }));
        tx.append(eventBuilders['batch.on_tap']({ batchId: 'web-7', pullRequests: [] }));
      });
      log = createCommandLog({ store, recipes });
      assert.equal(log.state().batches.get('web-7')?.lane.kind, 'on_tap');
      applied('claim.label');
      applied('order.issue', 40);
      pulls.set('acme/web#7', { ...open, head: MOVED });
    });

    it('refuses while the release of its claim is still due, claiming nothing', async () => {
      const before = lastId();
      refusedWith(await run(['pr', 'web#7']), /release of the claim/, /still due/);
      leftNothing(before);
    });

    it('refuses until the last effect of the release, the claim ref, is applied', async () => {
      for (const effect of release.slice(0, -1)) applied(effect);
      const before = lastId();
      refusedWith(await run(['pr', 'web#7']), /release of the claim/, /still due/);
      leftNothing(before);
    });

    it('orders it again as <alias>-<n>-<k> at the head it has now once the release is applied', async () => {
      for (const effect of release) applied(effect);
      assert.deepStrictEqual(await run(['pr', 'web#7']), ok(`web#7 ${ordered}\n`));
      const event = last();
      assert.deepStrictEqual(
        event?.type === 'batch.ordered' && [event.batchId, event.claimedPullRequest],
        ['web-7-2', claimOrigin(MOVED)],
      );
      assert.deepStrictEqual([...github.refs.keys()], ['acme/web#7']);
    });
  });
});
