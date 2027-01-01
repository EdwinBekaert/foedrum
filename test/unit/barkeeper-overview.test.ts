// `foedrum barkeeper --json`: one overview for the side view, read from the event log, and the
// held tickets from GitHub. Through runCli on a store in memory and a fake GitHub: no process
// starts.

import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { after, describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { readHeldTickets } from '../../src/cli/overview.ts';
import { type CliContext, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import type { TargetTracker } from '../../src/engine/intake.ts';
import type { Blocker, TargetIssue } from '../../src/engine/issue-claims.ts';
import { bodyOf } from '../../src/engine/plan-issues.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubTargetTracker } from '../../src/github/tracker.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { PlannedSubOrder } from '../../src/schemas/plan.ts';
import {
  AUTH,
  agentBrewery,
  answered,
  type BreweryParts,
  commandOn,
  keyedAgent,
  machine,
  type Ran,
  resolve,
} from '../helpers/agent-checks.ts';
import { append, BARKEEPER, eventsOf } from '../helpers/barkeeper.ts';
import { failedStop, stopRecipes } from '../helpers/barkeeper-stops.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import {
  barkeeperDecidedEvent,
  eventBuilders,
  recipeChosenBy,
  rightGrantedEvent,
  rightRevokedEvent,
} from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { type FakeApiIssue, fakeGitHubApi, type Instead } from '../helpers/fake-github-api.ts';
import { learnedBatch } from '../helpers/learned-batch.ts';
import { fixPullRequest, openedOnTap } from '../helpers/open-pull-request.ts';
import { endedAs } from '../helpers/pull-request-ledger.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { plannedOrder } from '../helpers/stocktake-walk.ts';

const older = '2026-10-13T12:00:00.000Z';
const middle = '2026-10-13T18:00:00.000Z';
const newer = '2026-10-14T12:00:00.000Z';

interface Overview {
  waits: unknown[];
  decided: unknown[];
  brewing: unknown[];
  pullRequests: unknown[];
  rights: unknown[];
  heldUnread?: string;
}

const storeOf = (events: readonly Event[]): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, events);
  return store;
};

/** What `foedrum barkeeper --json` prints over `store`. */
const overview = async (
  store: EventStore,
  overrides: Partial<CliContext> = {},
): Promise<Overview> => {
  const result = await runCli(
    ['barkeeper', '--json'],
    storeCliContext(store, stopRecipes, overrides),
  );
  assert.equal(result.exitCode, 0, result.stderr);
  return JSON.parse(result.stdout) as Overview;
};

const counts = ({ waits, decided, brewing, pullRequests, rights }: Overview) =>
  [waits, decided, brewing, pullRequests, rights].map(({ length }) => length);

const BREWERY = 'acme/brewery';
const issueLink = (number: number, repo = BREWERY) => `https://github.com/${repo}/issues/${number}`;

/** An open Brewery issue labelled needs-refinement, unless `more` says otherwise. */
const held = (number: number, more: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
  number,
  title: `Ticket ${number}`,
  labels: ['needs-refinement'],
  author: 'ada',
  ...more,
});

/** The context of a Brewery whose issues are `issues` on a fake GitHub. */
const onGitHub = (
  issues: FakeApiIssue[],
  instead?: (method: string, url: URL) => Instead | undefined,
): Partial<CliContext> => {
  const github = fakeGitHubApi({
    login: 'ada',
    issues: { [BREWERY]: issues },
    ...(instead === undefined ? {} : { instead }),
  });
  const reads = createGitHubReads(createGitHubClient({ exec: ghOver(github.fetch).exec }));
  return {
    config: () =>
      BreweryConfig.parse(breweryConfig({ brewery: BREWERY, users: ['ada'], repositories: {} })),
    queue: () => ({ tracker: githubTargetTracker(reads), login: async () => 'ada' }),
  };
};

/** A held ticket as the overview lists it under `waits`. */
interface Held {
  number: number;
  title: string;
  url: string;
  notReady?: string;
  blockedBy?: { number: number; url: string }[];
}

