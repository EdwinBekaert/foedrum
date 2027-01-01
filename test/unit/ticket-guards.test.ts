// Which ticket `foedrum ticket` means by each of its names, what of its edits serve takes for
// approved, and what `foedrum file` names in a repository others read. Through the CLI as the
// Barkeeper's session runs it, on a fake GitHub behind gh: no process starts.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CliResult } from '../../src/cli/run.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { createOrderCheck } from '../../src/engine/order-changes.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderActivity } from '../../src/github/order-activity.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import type { Event } from '../../src/schemas/events.ts';
import { grantsOf, REASON } from '../helpers/barkeeper.ts';
import type { BarkeeperSession } from '../helpers/barkeeper-session.ts';
import { repositoryConfig } from '../helpers/brewery-config.ts';
import {
  brewing,
  GH_LOGIN,
  issueOf,
  recorded,
  removeBreweries,
  seed,
  talkBrewery,
  ticket,
} from '../helpers/discussion.ts';
import { eventBuilders } from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import type { FakeApiIssue, FakeApiVisibility } from '../helpers/fake-github-api.ts';

afterEach(removeBreweries);

const at = '2026-10-15T12:00:00.000Z';
const NEXT = { number: 2, title: 'Next quarter' };

interface Setup {
  brewery?: FakeApiIssue[];
  web?: FakeApiIssue[];
  visibilities?: Record<string, FakeApiVisibility>;
  /** Whether the Brewery also names itself under `repositories`, as `own`. */
  own?: boolean;
}

const made = ({
  brewery = [],
  web = [],
  visibilities,
  own = true,
}: Setup = {}): BarkeeperSession => {
  const session = talkBrewery(
    {
      issues: brewery,
      targets: { 'acme/web': web },
      milestones: { 'acme/brewery': [{ ...NEXT }], 'acme/web': [{ ...NEXT }] },
      ...(visibilities === undefined ? {} : { visibilities }),
    },
    {
      repositories: {
        ...(own
          ? { 'acme/brewery': repositoryConfig({ alias: 'own', intake: { labels: ['foedrum'] } }) }
          : {}),
        'acme/web': repositoryConfig({ alias: 'web' }),
        'acme/api': repositoryConfig({ alias: 'api' }),
      },
    },
  );
  seed(session, grantsOf(['size', 'milestone', 'file', 'nipper']));
  return session;
};

const run = (session: BarkeeperSession, ...argv: string[]) =>
  session.command(argv, {
    PATH: '/made-up/bin',
    HOME: session.home,
    FOEDRUM_SURFACE: 'barkeeper',
  });

const say = (session: BarkeeperSession, ...argv: string[]) =>
  run(session, ...argv, '--reason', REASON);

const ok = (result: CliResult): CliResult => {
  assert.equal(result.exitCode, 0, result.stderr);
  return result;
};

const refused = (result: CliResult, saying: RegExp): void => {
  assert.equal(result.exitCode, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, saying);
};

const writes = (session: BarkeeperSession): string[] =>
  session.github.requests.filter((request) =>
    /^(PATCH|POST|PUT|DELETE) (?!\/graphql)/.test(request),
  );

const bodyOf = (session: BarkeeperSession, number = 12): string =>
  issueOf(session, 'acme/brewery', number).body ?? '';

const stopped = (batchId: string): Event =>
  eventBuilders['batch.stuck']({
    batchId,
    reason: { kind: 'attempts_exhausted', stepId: 'brew', attempts: 2, lastReason: 'red' },
    options: ['retry', 'cancel'],
    at,
  });

