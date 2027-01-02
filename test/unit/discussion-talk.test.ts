// `foedrum talk`, the four commands of a discussion, run in the environment its claude was started
// with: what each writes to its own ticket, what it refuses, and what the rest of Foedrum makes of
// it. GitHub is a fake behind gh: no process starts.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { CliResult } from '../../src/cli/run.ts';
import { readFolded } from '../../src/cli/wait-mark.ts';
import { createOrderCheck } from '../../src/engine/order-changes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderActivity } from '../../src/github/order-activity.ts';
import { githubOrderComments } from '../../src/github/order-text.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import type { Event } from '../../src/schemas/events.ts';
import { ALL_KINDS, grantsOf, REASON } from '../helpers/barkeeper.ts';
import type { BarkeeperSession } from '../helpers/barkeeper-session.ts';
import {
  brewing,
  commentsOf,
  discussing,
  GH_LOGIN,
  issueOf,
  recorded,
  removeBreweries,
  ruled,
  seed,
  storeOf,
  type Talk,
  talkBrewery,
  ticket,
} from '../helpers/discussion.ts';
import { eventBuilders } from '../helpers/events.ts';

afterEach(removeBreweries);

const at = '2026-10-15T12:00:00.000Z';
const MARKER = '<!-- foedrum:["9-1","plan.api.issue"] -->';
const BODY = 'Which store should the queue use?';
const TOKEN = ['ghp', 'A1'.repeat(20)].join('_');

const withTicket = (fields: Parameters<typeof ticket>[1] = {}) =>
  talkBrewery({
    issues: [ticket(12, { body: BODY, ...fields }), ticket(8)],
    targets: { 'acme/web': [ticket(7, { labels: ['foedrum'], body: BODY })] },
  });

const ok = (result: CliResult): CliResult => {
  assert.equal(result.exitCode, 0, result.stderr);
  return result;
};

const bodyOf = (made: BarkeeperSession, number = 12) =>
  issueOf(made, 'acme/brewery', number).body ?? '';

const posted = (made: BarkeeperSession, number = 12) => commentsOf(made, 'acme/brewery', number);

/** What GitHub was asked to change. */
const writes = (made: BarkeeperSession): string[] =>
  made.github.requests.filter((request) => /^(PATCH|POST|PUT|DELETE) (?!\/graphql)/.test(request));

/** Runs `foedrum <argv>` as the Barkeeper does. */
const asBarkeeper = (made: BarkeeperSession, argv: string[]) =>
  made.command(argv, {
    FOEDRUM_SURFACE: 'barkeeper',
    PATH: '/made-up/bin',
    HOME: made.home,
  });

/** One talk command on the ticket #12, which must succeed. */
const talked = (made: BarkeeperSession, ...argv: string[]) =>
  discussing(made, '#12', async (talk) => {
    ok(await talk('read'));
    ok(await talk(...argv));
  });