/** The held tickets among what waits: a Stuck batch has no title. */
const heldOf = ({ waits }: Overview): Held[] =>
  (waits as (Held | { batch: string })[]).filter((each): each is Held => 'title' in each);

/** The body the plan files a sub-order's issue with when it is not ready because of `refinement`. */
const notReadyBody = (refinement: string): string => {
  const ordered = eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 } });
  const batch = fold([ordered]).batches.get('7-1');
  assert.ok(batch !== undefined);
  const entry = PlannedSubOrder.parse(plannedOrder('api', { ready: false, refinement }));
  return bodyOf(batch, 7, 'plan', entry, 0);
};

const blockersOf = ({ blockedBy }: Held) => blockedBy?.map(({ number, url }) => ({ number, url }));

describe('foedrum barkeeper --json', () => {
  it('the overview lists what waits, what was decided and the rights', async () => {
    const store = storeOf([
      ...failedStop(),
      rightGrantedEvent({ kind: 'retry', by: 'bea', at: older }),
      rightGrantedEvent({ kind: 'skip', by: 'bea', at: older }),
      rightRevokedEvent({ kind: 'skip', by: 'bea', at: newer }),
      // Neither the log's order nor its reverse is the order by when, the newest first.
      barkeeperDecidedEvent({ command: 'pause', reason: 'the base is red', at: older }),
      barkeeperDecidedEvent({ command: 'continue', reason: 'the fix is in', at: newer }),
      barkeeperDecidedEvent({ command: 'retry', reason: 'a runner fell over', at: middle }),
    ]);
    const count = eventsOf(store).length;

    const found = await overview(store, { surface: BARKEEPER });

    assert.deepEqual(counts(found), [1, 3, 0, 0, 1]);
    assert.partialDeepStrictEqual(found, {
      waits: [
        {
          batch: 'b1',
          stop: 'attempts_exhausted',
          options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        },
      ],
      decided: [
        { command: 'continue', reason: 'the fix is in', by: 'ada', at: newer },
        { command: 'retry', reason: 'a runner fell over', by: 'ada', at: middle },
        { command: 'pause', reason: 'the base is red', by: 'ada', at: older },
      ],
      rights: [{ kind: 'retry', by: 'bea', since: older }],
    });
    assert.equal(eventsOf(store).length, count);
    // The engineer's terminal reads the same.
    assert.deepEqual(await overview(store), found);
  });

  it('lists what is brewing and the open pull requests', async () => {
    const merged = 'https://github.com/acme/api/pull/13';
    const brewing = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    const store = storeOf([
      ...openedOnTap(),
      ...openedOnTap('b2', 'ale', 'a'.repeat(40), merged),
      eventBuilders['pull_request.ended']({ batchId: 'b2', pullRequest: merged, state: 'merged' }),
      eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 } }),
      recipeChosenBy.label({ batchId: '7-1', recipe: 'asks', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...brewing, deadlineAt: newer }),
      eventBuilders['step.started']({ ...brewing, at: older }),
    ]);

    const found = await overview(store);

    assert.deepEqual([found.brewing.length, found.pullRequests.length], [1, 1]);
    assert.partialDeepStrictEqual(found, {
      brewing: [{ batch: '7-1' }],
      pullRequests: [{ batch: 'b1', url: fixPullRequest }],
    });
  });

  it('lists each pull request a learning batch opened while it is open, and none that ended', async () => {
    const web = 'https://github.com/acme/web/pull/3';
    const api = 'https://github.com/acme/api/pull/8';
    const lib = 'https://github.com/acme/lib/pull/2';
    const own = 'https://github.com/acme/brewery/pull/4';
    const store = storeOf([
      ...learnedBatch('7-1', 7, [web, own, api, lib]),
      endedAs('7-1', web, 'merged', older),
      endedAs('7-1', lib, 'closed', middle),
    ]);

    const found = await overview(store);

    assert.deepEqual(found.pullRequests.map((each) => (each as { url: string }).url).toSorted(), [
      api,
      own,
    ]);
    assert.partialDeepStrictEqual(found, { pullRequests: [{ batch: '7-1' }, { batch: '7-1' }] });
  });

  it('is empty lists for a Brewery with no event store yet', async () => {
    const found = await overview(storeOf([]), { openStore: () => undefined });
    assert.deepEqual(found.waits, []);
    assert.deepEqual(counts(found), [0, 0, 0, 0, 0]);
  });
});