describe('a ticket of the Brewery named with its alias', () => {
  it('is neither sized nor rewritten while an order of it runs', async () => {
    const session = made({ brewery: [ticket(12)] });
    seed(session, brewing('12-1', { issue: 12 }));
    ok(await run(session, 'ticket', 'read', 'own#12'));

    for (const argv of [
      ['ticket', 'size', 'own#12', '9'],
      ['ticket', 'rewrite', 'own#12', 'New text.'],
    ]) {
      refused(await say(session, ...argv), /batch 12-1 .*\bruns\b/);
      refused(await say(session, 'once', ...argv), /batch 12-1 .*\bruns\b/);
    }

    assert.deepEqual(writes(session), []);
  });

  it('is neither sized nor rewritten by its number while an order of it by the alias runs', async () => {
    const session = made({ brewery: [ticket(12)] });
    seed(session, brewing('own-12', { issue: 12, repo: 'acme/brewery' }));

    for (const name of ['12', 'own#12']) {
      ok(await run(session, 'ticket', 'read', name));
      refused(await say(session, 'ticket', 'size', name, '9'), /batch own-12 .*\bruns\b/);
      refused(
        await say(session, 'ticket', 'rewrite', name, 'New text.'),
        /batch own-12 .*\bruns\b/,
      );
    }

    assert.deepEqual(writes(session), []);
  });

  it('keeps its first line in a rewrite', async () => {
    const session = made({ brewery: [ticket(12, { body: 'acme/web\nOld text.' })] });
    ok(await run(session, 'ticket', 'read', 'own#12'));

    ok(await say(session, 'ticket', 'rewrite', 'own#12', 'acme/api\\nNew text.'));

    assert.equal(bodyOf(session).split('\n')[0], 'acme/web');
    assert.match(bodyOf(session), /^New text\.$/m);
  });

  const ordered: { how: string; labels?: string[]; events: Event[] }[] = [
    { how: "a recipe's label orders it", labels: ['recipe:pale'], events: [] },
    { how: 'an intake label orders it', labels: ['foedrum'], events: [] },
    {
      how: 'its batch is stopped',
      events: [...brewing('12-1', { issue: 12 }), stopped('12-1')],
    },
    {
      how: 'a batch ordered by the alias is stopped',
      events: [...brewing('own-12', { issue: 12, repo: 'acme/brewery' }), stopped('own-12')],
    },
  ];
  for (const { how, labels = [], events } of ordered) {
    it(`asks the engineer also with the right, by either name: ${how}`, async () => {
      const session = made({ brewery: [ticket(12, { labels })] });
      seed(session, events);

      for (const name of ['12', 'own#12']) {
        refused(await say(session, 'ticket', 'size', name, '9'), /foedrum once\b/);
        refused(await say(session, 'ticket', 'milestone', name, NEXT.title), /foedrum once\b/);
      }

      assert.deepEqual(writes(session), []);
    });
  }
});

describe('a claimed ticket with a sub-order still to start', () => {
  it('asks the engineer by its own name and by its Brewery issue', async () => {
    const session = made({ brewery: [ticket(20)], web: [ticket(7)] });
    seed(session, [
      ...brewing('web-7', { issue: 7, repo: 'acme/web' }),
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'web-7', effect: 'order.issue' }),
        result: 20,
      }),
      eventBuilders['order.decomposed']({
        batchId: 'web-7',
        subOrders: [{ issue: 21, repo: 'acme/web' }],
      }),
      eventBuilders['batch.on_tap']({ batchId: 'web-7' }),
    ]);

    for (const name of ['web#7', '20']) {
      refused(await say(session, 'ticket', 'size', name, '9'), /it is ordered/);
      refused(await say(session, 'ticket', 'milestone', name, NEXT.title), /it is ordered/);
    }

    assert.deepEqual(writes(session), []);
  });
});