describe('the four commands of a discussion', () => {
  it('a discussion runs its four commands and is refused every other foedrum command and gh', async () => {
    const made = withTicket({ labels: ['discuss first'] });
    seed(made, [...grantsOf(ALL_KINDS), ...brewing('15-1', { issue: 15 })]);
    const start = await discussing(made, '#12', async (talk, { env }) => {
      ok(await talk('read'));
      ok(await talk('comment', 'why'));
      ok(await talk('rewrite', 'What to build.'));
      ok(await talk('done'));
      const events = recorded(made).length;
      const asked = writes(made).length;
      for (const argv of [
        ['status'],
        ['stuck'],
        ['replay', '15'],
        ['decisions'],
        ['picks'],
        ['note'],
        ['note', 'a note'],
        ['not-now', '8'],
        ['once', 'retry', '15'],
        ['pick', 'retry', '15'],
        ['retry', '15'],
        ['label', '8', 'bug'],
        ['order', '#8'],
        ['grant', 'retry'],
        ['barkeeper', '--json'],
        ['discuss', '8'],
        ['once', 'talk', 'rewrite', 'x'],
        ['talk', 'label', 'bug'],
      ]) {
        const result = await made.command(argv, env);
        assert.notEqual(result.exitCode, 0, `${argv.join(' ')} ran: ${result.stdout}`);
      }
      assert.equal(recorded(made).length, events);
      assert.equal(writes(made).length, asked);
    });
    const allowed = start.settings.permissions?.allow ?? [];
    for (const command of ['foedrum talk read', "foedrum talk comment 'why'"]) {
      assert.ok(ruled(allowed, command), `no allow rule for ${command}`);
    }
    assert.deepEqual(
      allowed.filter((rule) => rule.startsWith('Bash') && !/^Bash\(foedrum talk\b/.test(rule)),
      [],
    );
    assert.equal(start.settings.hooks?.PreToolUse?.[0]?.hooks?.[0]?.onFailure, 'block');
  });

  it('the four commands refuse every other ticket', async () => {
    const made = withTicket({ labels: ['discuss first'] });
    await discussing(made, '#12', async (talk) => {
      for (const argv of [
        ['read', '8'],
        ['comment', '8', 'why'],
        ['rewrite', '8', 'new text'],
        ['done', '8'],
        ['comment', 'why', '--issue', '8'],
      ]) {
        const result = await talk(...argv);
        assert.notEqual(result.exitCode, 0, argv.join(' '));
      }
      assert.deepEqual(writes(made), []);
      ok(await talk('comment', 'why'));
    });
    assert.equal(posted(made).length, 1);
    assert.equal(posted(made, 8).length, 0);

    // Outside a discussion no ticket is bound.
    const env = { PATH: '/made-up/bin', HOME: made.home };
    for (const surface of [env, { ...env, FOEDRUM_SURFACE: 'barkeeper' }]) {
      const result = await made.command(['talk', 'comment', 'why'], surface);
      assert.equal(result.exitCode, 1, result.stdout);
      assert.match(result.stderr, /\bdiscuss/i);
    }
    assert.equal(posted(made).length, 1);
  });

  it('a rewrite replaces the text and, with --title, the title', async () => {
    const made = withTicket();
    await talked(made, 'rewrite', 'Use sqlite.');
    assert.equal(bodyOf(made), 'Use sqlite.');
    assert.equal(issueOf(made, 'acme/brewery', 12).title, 'Ticket 12 of the mail queue');
    await talked(made, 'rewrite', 'Use sqlite.', '--title', 'Keep the queue in sqlite');
    assert.equal(issueOf(made, 'acme/brewery', 12).title, 'Keep the queue in sqlite');
  });

  it('a title of 256 characters, which GitHub takes, is taken', async () => {
    const made = withTicket();
    const title = 'q'.repeat(256);
    await talked(made, 'rewrite', 'Use sqlite.', '--title', title);
    assert.equal(issueOf(made, 'acme/brewery', 12).title, title);
  });

  it('a title typed with \\n is written on one line', async () => {
    const made = withTicket();
    await talked(made, 'rewrite', 'Use sqlite.', '--title', 'Keep the\\nqueue');
    assert.equal(issueOf(made, 'acme/brewery', 12).title, 'Keep the queue');
  });

  it('a rewritten title keeps the mention and the reference the ticket had', async () => {
    const made = withTicket({ body: 'Ask @octocat about #3.' });
    await talked(made, 'rewrite', 'Use sqlite.', '--title', 'Ask @octocat about #3');
    assert.equal(issueOf(made, 'acme/brewery', 12).title, 'Ask @octocat about #3');
  });

  it("a target ticket's rewrite keeps a first line that names a repository", async () => {
    const made = withTicket();
    await discussing(made, 'web#7', async (talk) => {
      ok(await talk('read'));
      ok(await talk('rewrite', 'acme/api\\nNew text.'));
    });
    assert.equal(issueOf(made, 'acme/web', 7).body, 'acme/api\nNew text.');
  });

  it('a discussion of a target ticket checks out no repository its first line names', async () => {
    const made = talkBrewery({
      targets: { 'acme/web': [ticket(7, { body: 'acme/api\nWhich store?' })] },
    });
    const start = await discussing(made, 'web#7');
    const repos = start.checkouts.map(({ repo }) => repo);
    assert.ok(repos.includes('acme/web'), repos.join(', '));
    assert.ok(!repos.includes('acme/api'), repos.join(', '));
  });

  for (const [what, change] of [
    ['text', { body: 'Someone else wrote this.' }],
    ['title', { title: 'Another title' }],
  ] as const) {
    it(`a rewrite is refused when the ticket's ${what} changed since it was last read`, async () => {
      const made = withTicket();
      await discussing(made, '#12', async (talk) => {
        ok(await talk('read'));
        const found = issueOf(made, 'acme/brewery', 12);
        Object.assign(found, change);
        const refused = await talk('rewrite', 'Use sqlite.');
        assert.notEqual(refused.exitCode, 0, refused.stdout);
        assert.match(refused.stderr, /foedrum talk read/);
        assert.notEqual(found.body, 'Use sqlite.');
        ok(await talk('read'));
        ok(await talk('rewrite', 'Use sqlite.'));
      });
      assert.equal(bodyOf(made), 'Use sqlite.');
    });
  }

  for (const [what, issue, repo, batchId, order] of [
    ['a Brewery issue', '#12', 'acme/brewery', '12-1', { issue: 12 }],
    ['a target issue', 'web#7', 'acme/web', 'web-7', { issue: 7, repo: 'acme/web' }],
  ] as const) {
    it(`a rewrite is refused while an order of the ticket runs, ${what}`, async () => {
      const made = withTicket();
      seed(made, brewing(batchId, order));
      await discussing(made, issue, async (talk) => {
        ok(await talk('read'));
        const result = await talk('rewrite', 'Use sqlite.');
        assert.notEqual(result.exitCode, 0, result.stdout);
        assert.match(result.stderr, /\brun(s|ning)?\b/i);
      });
      assert.equal(issueOf(made, repo, order.issue).body, BODY);
    });
  }

  it('a running order of the Brewery issue of the same number holds no rewrite of a target issue', async () => {
    const made = withTicket();
    seed(made, brewing('7-1', { issue: 7 }));
    await discussing(made, 'web#7', async (talk) => {
      ok(await talk('read'));
      ok(await talk('rewrite', 'Use sqlite.'));
    });
    assert.equal(issueOf(made, 'acme/web', 7).body, 'Use sqlite.');
  });

  /** Stops an order of web#7 and gives what the order check says of its issue. */
  const stoppedOrder = (made: BarkeeperSession) => {
    const order = { issue: 7, repo: 'acme/web' };
    const reason = {
      kind: 'attempts_exhausted',
      stepId: 'brew',
      attempts: 2,
      lastReason: 'red',
    } as const;
    seed(made, [
      ...brewing('web-7', order),
      eventBuilders['batch.stuck']({
        batchId: 'web-7',
        reason,
        options: ['retry', 'cancel'],
        at,
      }),
    ]);
    const client = createGitHubClient({
      exec: made.exec,
      hostname: 'github.com',
      cwd: made.brewery,
    });
    const check = createOrderCheck({
      activity: githubOrderActivity(createGitHubReads(client), client),
      users: ['ann'],
      login: GH_LOGIN,
      filterOf: () => ({ labels: ['foedrum'] }),
    });
    return async () => {
      const store = openSqliteEventStore(storeOf(made), { readOnly: true });
      try {
        const { state } = await readFolded(undefined, store);
        const batch = state.batches.get('web-7');
        assert.ok(batch);
        return await check(batch);
      } finally {
        store.close();
      }
    };
  };

  it('a rewrite of a ticket whose order is stopped is taken, and the order check does not ask about it', async () => {
    const made = withTicket();
    const changed = stoppedOrder(made);
    assert.equal(await changed(), undefined);
    await discussing(made, 'web#7', async (talk) => {
      ok(await talk('read'));
      ok(await talk('rewrite', 'Use sqlite.', '--title', 'Keep the queue in sqlite'));
    });
    assert.equal(issueOf(made, 'acme/web', 7).body, 'Use sqlite.');
    assert.equal(issueOf(made, 'acme/web', 7).title, 'Keep the queue in sqlite');
    assert.equal(await changed(), undefined);
  });

  it('an approved rewrite does not approve a comment another left before it', async () => {
    const made = withTicket();
    const changed = stoppedOrder(made);
    made.github.comments.set('acme/web#7', [{ id: 10, author: 'mallory', body: 'Also mine.' }]);
    const asked = async () =>
      (await changed())?.changes.map((change) => [
        change.what,
        change.what === 'comment' ? change.comment : undefined,
        change.by,
      ]);
    assert.deepEqual(await asked(), [['comment', 10, 'mallory']]);
    await discussing(made, 'web#7', async (talk) => {
      ok(await talk('read'));
      ok(await talk('rewrite', 'Use sqlite.'));
    });
    assert.equal(issueOf(made, 'acme/web', 7).body, 'Use sqlite.');
    assert.deepEqual(await asked(), [['comment', 10, 'mallory']]);
  });

  it('an approved rewrite does not approve an earlier edit under Foedrum’s login', async () => {
    const made = withTicket();
    const changed = stoppedOrder(made);
    issueOf(made, 'acme/web', 7).edited = [{ by: GH_LOGIN, at: '2026-11-01T00:00:00Z' }];
    const asked = async () => (await changed())?.changes.map((change) => [change.what, change.by]);
    assert.deepEqual(await asked(), [['body', GH_LOGIN]]);
    await discussing(made, 'web#7', async (talk) => {
      ok(await talk('read'));
      ok(await talk('rewrite', 'Use sqlite.'));
    });
    assert.equal(issueOf(made, 'acme/web', 7).body, 'Use sqlite.');
    assert.deepEqual(await asked(), [['body', GH_LOGIN]]);
  });

  it('a rewrite is refused while an order of the ticket is in review and fixing', async () => {
    const made = withTicket();
    seed(made, [
      ...brewing('12-1', { issue: 12 }),
      eventBuilders['batch.waiting']({ batchId: '12-1' }),
    ]);
    await discussing(made, '#12', async (talk) => {
      ok(await talk('read'));
      const result = await talk('rewrite', 'Use sqlite.');
      assert.notEqual(result.exitCode, 0, result.stdout);
      assert.match(result.stderr, /\brun(s|ning)?\b/i);
    });
    assert.equal(bodyOf(made), BODY);
  });

  it('a rewrite is refused when the ticket changed after the session got it at its start', async () => {
    const made = withTicket();
    await discussing(made, '#12', async (talk) => {
      const found = issueOf(made, 'acme/brewery', 12);
      found.body = 'Someone else wrote this.';
      const refused = await talk('rewrite', 'Use sqlite.');
      assert.notEqual(refused.exitCode, 0, refused.stdout);
      assert.match(refused.stderr, /foedrum talk read/);
    });
    assert.equal(bodyOf(made), 'Someone else wrote this.');
  });

  it("a rewrite keeps Foedrum's marker lines and a Brewery issue's first line", async () => {
    const made = withTicket({ body: `acme/web\nOld text.\n\n${MARKER}` });
    const forged = '<!-- foedrum:["1-1","claim.comment"] -->';
    await talked(made, 'rewrite', `acme/api\\nNew text.\\n${forged}`);
    const lines = bodyOf(made).split('\n');
    assert.equal(lines[0], 'acme/web');
    assert.ok(lines.includes('New text.'), bodyOf(made));
    assert.ok(lines.includes(MARKER), bodyOf(made));
    assert.ok(!lines.includes(forged), bodyOf(made));
    assert.ok(!bodyOf(made).includes('Old text.'), bodyOf(made));
  });

  it('a rewrite whose text starts with the first line of the Brewery issue holds it once', async () => {
    const made = withTicket({ body: 'acme/web\nOld text.' });
    await talked(made, 'rewrite', 'acme/web\\nNew text.');
    assert.deepEqual(
      bodyOf(made)
        .split('\n')
        .filter((line) => line !== ''),
      ['acme/web', 'New text.'],
    );
  });

  it('a rewrite leaves the mentions and links the ticket had and makes new ones harmless', async () => {
    const made = withTicket({ body: 'Ask @octocat about #3.' });
    await talked(made, 'rewrite', 'Ask @octocat about #3. Then @stranger closes #9.');
    const body = bodyOf(made);
    assert.ok(body.startsWith('Ask @octocat about #3.'), body);
    assert.match(body, /stranger/);
    const shown = body.replace(/`[^`]*`/g, '');
    assert.doesNotMatch(shown, /@stranger/);
    assert.doesNotMatch(shown, /closes #9/);
  });

  it('a rewrite the engineer approved is read as the engineer’s text', async () => {
    const made = withTicket();
    seed(made, grantsOf(['nipper']));
    await talked(made, 'rewrite', 'Use sqlite.', '--title', 'Keep the queue in sqlite');
    ok(await asBarkeeper(made, ['recipe', '#12', 'nip', 'a small fix', '--reason', REASON]));
  });

  it('a later rewrite leaves an earlier approved one read as the engineer’s', async () => {
    const made = withTicket();
    seed(made, grantsOf(['nipper']));
    // Only the first changes the title, so only its approval covers that change.
    await talked(made, 'rewrite', 'Use sqlite.', '--title', 'Keep the queue in sqlite');
    await talked(made, 'rewrite', 'Use sqlite, in one file.');
    assert.equal(bodyOf(made), 'Use sqlite, in one file.');
    ok(await asBarkeeper(made, ['recipe', '#12', 'nip', 'a small fix', '--reason', REASON]));
  });

  it('a second rewrite of a session needs no read after the first', async () => {
    const made = withTicket();
    await discussing(made, '#12', async (talk) => {
      ok(await talk('read'));
      ok(await talk('rewrite', 'Use sqlite.', '--title', 'Keep the queue in sqlite'));
      ok(await talk('rewrite', 'Use sqlite, in one file.'));
    });
    assert.equal(bodyOf(made), 'Use sqlite, in one file.');
  });

  it('a rewrite GitHub took says so when what follows fails, and needs no read before the next', async () => {
    let breaks = true;
    let down = false;
    let now = Date.UTC(2027, 0, 1);
    const made = talkBrewery({
      issues: [ticket(12, { body: BODY })],
      // Two edits at one time are one to whoever reads them.
      clock: () => {
        now += 1000;
        return new Date(now);
      },
      instead: (method, url) => {
        if (down) return { status: 502, body: { message: 'the server broke' } };
        down = breaks && method === 'PATCH' && url.pathname.endsWith('/issues/12');
        return undefined;
      },
    });
    await discussing(made, '#12', async (talk) => {
      const before = recorded(made).length;
      const { exitCode, stderr } = await talk('rewrite', 'Use sqlite.');
      breaks = false;
      down = false;
      assert.equal(exitCode, 1);
      assert.match(stderr, /#12 was rewritten but not recorded/);
      assert.equal(bodyOf(made), 'Use sqlite.');
      assert.equal(recorded(made).length, before);
      ok(await talk('rewrite', 'Use sqlite, in one file.'));
    });
    assert.equal(bodyOf(made), 'Use sqlite, in one file.');
  });

  it('a rewrite changes nothing when the login it would be recorded under cannot be read', async () => {
    let down = false;
    const made = talkBrewery({
      issues: [ticket(12, { body: BODY })],
      instead: (_method, url) =>
        down && url.pathname === '/user'
          ? { status: 502, body: { message: 'the server broke' } }
          : undefined,
    });
    await discussing(made, '#12', async (talk) => {
      down = true;
      assert.equal((await talk('rewrite', 'Use sqlite.')).exitCode, 1);
    });
    assert.equal(bodyOf(made), BODY);
  });

  it('an edit another makes while a rewrite runs is not read as the engineer’s', async () => {
    const made: BarkeeperSession = talkBrewery({
      issues: [ticket(12, { body: BODY })],
      // Between the rewrite's two reads of the ticket's changes: as GitHub takes the write.
      instead: (method, url) => {
        if (method === 'PATCH' && url.pathname.endsWith('/issues/12')) {
          const found = issueOf(made, 'acme/brewery', 12);
          found.edited = [...(found.edited ?? []), { by: 'mallory', at: '2027-02-01T00:00:00Z' }];
        }
        return undefined;
      },
    });
    seed(made, grantsOf(['nipper']));
    await talked(made, 'rewrite', 'Use sqlite.');
    assert.equal(bodyOf(made), 'Use sqlite.');
    const result = await asBarkeeper(made, [
      'recipe',
      '#12',
      'nip',
      'a small fix',
      '--reason',
      REASON,
    ]);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /\bmallory\b/);
  });

  it('an edit by another after an approved rewrite is not read as the engineer’s', async () => {
    const made = withTicket();
    seed(made, grantsOf(['nipper']));
    await talked(made, 'rewrite', 'Use sqlite.');
    issueOf(made, 'acme/brewery', 12).edited?.push({ by: 'mallory', at: '2027-02-01T00:00:00Z' });
    const result = await asBarkeeper(made, [
      'recipe',
      '#12',
      'nip',
      'a small fix',
      '--reason',
      REASON,
    ]);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /\bmallory\b/);
  });

  it('an edit under Foedrum’s login that the engineer did not approve is not read as theirs', async () => {
    const made = withTicket();
    seed(made, grantsOf(['nipper']));
    await talked(made, 'rewrite', 'Use sqlite.');
    issueOf(made, 'acme/brewery', 12).edited?.push({ by: GH_LOGIN, at: '2027-02-01T00:00:00Z' });
    const result = await asBarkeeper(made, [
      'recipe',
      '#12',
      'nip',
      'a small fix',
      '--reason',
      REASON,
    ]);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, new RegExp(`\\b${GH_LOGIN}\\b`));
  });

  it('a comment is posted on its ticket and recorded', async () => {
    const made = withTicket();
    const before = recorded(made).length;
    await talked(made, 'comment', 'The queue lives in sqlite.');
    const [comment = ''] = posted(made);
    assert.ok(comment.startsWith('The queue lives in sqlite.'), comment);
    assert.ok(recorded(made).length > before, 'nothing was recorded');
  });

  it('a comment of the Barkeeper is never read as a maintainer’s', async () => {
    const made = withTicket();
    await talked(made, 'comment', 'The queue lives in sqlite.');
    assert.equal(posted(made).length, 1);
    const client = createGitHubClient({
      exec: made.exec,
      hostname: 'github.com',
      cwd: made.brewery,
    });
    const read = githubOrderComments(createGitHubReads(client), 'acme/brewery', GH_LOGIN, ['ann']);
    assert.deepEqual(await read([{ issue: 12 }]), []);
  });

  it('nip refuses a ticket with a comment of the Barkeeper, unless the engineer asks through once', async () => {
    const made = withTicket();
    seed(made, grantsOf(['nipper']));
    await talked(made, 'comment', 'The queue lives in sqlite.');
    const argv = ['recipe', '#12', 'nip', 'a small fix', '--reason', REASON];
    const refused = await asBarkeeper(made, argv);
    assert.notEqual(refused.exitCode, 0, refused.stdout);
    assert.match(refused.stderr, /comment/i);
    assert.match(refused.stderr, /Barkeeper/);
    ok(await asBarkeeper(made, ['once', ...argv]));
  });

  it('done takes off discuss first and no other label', async () => {
    const made = withTicket({ labels: ['bug', 'discuss first', 'needs-refinement'] });
    // A sub-order of the same number in another repository does not make this ticket one.
    seed(made, [
      eventBuilders['batch.ordered']({ batchId: '90-1', order: { issue: 90 }, routeBy: at }),
      eventBuilders['order.decomposed']({
        batchId: '90-1',
        subOrders: [{ issue: 12, repo: 'acme/web' }],
        dependencies: [],
      }),
    ]);
    await talked(made, 'done');
    assert.deepEqual(issueOf(made, 'acme/brewery', 12).labels, ['bug', 'needs-refinement']);
  });

  it('done takes off discuss first as GitHub spells it, in other capitals', async () => {
    const made = withTicket({ labels: ['bug', 'Discuss First'] });
    await talked(made, 'done');
    assert.deepEqual(issueOf(made, 'acme/brewery', 12).labels, ['bug']);
  });

  it('done asks before it takes needs-refinement off a sub-order', async () => {
    // The Brewery sub-issue of a plan's part for a target: its label tells it is one.
    const made = talkBrewery({
      issues: [ticket(91, { labels: ['bug', 'needs-refinement', 'foedrum:sub-order'] })],
    });
    seed(made, [
      eventBuilders['batch.ordered']({ batchId: '90-1', order: { issue: 90 }, routeBy: at }),
      eventBuilders['order.decomposed']({
        batchId: '90-1',
        subOrders: [{ issue: 91, repo: 'acme/web' }],
        dependencies: [],
      }),
    ]);
    let said = '';
    const start = await discussing(made, '#91', async (talk) => {
      said = ok(await talk('done')).stdout;
    });
    assert.ok(
      ruled(start.settings.permissions?.ask ?? [], 'foedrum talk done'),
      'done does not ask',
    );
    assert.match(said, /\bpart can now start\b/);
    assert.deepEqual(issueOf(made, 'acme/brewery', 91).labels, ['bug', 'foedrum:sub-order']);
  });

  it('a talk that stops halfway leaves both labels on', async () => {
    const made = withTicket({ labels: ['discuss first', 'needs-refinement'] });
    await talked(made, 'comment', 'Stopped here.');
    assert.deepEqual(issueOf(made, 'acme/brewery', 12).labels, [
      'discuss first',
      'needs-refinement',
    ]);
  });
});

describe('a text of a discussion', () => {
  it('a text is taken as an argument and never from a file', async () => {
    const made = withTicket();
    writeFileSync(join(made.brewery, 'notes.md'), 'held in the file');
    await discussing(made, '#12', async (talk) => {
      for (const argv of [
        ['comment', '--file', 'notes.md'],
        ['comment', '--body-file', 'notes.md'],
        ['rewrite', '--file', 'notes.md'],
      ]) {
        const result = await talk(...argv);
        assert.notEqual(result.exitCode, 0, argv.join(' '));
      }
      assert.deepEqual(writes(made), []);
      ok(await talk('comment', 'notes.md'));
    });
    const [comment = ''] = posted(made);
    assert.ok(comment.startsWith('notes.md'), comment);
    assert.ok(!comment.includes('held in the file'), comment);
  });

  it('a text with a heading, a checklist and a code block typed with \\n is written on separate lines', async () => {
    const made = withTicket();
    const typed = '## Why\\n\\n- [ ] one\\n- [ ] two\\n\\n```js\\nrun();\\n```';
    const lines = ['## Why', '', '- [ ] one', '- [ ] two', '', '```js', 'run();', '```'].join('\n');
    await talked(made, 'comment', typed);
    await talked(made, 'rewrite', typed);
    assert.ok(posted(made)[0]?.startsWith(lines), posted(made)[0]);
    assert.equal(bodyOf(made), lines);
  });

  it('a text turns \\\\ into a backslash, which starts no line break', async () => {
    const made = withTicket();
    await talked(made, 'comment', 'C:\\\\new and a\\\\\\nb');
    assert.ok(posted(made)[0]?.startsWith('C:\\new and a\\\nb'), posted(made)[0]);
  });

  it('a text in single quotes with a $, a backtick, a brace and a star is written to the letter', async () => {
    const made = withTicket();
    const text = "it's $HOME, `id`, {a,b} and *.ts";
    await talked(made, 'comment', text);
    assert.ok(posted(made)[0]?.startsWith(text), posted(made)[0]);
  });

  for (const [command, argv] of [
    ['comment', (text: string) => ['comment', text]],
    ['rewrite', (text: string) => ['rewrite', text]],
    ['rewrite --title', (text: string) => ['rewrite', 'Use sqlite.', '--title', text]],
  ] as const) {
    it(`a text that looks like it holds a secret is refused, by ${command}`, async () => {
      const made = withTicket();
      await discussing(made, '#12', async (talk: Talk) => {
        ok(await talk('read'));
        const result = await talk(...argv(`the key is ${TOKEN}`));
        assert.notEqual(result.exitCode, 0, result.stdout);
        assert.match(result.stderr, /secret/i);
        assert.ok(!result.stderr.includes(TOKEN), result.stderr);
        assert.deepEqual(writes(made), []);
      });
    });
  }

  it('mentions, closing keywords and issue links of a comment are made harmless', async () => {
    const made = withTicket();
    await talked(
      made,
      'comment',
      'Thanks @octocat. This closes #3, see acme/api#4 and https://github.com/acme/api/issues/5 now.',
    );
    const [comment = ''] = posted(made);
    assert.match(comment, /Thanks .*octocat/);
    const shown = comment.replace(/`[^`]*`/g, '');
    assert.doesNotMatch(shown, /@octocat/);
    assert.doesNotMatch(shown, /closes #3/);
    assert.doesNotMatch(shown, /acme\/api#4/);
    assert.ok(!shown.includes('https://github.com/acme/api/issues/5'), comment);
  });
});