describe('foedrum barkeeper --json, the agents', () => {
  const dirs: { remove: () => void }[] = [];
  after(() => {
    for (const dir of dirs) dir.remove();
  });
  const breweryOf = (parts: BreweryParts = {}): string => {
    const dir = agentBrewery({ runs: [], ...parts });
    dirs.push(dir);
    return dir.path;
  };
  const overviewOn = async (
    brewery: string,
    exec: ExecProcess = machine().exec,
    find?: (name: string) => string | undefined,
  ): Promise<Overview> =>
    JSON.parse(await commandOn(brewery, ['barkeeper', '--json'], exec, find)) as Overview;
  /** The entries of what waits that name `agent`, as text. */
  const naming = ({ waits }: Overview, agent: string): string[] =>
    waits.map((each) => JSON.stringify(each)).filter((each) => each.includes(agent));

  it('says which agent is out and which one runs instead', async () => {
    const brewery = breweryOf({
      models: { claude_sub: { backup: 'claude_api' }, claude_api: keyedAgent() },
    });

    const found = await overviewOn(brewery, machine(AUTH.loggedOut).exec);

    const text = JSON.stringify(found);
    assert.ok(text.includes('claude_sub is out, running on claude_api'), text);
  });

  it('lists an agent with no login under what waits, and no longer once its check says yes', async () => {
    const brewery = breweryOf();

    const out = await overviewOn(brewery, machine(AUTH.loggedOut).exec);
    const back = await overviewOn(brewery);

    assert.match(naming(out, 'claude_sub').join('\n'), /not logged in/);
    assert.deepEqual(naming(back, 'claude_sub'), []);
  });

  it('lists an agent with no program under what waits, and no longer once it is installed', async () => {
    const brewery = breweryOf();
    const without: ExecProcess = async (file, args, options) =>
      basename(file) === 'claude'
        ? answered(null, 'spawn claude ENOENT\n')
        : machine().exec(file, args, options);

    const out = await overviewOn(brewery, without, (name) =>
      name === 'claude' ? undefined : resolve(name),
    );
    const back = await overviewOn(brewery);

    assert.match(naming(out, 'claude_sub').join('\n'), /not installed/);
    assert.deepEqual(naming(back, 'claude_sub'), []);
  });

  it('lists a backup with no login under what waits, though the agent before it serves', async () => {
    const brewery = breweryOf({
      config: { agent: 'claude_api' },
      models: { claude_api: keyedAgent({ backup: 'claude_sub' }) },
    });

    const found = await overviewOn(brewery, machine(AUTH.loggedOut).exec);

    assert.match(naming(found, 'claude_sub').join('\n'), /not logged in/);
  });

  it('lists an agent with a refused key, also once it is tried again, until a step on it got a reply', async () => {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const refused: Ran = { at: hourAgo, refusedKey: true };
    const reply: Ran = { at: new Date().toISOString(), batch: 'b2', outputTokens: 40 };
    // Neither shows that the key serves: an attempt with no reply, and a reply on another agent.
    const silent: Ran = { at: new Date().toISOString(), batch: 'b3' };
    const elsewhere: Ran = { ...reply, batch: 'b4', agent: 'claude_api' };

    const waiting = await overviewOn(breweryOf({ runs: [refused] }));
    const stillWaiting = await overviewOn(breweryOf({ runs: [refused, silent, elsewhere] }));
    const answeredSince = await overviewOn(breweryOf({ runs: [refused, reply] }));

    assert.match(naming(waiting, 'claude_sub').join('\n'), /key/);
    assert.match(naming(stillWaiting, 'claude_sub').join('\n'), /key/);
    assert.deepEqual(naming(answeredSince, 'claude_sub'), []);
  });

  it('lists the agent with a refused key, and not the one that is only out of tokens', async () => {
    const at = new Date().toISOString();
    const brewery = breweryOf({
      models: { codex_sub: keyedAgent() },
      files: {
        'recipes/think.jsonc': recipeText('think', [
          brewerStep('think', 'thinker', { agent: 'codex_sub', model: 'light', effort: 'small' }),
        ]),
        'brewers/thinker.md': brewerText('thinker'),
      },
      runs: [
        { at, outOfTokens: { kind: 'spend', limit: 'monthly spend limit' } },
        { at, agent: 'codex_sub', batch: 'b2', refusedKey: true },
      ],
    });

    const found = await overviewOn(brewery);

    assert.match(naming(found, 'codex_sub').join('\n'), /key/);
    assert.deepEqual(naming(found, 'claude_sub'), []);
  });
});