describe('the repository --missed-in names', () => {
  const file = (session: BarkeeperSession, repo: string, missed: string) =>
    say(session, 'file', 'It broke', 'Wrong.', '--repo', repo, '--missed-in', missed);
  const filed = (session: BarkeeperSession, repo: string): string[] =>
    (session.github.issues[repo] ?? []).map(({ body = '' }) => body);

  const hidden: [string, Record<string, FakeApiVisibility>][] = [
    ['a private one', { 'acme/web': 'public', 'acme/api': 'private' }],
    ['one GitHub does not show', { 'acme/web': 'public' }],
    ['one fewer people read', { 'acme/web': 'internal', 'acme/api': 'private' }],
  ];
  for (const [how, visibilities] of hidden) {
    it(`goes into no issue others read: ${how}`, async () => {
      const session = made({ visibilities });
      const before = recorded(session).length;

      refused(
        await file(session, 'web', 'api#31'),
        /^foedrum file: .*acme\/web.*acme\/api.*--missed-in/,
      );
      refused(await file(session, 'web', 'https://github.com/acme/api/pull/31'), /--missed-in/);
      refused(
        await say(
          session,
          'once',
          'file',
          'It',
          'Broke.',
          '--repo',
          'web',
          '--missed-in',
          'api#31',
        ),
        /--missed-in/,
      );

      assert.deepEqual(filed(session, 'acme/web'), []);
      assert.deepEqual(writes(session), []);
      assert.ok(
        !recorded(session)
          .slice(before)
          .some(({ type }) => type === 'effect.applied'),
      );
    });
  }

  it('goes into an issue whose readers can all read it', async () => {
    const session = made({ visibilities: { 'acme/web': 'public', 'acme/api': 'private' } });

    ok(await file(session, 'api', 'web#31'));
    // Its own repository, which needs no answer of GitHub's.
    ok(await file(session, 'web', 'web#31'));

    assert.match(filed(session, 'acme/api')[0] ?? '', /^Missed in acme\/web#31$/m);
    assert.match(filed(session, 'acme/web')[0] ?? '', /^Missed in acme\/web#31$/m);
  });
});

describe('a size and a milestone count as approved', () => {
  it('for an order of the Barkeeper', async () => {
    const session = made({ brewery: [ticket(12)], own: false });

    ok(await say(session, 'ticket', 'size', '12', '9'));
    ok(await say(session, 'ticket', 'milestone', '12', NEXT.title));

    ok(await say(session, 'recipe', '#12', 'nip', 'a small fix'));
  });

  it("but not another's edit of the same ticket", async () => {
    const edited = [{ by: 'mallory', at: '2026-10-01T00:00:00.000Z' }];
    const session = made({ brewery: [ticket(12, { edited })], own: false });

    ok(await say(session, 'ticket', 'size', '12', '9'));

    refused(await say(session, 'recipe', '#12', 'nip', 'a small fix'), /edited by mallory/);
  });

  it('for a claimed issue a person ordered', async () => {
    const session = made({ web: [ticket(7)] });
    const order = { issue: 7, repo: 'acme/web' };
    seed(session, [
      ...brewing('web-7', order).map((event) =>
        event.type === 'batch.ordered'
          ? { ...event, by: 'ann', via: 'terminal' as const, at: '2026-09-01T12:00:00.000Z' }
          : event,
      ),
      stopped('web-7'),
    ]);

    ok(await say(session, 'once', 'ticket', 'size', 'web#7', '9'));

    assert.equal(issueOf(session, 'acme/web', 7).edited?.length, 1);
    const batch = fold(recorded(session)).batches.get('web-7');
    assert.ok(batch);
    const client = createGitHubClient({ exec: ghOver(session.github.fetch).exec });
    const changed = createOrderCheck({
      activity: githubOrderActivity(createGitHubReads(client), client),
      users: ['ann'],
      login: GH_LOGIN,
      filterOf: () => undefined,
    });
    assert.equal(await changed(batch), undefined);
  });

  it('says so when GitHub does not tell of the size it wrote, which is recorded all the same', async () => {
    let wrote = false;
    const session = talkBrewery({
      issues: [ticket(12)],
      instead: (method, url) => {
        if (method === 'PATCH') wrote = true;
        return wrote && url.pathname.endsWith('/issues/12/events')
          ? { status: 502, body: { message: 'the server broke' } }
          : undefined;
      },
    });
    seed(session, grantsOf(['size']));
    const before = recorded(session).length;

    refused(await say(session, 'ticket', 'size', '12', '9'), /#12 was sized.* may ask about it/);

    assert.match(bodyOf(session), /^Size: about 9 changed lines\.$/m);
    assert.match(JSON.stringify(recorded(session).slice(before)), /about 9 changed lines/);
  });
});
