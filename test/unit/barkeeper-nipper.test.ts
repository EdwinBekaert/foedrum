// `foedrum recipe <issue> nip` from the Barkeeper on an issue that never had a batch, the kind
// `nipper`: who wrote the issue's text is read from GitHub before anything is claimed or ordered.
// Through cliFromCheckout on a throwaway Brewery, with gh answered by a fake GitHub API: no process
// starts and nothing reaches the network.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import type { CliResult } from '../../src/cli/run.ts';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import { claimRef } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { cancelledBatch, onTapBatch } from '../helpers/barkeeper-stands.ts';
import { failedStop, fromBarkeeper, storeAt } from '../helpers/barkeeper-stops.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { eventBuilders } from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import {
  type FakeApiComment,
  type FakeApiIssue,
  type FakeGitHubApi,
  fakeGitHubApi,
  type Instead,
} from '../helpers/fake-github-api.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { ownCopy } from '../helpers/turned-off.ts';

const at = '2026-10-15T12:00:00.000Z';
/** The login gh uses, which is not in `users`: what Foedrum posts, it posts as this login. */
const GH_LOGIN = 'brew-bot';
const CLAIM = `acme/web ${claimRef(7)}`;

type BatchRef = { issue: number; repo?: string };
const BREWERY_7: BatchRef = { issue: 7 };
const WEB_7: BatchRef = { issue: 7, repo: 'acme/web' };

/** Every tool but gh is missing: nothing is started. */
const startsNothing: ExecProcess = async (file) => {
  const output = `${file}: not started in a unit test`;
  return { exitCode: null, stdout: '', stderr: output, output };
};

const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

const issue7 = (fields: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
  number: 7,
  labels: [],
  author: 'ann',
  title: 'Correct the year in the notice',
  body: 'The notice names last year.',
  ...fields,
});

/** A comment of `author`, standing to the repository as `association` says. */
const comment = (
  id: number,
  author: string,
  association: string,
  body = 'Please also change the footer.',
): FakeApiComment => ({ id, author, association, body });

/** A rename of the title by `login`, null for a deleted account, as the events list it. */
const renamedBy = (login: string | null): Instead => ({
  status: 200,
  body: [
    {
      id: 1,
      event: 'renamed',
      actor: login === null ? null : { login },
      rename: { from: 'Correct the year', to: 'Correct the year in the notice' },
      created_at: '2026-10-02T00:00:00Z',
    },
  ],
});

/** GraphQL's answer to the edits of a body. */
const edits = (
  lastEditedAt: string,
  nodes: { editedAt: string; editor: { login: string } | null }[],
  hasNextPage = false,
): Instead => ({
  status: 200,
  body: {
    data: {
      repository: {
        issueOrPullRequest: {
          lastEditedAt,
          userContentEdits: {
            pageInfo: { hasNextPage, ...(hasNextPage ? { endCursor: 'more' } : {}) },
            nodes,
          },
        },
      },
    },
  },
});

/** The issue #7 as GitHub answers it, with `fields` over it. */
const issueAnswer = (fields: Record<string, unknown>): Instead => ({
  status: 200,
  body: {
    number: 7,
    state: 'open',
    user: { login: 'ann' },
    labels: [],
    title: 'Correct the year in the notice',
    body: 'The notice names last year.',
    created_at: '2026-10-01T00:07:00Z',
    ...fields,
  },
});

let dir: TempDir;
let storePath: string;
let api: FakeGitHubApi;
/** The answers a test has GitHub give instead, each to the requests its method and path match. */
let instead: [string, RegExp, () => Instead][];

const answerInstead = (method: string, path: RegExp, answer: Instead): void => {
  instead.push([method, path, () => answer]);
};

const EVENTS = /\/issues\/7\/events$/;
const COMMENTS = /\/issues\/7\/comments$/;
const ISSUE = /\/issues\/7$/;
const GRAPHQL = /^\/graphql$/;