describe('foedrum barkeeper --json, the held tickets', () => {
  it('lists a held ticket beside a Stuck batch, with its link, Not ready line and open blocker', async () => {
    const github = onGitHub([
      held(5, { labels: [] }),
      held(6, { labels: [], state: 'closed' }),
      held(7, {
        title: 'Name the flag',
        body: notReadyBody('the flag has no name yet'),
        blockedBy: [5, 6],
      }),
    ]);

    const found = await overview(storeOf(failedStop()), github);

    assert.partialDeepStrictEqual(found.waits, [{ batch: 'b1' }]);
    assert.equal(found.waits.length, 2);
    const [ticket] = heldOf(found);
    assert.ok(ticket !== undefined, 'the held ticket is not listed');
    assert.partialDeepStrictEqual(ticket, {
      number: 7,
      title: 'Name the flag',
      url: issueLink(7),
      notReady: 'the flag has no name yet',
    });
    assert.deepEqual(blockersOf(ticket), [{ number: 5, url: issueLink(5) }]);
    assert.equal(found.heldUnread, undefined);
  });

  it('gives a ticket that nothing blocks no blocker, and no Not ready line where none is', async () => {
    const body = 'The plan said Not ready: once, in a sentence.';

    const found = await overview(storeOf([]), onGitHub([held(7, { body })]));

    assert.deepEqual(
      heldOf(found).map(({ number, notReady, blockedBy }) => ({ number, notReady, blockedBy })),
      [{ number: 7, notReady: undefined, blockedBy: [] }],
    );
  });

  it('reads the Not ready line of a body saved with CRLF line ends', async () => {
    const body = notReadyBody('the limit is open').replaceAll('\n', '\r\n');

    const found = await overview(storeOf([]), onGitHub([held(7, { body: `${body}\r\nMore.` })]));

    assert.deepEqual(
      heldOf(found).map(({ notReady }) => notReady),
      ['the limit is open'],
    );
  });

  it('links a blocker of another repository in that repository', async () => {
    const elsewhere = [
      { number: 12, state: 'open', repository_url: 'https://api.github.com/repos/acme/web' },
    ];
    const github = onGitHub([held(7, { blockedBy: [12] })], (_method, url) =>
      url.pathname.endsWith('/dependencies/blocked_by')
        ? { status: 200, body: elsewhere }
        : undefined,
    );

    const found = await overview(storeOf([]), github);

    assert.deepEqual(heldOf(found).map(blockersOf), [
      [{ number: 12, url: issueLink(12, 'acme/web') }],
    ]);
  });

  it('lists only open issues that carry the held label, in any case, and no pull request', async () => {
    const github = onGitHub([
      held(1, { state: 'closed' }),
      held(2, { labels: ['recipe:pint'] }),
      held(3, { pullRequest: true }),
      held(4, { labels: ['Needs-Refinement'] }),
    ]);

    const found = await overview(storeOf([]), github);

    assert.deepEqual(
      heldOf(found).map(({ number }) => number),
      [4],
    );
  });

  it('lists every held ticket, over more than one page of issues', async () => {
    const numbers = Array.from({ length: 25 }, (_, at) => at + 1);

    const found = await overview(storeOf([]), onGitHub(numbers.map((number) => held(number))));

    assert.deepEqual(
      heldOf(found)
        .map(({ number }) => number)
        .sort((one, other) => one - other),
      numbers,
    );
  });

  it('lists the held tickets of a Brewery with no event store yet', async () => {
    const found = await overview(storeOf([]), {
      ...onGitHub([held(7)]),
      openStore: () => undefined,
    });

    assert.deepEqual(
      heldOf(found).map(({ number }) => number),
      [7],
    );
  });

  it('says the held tickets are unread when GitHub lists no issues, and keeps the rest', async () => {
    const github = onGitHub([held(7)], (_method, url) =>
      url.pathname.endsWith('/issues') ? { status: 500 } : undefined,
    );

    const found = await overview(storeOf(failedStop()), github);

    assert.equal(typeof found.heldUnread, 'string', 'nothing says the held tickets are unread');
    assert.match(String(found.heldUnread), /acme\/brewery/);
    assert.partialDeepStrictEqual(found.waits, [{ batch: 'b1' }]);
    assert.equal(found.waits.length, 1);
  });

  it("never calls a ticket unblocked when its blockers can't be read", async () => {
    const issues = [
      held(5, { labels: [] }),
      held(7, { blockedBy: [5] }),
      held(8, { blockedBy: [5] }),
    ];
    const github = onGitHub(issues, (_, url) =>
      url.pathname.endsWith('/issues/7/dependencies/blocked_by') ? { status: 500 } : undefined,
    );

    const found = await overview(storeOf([]), github);

    assert.equal(typeof found.heldUnread, 'string', 'nothing says the blockers are unread');
    assert.match(String(found.heldUnread), /acme\/brewery#7/);
    assert.deepEqual(
      heldOf(found)
        .map((ticket) => ({ number: ticket.number, blockedBy: blockersOf(ticket) }))
        .sort((one, other) => one.number - other.number),
      [
        { number: 7, blockedBy: undefined },
        { number: 8, blockedBy: [{ number: 5, url: issueLink(5) }] },
      ],
    );
  });

  it('reads the blockers of several held tickets side by side, and lists the tickets in their order', async () => {
    const asked: number[] = [];
    const answers = new Map<number, PromiseWithResolvers<readonly Blocker[]>>();
    const issue = (number: number): TargetIssue => ({
      number,
      state: 'open',
      pullRequest: false,
      labels: ['needs-refinement'],
      milestone: undefined,
      assignees: [],
      author: 'ann',
      created: older,
      blockedBy: 1,
    });
    const tracker: TargetTracker = {
      issues: async () => [7, 8, 9].map(issue),
      pullRequest: async (url) => assert.fail(`no read of ${url}`),
      labelsAdded: async () => assert.fail('no read of labels'),
      blockers: (_repo, number) => {
        asked.push(number);
        const answer = Promise.withResolvers<readonly Blocker[]>();
        answers.set(number, answer);
        return answer.promise;
      },
    };
    const config = () =>
      BreweryConfig.parse(breweryConfig({ brewery: 'acme/brewery', users: ['ann'] }));
    const read = readHeldTickets({ config, queue: () => ({ tracker }) });
    await setImmediate();
    assert.deepEqual(asked, [7, 8, 9], 'a read waited for the one before it');

    // Answered from the last to the first, one of them with a failure.
    const open = (number: number): Blocker => ({ repo: 'acme/brewery', number, state: 'open' });
    answers.get(9)?.resolve([open(3)]);
    await setImmediate();
    answers.get(8)?.reject(new Error('GitHub answered 500'));
    await setImmediate();
    answers.get(7)?.resolve([open(2)]);
    const { held, unread } = await read;

    assert.deepEqual(
      held.map(({ number, blockedBy }) => [number, blockedBy?.map((on) => on.number)]),
      [
        [7, [2]],
        [8, undefined],
        [9, [3]],
      ],
    );
    assert.equal(unread.length, 1, unread.join('\n'));
    assert.match(unread[0] ?? '', /acme\/brewery#8.*GitHub answered 500/);
  });

  it("lists a held ticket opened by someone outside the Brewery's users", async () => {
    const found = await overview(storeOf([]), onGitHub([held(7, { author: 'mallory' })]));

    assert.deepEqual(
      heldOf(found).map(({ number }) => number),
      [7],
    );
  });
});