const fresh = (brewery: Partial<FakeApiIssue> = {}, web: Partial<FakeApiIssue> = {}): void => {
  api = fakeGitHubApi({
    login: GH_LOGIN,
    issues: {
      'acme/brewery': [issue7(brewery), issue7({ number: 8 })],
      'acme/web': [issue7(web)],
    },
    instead: (method, url) =>
      instead.find(([of, path]) => of === method && path.test(url.pathname))?.[2](),
  });
};

/** Appends `events` to the Brewery's store. */
const seed = (events: readonly Event[]): void => {
  const writer = openSqliteEventStore(storePath);
  try {
    append(writer, events);
  } finally {
    writer.close();
  }
};

const recorded = (): Event[] => {
  const reader = openSqliteEventStore(storePath, { readOnly: true });
  try {
    return eventsOf(reader);
  } finally {
    reader.close();
  }
};

/** A folder of the state branch's archive, as rack's archive leaves one of a batch it forgot. */
const archive = (batchId: string): void => {
  const folder = join(dir.path, 'work', 'state', 'archive', '2026-10-01', batchId);
  mkdirSync(folder, { recursive: true });
};

/** `foedrum <argv>` in the Brewery, on the Barkeeper's surface or in the engineer's terminal. */
const foedrum = (argv: string[], surface: string | undefined = BARKEEPER): Promise<CliResult> => {
  const gh = ghOver(api.fetch);
  const canned = cannedGhLogin(startsNothing);
  return cliFromCheckout(argv, dir.path, {
    exec: (file, args, options) =>
      parse(file).name === 'gh' && args[0] === 'api'
        ? gh.exec(file, args, options)
        : canned(file, args, options),
    resolve: madeUpPath,
    denylist: noDenylist,
    user: () => 'ada',
    env: surface === undefined ? {} : { FOEDRUM_SURFACE: surface },
  });
};

const nip = (target: string, recipe = 'nip'): Promise<CliResult> =>
  foedrum(['recipe', target, recipe, 'a small fix', '--reason', REASON]);

/** `run` orders `order` as the batch `batchId` of recipe `recipe`, and records it under nipper. */
const orders = async (
  run: () => Promise<CliResult>,
  batchId: string,
  order: BatchRef,
  recipe = 'nip',
): Promise<Event[]> => {
  const count = recorded().length;
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  const added = recorded().slice(count);
  assert.deepEqual(
    added.flatMap((event) =>
      event.type === 'batch.ordered' ? [[event.batchId, event.order, event.by]] : [],
    ),
    [[batchId, order, 'ada']],
  );
  assert.deepEqual(
    added.flatMap((event) =>
      event.type === 'batch.recipe_chosen' ? [[event.batchId, event.recipe]] : [],
    ),
    [[batchId, recipe]],
  );
  const kinds = added.flatMap((event) =>
    event.type === 'barkeeper.decided' ? [String(event.kind)] : [],
  );
  assert.deepEqual([...new Set(kinds)], ['nipper']);
  return added;
};

/** `run` is refused, saying `why`: nothing is recorded, and GitHub is asked to claim nothing. */
const refuses = async (run: () => Promise<CliResult>, why: RegExp): Promise<void> => {
  const count = recorded().length;
  const asked = api.requests.length;
  const result = await run();
  assert.notEqual(result.exitCode, 0, result.stdout);
  assert.match(result.stderr, why);
  assert.deepEqual(recorded().slice(count), []);
  assert.deepEqual(
    api.requests.slice(asked).filter((request) => /^POST \S+\/git\//.test(request)),
    [],
  );
};

const brewery7 = () => nip('#7');
const web7 = () => nip('web#7');
const ordersBrewery7 = () => orders(brewery7, '7-1', BREWERY_7);
const ordersWeb7 = () => orders(web7, 'web-7', WEB_7);

beforeEach(() => {
  dir = makeTempDir('cli-nipper');
  storePath = join(dir.path, '.foedrum', 'index.db');
  const intake = { alias: 'web', intake: { labels: ['foedrum'] }, source: 'managed' };
  writeFileSync(join(dir.path, 'foedrum.jsonc'), config({}, intake));
  mkdirSync(join(dir.path, '.foedrum'));
  writeFileSync(
    join(dir.path, '.foedrum', 'local.jsonc'),
    JSON.stringify({ workRoot: join(dir.path, 'work') }),
  );
  openSqliteEventStore(storePath).close();
  instead = [];
  fresh();
});
afterEach(() => removeTree(dir.path));

/** What the command records of a command of the Barkeeper refused for want of a right. */
const wantOfRight = (events: readonly Event[]) =>
  events.map((event) =>
    event.type === 'command.refused'
      ? [event.type, String(event.kind), event.command, event.by]
      : [event.type],
  );

const NIPPER_REFUSED = ['command.refused', 'nipper', 'recipe', 'ada'];

describe('recipe nip from the Barkeeper on an issue that never had a batch', () => {
  it('is refused without nipper, also with the right recipe, and orders the Brewery issue once nipper is handed over', async () => {
    seed(grantsOf(['recipe']));
    const count = recorded().length;
    const without = await brewery7();
    assert.equal(without.exitCode, 1, without.stdout);
    assert.match(without.stderr, /\bnipper\b/);
    assert.deepEqual(wantOfRight(recorded().slice(count)), [NIPPER_REFUSED]);
    assert.deepEqual(api.created, []);
    seed(grantsOf(['nipper']));
    await ordersBrewery7();
    const listed = await foedrum(['decisions']);
    assert.equal(listed.exitCode, 0, listed.stderr);
    const line = listed.stdout.split('\n').find((each) => each.includes(REASON));
    assert.match(line ?? '', /#7\b.*\brecipe nip\b/);
    assert.deepEqual(api.created, []);
  });

  it('the Barkeeper orders with barkeeperRecipe and with no other recipe', async () => {
    const intake = { alias: 'web', intake: { labels: ['foedrum'] }, source: 'managed' };
    writeFileSync(
      join(dir.path, 'foedrum.jsonc'),
      config({ barkeeperRecipe: 'house-nip' }, intake),
    );
    const own = ownCopy('recipes', 'nip', 'house-nip');
    mkdirSync(join(dir.path, 'recipes'));
    writeFileSync(join(dir.path, own.path), 'text' in own ? own.text : assert.fail());
    seed(grantsOf(['nipper']));
    // The default name is a recipe like any other now, by its command and by a label.
    await refuses(brewery7, /\brecipe house-nip alone\b/);
    fresh({ labels: ['recipe:nip'] });
    await refuses(() => nip('#7', 'house-nip'), /\bwith house-nip alone\b/);
    fresh({ labels: ['recipe:house-nip'] });
    await orders(() => nip('#7', 'house-nip'), '7-1', BREWERY_7, 'house-nip');
  });

  it('says that it ordered the issue', async () => {
    seed(grantsOf(['nipper']));
    const result = await brewery7();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /^ordered #7\n/);
  });

  it('claims a target issue as the engineer’s command does, and only once nipper is handed over', async () => {
    const without = await web7();
    assert.equal(without.exitCode, 1, without.stdout);
    assert.match(without.stderr, /\bnipper\b/);
    assert.deepEqual(wantOfRight(recorded()), [NIPPER_REFUSED]);
    assert.deepEqual(api.created, []);
    seed(grantsOf(['nipper']));
    await ordersWeb7();
    assert.deepEqual(api.created, [CLAIM]);
  });

  it('orders an issue whose title, body and comments only users wrote and changed, in any case of their login', async () => {
    fresh({ author: 'Ann', edited: [{ by: 'ANN', at: '2026-10-02T00:00:00Z' }] });
    answerInstead('GET', EVENTS, renamedBy('Ann'));
    api.comments.set('acme/brewery#7', [comment(1, 'aNN', 'OWNER')]);
    seed(grantsOf(['nipper']));
    await ordersBrewery7();
  });

  it('refuses a Brewery issue opened by a login that is not in users', async () => {
    fresh({ author: 'mallory' });
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /\bmallory\b/);
  });

  it('refuses a target issue opened by a login that is not in users', async () => {
    fresh({}, { author: 'mallory' });
    seed(grantsOf(['nipper']));
    await refuses(web7, /\bmallory\b/);
    assert.deepEqual(api.created, []);
  });

  it('refuses an issue opened by a deleted account', async () => {
    answerInstead('GET', ISSUE, issueAnswer({ user: null }));
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /deleted|users/);
  });

  it('refuses an issue whose title a login outside users changed', async () => {
    answerInstead('GET', EVENTS, renamedBy('mallory'));
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /\bmallory\b/);
  });

  it('refuses an issue whose title a deleted account changed', async () => {
    answerInstead('GET', EVENTS, renamedBy(null));
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /deleted|users/);
  });

  it('refuses an issue whose body a login outside users changed, also when a user changed it after', async () => {
    fresh({
      edited: [
        { by: 'mallory', at: '2026-10-02T00:00:00Z' },
        { by: 'ann', at: '2026-10-03T00:00:00Z' },
      ],
    });
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /\bmallory\b/);
  });

  it('refuses an issue whose body a deleted account changed', async () => {
    const editedAt = '2026-10-02T00:00:00Z';
    answerInstead('POST', GRAPHQL, edits(editedAt, [{ editedAt, editor: null }]));
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /deleted|users/);
  });

  it('refuses an issue whose latest body edit its history does not list', async () => {
    answerInstead('POST', GRAPHQL, edits('2026-10-02T00:00:00Z', []));
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /deleted|users|edit/);
  });

  it('refuses an issue whose older body edits are past the first page of its history', async () => {
    const editedAt = '2026-10-03T00:00:00Z';
    const older = '2026-10-02T00:00:00Z';
    let pages = 0;
    instead.push([
      'POST',
      GRAPHQL,
      () =>
        ++pages === 1
          ? edits(editedAt, [{ editedAt, editor: { login: 'ann' } }], true)
          : edits(editedAt, [{ editedAt: older, editor: { login: 'mallory' } }]),
    ]);
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /edit|\bmallory\b/);
  });

  it('refuses a Brewery issue with a maintainer’s comment by a login outside users', async () => {
    api.comments.set('acme/brewery#7', [comment(1, 'mallory', 'MEMBER')]);
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /\bmallory\b/);
  });

  it('orders a Brewery issue with a comment its brewers do not read, by a login outside users', async () => {
    api.comments.set('acme/brewery#7', [comment(1, 'mallory', 'NONE')]);
    seed(grantsOf(['nipper']));
    await ordersBrewery7();
  });

  it('refuses a target issue with a comment by anyone outside users, since its brewers read every one it is ordered with', async () => {
    api.comments.set('acme/web#7', [comment(1, 'mallory', 'NONE')]);
    seed(grantsOf(['nipper']));
    await refuses(web7, /\bmallory\b/);
    assert.deepEqual(api.created, []);
  });

  it('refuses an issue with a comment by a deleted account that its brewers would read', async () => {
    answerInstead('GET', COMMENTS, {
      status: 200,
      body: [
        {
          id: 1,
          user: null,
          body: 'Please also change the footer.',
          author_association: 'NONE',
          created_at: '2026-10-02T00:00:00Z',
          updated_at: '2026-10-02T00:00:00Z',
        },
      ],
    });
    seed(grantsOf(['nipper']));
    await refuses(web7, /deleted|users/);
    assert.deepEqual(api.created, []);
  });

  it('reads the comments past the first page of the list', async () => {
    const users = Array.from({ length: 10 }, (_, i) => comment(i + 1, 'ann', 'OWNER'));
    api.comments.set('acme/brewery#7', [...users, comment(11, 'mallory', 'MEMBER')]);
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /\bmallory\b/);
  });

  const marked = 'Brewing this issue.\n\n<!-- foedrum:["7-1","claim.comment"] -->';

  it('does not count Foedrum’s own comments, under gh’s login and marked', async () => {
    api.comments.set('acme/web#7', [comment(1, GH_LOGIN, 'OWNER', marked)]);
    seed(grantsOf(['nipper']));
    await ordersWeb7();
  });

  it('counts a marked comment of another login, which anyone can write', async () => {
    api.comments.set('acme/web#7', [comment(1, 'mallory', 'NONE', marked)]);
    seed(grantsOf(['nipper']));
    await refuses(web7, /\bmallory\b/);
  });

  it('counts an unmarked comment of gh’s login, when that login is not in users', async () => {
    api.comments.set('acme/web#7', [comment(1, GH_LOGIN, 'OWNER')]);
    seed(grantsOf(['nipper']));
    await refuses(web7, /\bbrew-bot\b/);
  });

  const broke: Instead = { status: 502, body: { message: 'the server broke' } };
  const unreadable: readonly (readonly [string, string, RegExp, Instead])[] = [
    ['opener', 'GET', ISSUE, broke],
    ['title changes', 'GET', EVENTS, broke],
    [
      'body edits',
      'POST',
      GRAPHQL,
      { status: 200, body: { data: null, errors: [{ message: 'the server broke' }] } },
    ],
    ['comments', 'GET', COMMENTS, broke],
  ];
  for (const [what, method, path, answer] of unreadable) {
    it(`refuses an issue whose ${what} cannot be read from GitHub, with why`, async () => {
      answerInstead(method, path, answer);
      seed(grantsOf(['nipper']));
      await refuses(brewery7, /the server broke/);
    });

    it(`claims nothing of a target issue whose ${what} cannot be read from GitHub`, async () => {
      answerInstead(method, path, answer);
      seed(grantsOf(['nipper']));
      await refuses(web7, /the server broke/);
      assert.deepEqual(api.created, []);
    });
  }

  it('refuses an issue whose labels cannot be read', async () => {
    answerInstead('GET', ISSUE, issueAnswer({ labels: 'unreadable' }));
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /label|not what it should be/);
  });

  it('claims nothing of a target issue whose labels cannot be read', async () => {
    answerInstead('GET', ISSUE, issueAnswer({ labels: 'unreadable' }));
    seed(grantsOf(['nipper']));
    await refuses(web7, /label|not what it should be/);
    assert.deepEqual(api.created, []);
  });

  it('refuses an issue with a label of another recipe, also beside recipe:nip', async () => {
    fresh({ labels: ['recipe:nip', 'Recipe:pint'] });
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /\bpint\b/);
  });

  it('claims nothing of a target issue with a label of another recipe', async () => {
    fresh({}, { labels: ['recipe:nip', 'Recipe:pint'] });
    seed(grantsOf(['nipper']));
    await refuses(web7, /\bpint\b/);
    assert.deepEqual(api.created, []);
  });

  it('orders an issue whose recipe label names nip', async () => {
    fresh({ labels: ['bug', 'recipe:nip'] });
    seed(grantsOf(['nipper']));
    await ordersBrewery7();
  });

  it('orders an issue whose recipe label names nip in another case', async () => {
    fresh({ labels: ['recipe:Nip'] });
    seed(grantsOf(['nipper']));
    await ordersBrewery7();
  });

  it('refuses a closed Brewery issue as githubNipIssue reads it from GitHub, saying it is closed, and orders nothing', async () => {
    fresh({ state: 'closed' });
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /\bclosed\b/);
  });

  it('refuses a closed target issue as githubNipIssue reads it from GitHub, and claims nothing', async () => {
    fresh({}, { state: 'closed' });
    seed(grantsOf(['nipper']));
    await refuses(web7, /\bclosed\b/);
    assert.deepEqual(api.created, []);
  });

  /** A body as Foedrum files one: its text, then its marker. */
  const filed = `A finding there before the change.\n\n${effectMarker('["9-1","leftovers.acme/web"]')}`;

  it('refuses a target issue with a Foedrum marker, and claims nothing', async () => {
    fresh({}, { body: filed });
    seed(grantsOf(['nipper']));
    await refuses(web7, /Foedrum/);
    assert.deepEqual(api.created, []);
  });

  it('refuses a Brewery issue that is the number of a pull request', async () => {
    fresh({ pullRequest: true });
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /pull request/);
  });

  it('refuses a target repository’s pull request, and claims nothing', async () => {
    fresh({}, { pullRequest: true });
    seed(grantsOf(['nipper']));
    await refuses(web7, /pull request/);
    assert.deepEqual(api.created, []);
  });

  it('refuses a target issue another Brewery holds', async () => {
    const post = async (path: string, body: unknown): Promise<{ sha: string }> => {
      const url = `https://api.github.com/repos/acme/web/git/${path}`;
      const answer = await api.fetch(url, { method: 'POST', body: JSON.stringify(body) });
      return (await answer.json()) as { sha: string };
    };
    const record = { brewery: 'other/brewery', issue: 7, claimedAt: at };
    const { sha } = await post('commits', { message: JSON.stringify(record) });
    await post('refs', { ref: claimRef(7), sha });
    seed(grantsOf(['nipper']));
    const count = recorded().length;
    const result = await web7();
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /other\/brewery/);
    assert.deepEqual(recorded().slice(count), []);
    assert.equal(api.refs.get(CLAIM), sha);
  });
});

describe('the other limits under nipper', () => {
  const ended: readonly (readonly [string, Event[], () => Promise<CliResult>])[] = [
    ['a Brewery issue whose batch was cancelled', cancelledBatch('7-1', BREWERY_7), brewery7],
    ['a Brewery issue whose batch ended on tap', onTapBatch('7-1', BREWERY_7), brewery7],
    ['a target issue whose batch was cancelled', cancelledBatch('web-7', WEB_7), web7],
  ];
  for (const [name, events, run] of ended) {
    it(`refuses ${name}`, async () => {
      seed([...events, ...grantsOf(['nipper'])]);
      await refuses(run, /batch/);
    });
  }

  it('refuses a Brewery issue whose batch rack has archived', async () => {
    archive('7-12');
    seed(grantsOf(['nipper']));
    await refuses(brewery7, /batch|archive/);
  });

  it('refuses a target issue whose batch rack has archived', async () => {
    archive('web-7-2');
    seed(grantsOf(['nipper']));
    await refuses(web7, /batch|archive/);
    assert.deepEqual(api.created, []);
  });

  it('refuses a target issue whose first batch, named without a number, rack has archived', async () => {
    archive('web-7');
    seed(grantsOf(['nipper']));
    await refuses(web7, /batch|archive/);
    assert.deepEqual(api.created, []);
  });

  it('orders a Brewery issue beside archived batches of other numbers and of a target repository', async () => {
    for (const batchId of ['70-1', '17-1', 'web-7']) archive(batchId);
    seed(grantsOf(['nipper']));
    await ordersBrewery7();
  });

  it('orders a target issue beside archived batches of other numbers and of the Brewery', async () => {
    for (const batchId of ['7-1', 'web-70', 'api-7']) archive(batchId);
    seed(grantsOf(['nipper']));
    await ordersWeb7();
  });

  it('orders a target issue beside an archived batch of a repository whose alias ends in its alias', async () => {
    archive('myweb-7');
    seed(grantsOf(['nipper']));
    await ordersWeb7();
  });

  const held: readonly (readonly [string, Event, RegExp])[] = [
    ['a person’s pause of all', eventBuilders['order.paused']({ by: 'bea' }), /paus/i],
    [
      'a person’s pause of the issue',
      eventBuilders['order.paused']({ order: BREWERY_7, by: 'bea' }),
      /paus/i,
    ],
    ['a person’s wind-down', eventBuilders['wind_down.started']({ by: 'bea' }), /wind|wound/i],
    ['a person’s rank', eventBuilders['order.ranked']({ order: BREWERY_7, by: 'bea' }), /rank/i],
  ];
  for (const [name, decision, why] of held) {
    it(`orders nothing against ${name}`, async () => {
      seed([decision, ...grantsOf(['nipper'])]);
      await refuses(brewery7, why);
    });
  }

  it('orders nothing of a target issue a person ranked, and orders the Brewery issue of its number', async () => {
    seed([eventBuilders['order.ranked']({ order: WEB_7, by: 'bea' }), ...grantsOf(['nipper'])]);
    await refuses(web7, /rank/i);
    assert.deepEqual(api.created, []);
    await ordersBrewery7();
  });

  it('orders under the Barkeeper’s own pause of all', async () => {
    seed([eventBuilders['order.paused']({ by: 'ada', via: BARKEEPER }), ...grantsOf(['nipper'])]);
    await ordersBrewery7();
  });

  it('orders once a person lifted their pause of all and the wind-down ended', async () => {
    seed([
      eventBuilders['order.paused']({ by: 'bea' }),
      eventBuilders['order.continued']({ by: 'bea' }),
      eventBuilders['wind_down.started']({ by: 'bea' }),
      eventBuilders['wind_down.ended'](),
      ...grantsOf(['nipper']),
    ]);
    await ordersBrewery7();
  });

  it('refuses any recipe but nip on an issue with no batch', async () => {
    seed(grantsOf(['nipper']));
    await refuses(() => nip('#7', 'pint'), /nip/);
    await refuses(() => nip('web#7', 'pint'), /nip/);
    await ordersBrewery7();
  });

  it('refuses foedrum order', async () => {
    seed(grantsOf(['nipper']));
    await refuses(() => foedrum(['order', '#7', '--reason', REASON]), /\border\b/);
    await refuses(() => foedrum(['order', 'web#7', '--reason', REASON]), /\border\b/);
    await ordersBrewery7();
  });

  it('gives no right to change the recipe of a batch', async () => {
    const store = storeAt(failedStop(), grantsOf(['nipper']));
    const count = eventsOf(store).length;
    const result = await fromBarkeeper(store, ['recipe', '100', 'nip', 'smaller']);
    assert.equal(result.exitCode, 1, result.stdout);
    assert.match(result.stderr, /no right recipe\b/);
    assert.deepEqual(
      eventsOf(store)
        .slice(count)
        .map(({ type }) => type),
      ['command.refused'],
    );
  });
});

describe('foedrum once recipe nip', () => {
  const once = () => foedrum(['once', 'recipe', '#7', 'nip', 'a small fix', '--reason', REASON]);

  it('orders an issue with no batch without nipper, recorded as asked by the engineer', async () => {
    const added = await orders(once, '7-1', BREWERY_7);
    assert.ok(
      added.some((event) => event.type === 'barkeeper.decided' && event.engineerAsked === true),
    );
    assert.ok(!recorded().some(({ type }) => type === 'right.granted'));
  });

  it('still refuses an issue whose batch was cancelled', async () => {
    seed(cancelledBatch('7-1', BREWERY_7));
    await refuses(once, /batch/);
  });

  it('still refuses an issue a login outside users opened', async () => {
    fresh({ author: 'mallory' });
    await refuses(once, /\bmallory\b/);
  });

  it('refuses a closed issue', async () => {
    fresh({ state: 'closed' });
    await refuses(once, /\bclosed\b/);
  });

  it('refuses an issue Foedrum filed', async () => {
    fresh({ body: `Do this.\n\n${effectMarker('["7-1","plan.api.issue"]')}` });
    await refuses(once, /Foedrum/);
  });
});
