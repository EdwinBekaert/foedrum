// The edges of `foedrum ticket`, `milestone close` and `file --missed-in`. Through the CLI as the
// Barkeeper's session or a person runs it, on a fake GitHub behind gh: no process starts.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CliContext, CliResult } from '../../src/cli/run.ts';
import { runMilestone, runTicket } from '../../src/cli/ticket-commands.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { append, BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { githubWith, issueDesk } from '../helpers/barkeeper-issues.ts';
import type { BarkeeperSession } from '../helpers/barkeeper-session.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import {
  brewing,
  inTags,
  issueOf,
  outsideTags,
  recorded,
  removeBreweries,
  seed,
  talkBrewery,
  ticket,
} from '../helpers/discussion.ts';
import { eventBuilders, rightRevokedEvent } from '../helpers/events.ts';
import type { FakeApiIssue } from '../helpers/fake-github-api.ts';
import { reviewDone, verdictBrewery, webSetup } from '../helpers/review-verdict.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

afterEach(removeBreweries);

const NEXT = { number: 2, title: 'Next quarter' };

interface Setup {
  brewery?: FakeApiIssue[];
  web?: FakeApiIssue[];
  instead?: NonNullable<Parameters<typeof talkBrewery>[0]>['instead'];
}

const made = ({ brewery = [], web = [], instead }: Setup = {}): BarkeeperSession =>
  talkBrewery(
    {
      issues: brewery,
      targets: { 'acme/web': web },
      milestones: { 'acme/brewery': [{ ...NEXT }], 'acme/web': [{ ...NEXT }] },
      ...(instead === undefined ? {} : { instead }),
    },
    { repositories: { 'acme/web': repositoryConfig({ alias: 'web' }) } },
  );

const environment = (session: BarkeeperSession) => ({
  PATH: '/made-up/bin',
  HOME: session.home,
});

const barkeeper = (session: BarkeeperSession, ...argv: string[]) =>
  session.command(argv, { ...environment(session), FOEDRUM_SURFACE: 'barkeeper' });

const say = (session: BarkeeperSession, ...argv: string[]) =>
  barkeeper(session, ...argv, '--reason', REASON);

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

describe('what foedrum ticket prints', () => {
  it('a line longer than a part is printed whole across the parts', async () => {
    const session = made({ brewery: [ticket(12, { body: 'Z'.repeat(45_000) })] });

    const first = ok(await barkeeper(session, 'ticket', 'read', '12')).stdout;
    const parts = Number(/part 1 of (\d+)/.exec(first)?.[1]);
    const printed = [first];
    for (let part = 2; part <= parts; part += 1) {
      printed.push(
        ok(await barkeeper(session, 'ticket', 'read', '12', '--part', String(part))).stdout,
      );
    }

    assert.ok(parts > 1, `${parts} parts`);
    assert.equal(
      printed.map(inTags).join('').match(/Z/g)?.length,
      45_000,
      'letters were lost or printed twice',
    );
    for (const part of printed) assert.ok(part.length < 30_000, `${part.length} characters`);
  });

  it('a read ends with no line on who typed it, which a change does', async () => {
    const session = made({ brewery: [ticket(12)] });
    seed(session, grantsOf(['size']));

    const read = ok(await say(session, 'ticket', 'read', '12')).stdout;
    const listed = ok(await say(session, 'ticket', 'list', '--milestone', NEXT.title)).stdout;
    const changed = ok(await say(session, 'ticket', 'size', '12', '5')).stdout;

    assert.doesNotMatch(read, /by barkeeper/);
    assert.doesNotMatch(listed, /by barkeeper/);
    assert.match(changed, /by barkeeper\n$/);
  });

  it('a list of a milestone with no open issue says so, and lists no pull request', async () => {
    const session = made({ brewery: [ticket(5, { milestone: NEXT, pullRequest: true })] });

    const { stdout } = ok(await barkeeper(session, 'ticket', 'list', '--milestone', NEXT.title));

    assert.equal(stdout, 'no open issue is in the milestone Next quarter\n');
  });

  it('a Brewery that names itself under repositories lists its issue once', async () => {
    const session = talkBrewery(
      {
        issues: [ticket(5, { milestone: NEXT })],
        milestones: { 'acme/brewery': [{ ...NEXT }] },
      },
      { repositories: { 'acme/brewery': repositoryConfig({ alias: 'own' }) } },
    );

    const { stdout } = ok(await barkeeper(session, 'ticket', 'list', '--milestone', NEXT.title));

    assert.equal(outsideTags(stdout).match(/, waits for nothing:$/gm)?.length, 1, stdout);
  });

  it("a blocker of a target repository's issue is named by that repository's alias", async () => {
    const session = made({ web: [ticket(7, { milestone: NEXT, blockedBy: [8] }), ticket(8)] });

    const { stdout } = ok(await barkeeper(session, 'ticket', 'list', '--milestone', NEXT.title));

    assert.match(outsideTags(stdout), /^web#7, waits for web#8:$/m);
  });

  it('a list names an issue GitHub gives no title of', async () => {
    const untitled = ticket(5, { milestone: NEXT });
    delete untitled.title;
    const session = made({ brewery: [untitled] });

    const { stdout } = ok(await barkeeper(session, 'ticket', 'list', '--milestone', NEXT.title));

    assert.match(stdout, /^#5, waits for nothing:$/m);
  });

  it('a milestone no repository has is refused', async () => {
    const session = made();

    refused(await barkeeper(session, 'ticket', 'list', '--milestone', 'Never'), /Never/);
    refused(await say(session, 'once', 'milestone', 'close', 'Never'), /Never/);
    assert.deepEqual(writes(session), []);
  });
});

describe('what foedrum ticket refuses', () => {
  it('a pull request and a number GitHub has no issue of are no tickets', async () => {
    const session = made({ brewery: [ticket(5, { pullRequest: true })] });
    seed(session, grantsOf(['size']));

    refused(await barkeeper(session, 'ticket', 'read', '5'), /no ticket #5/);
    refused(await barkeeper(session, 'ticket', 'read', '99'), /no ticket #99/);
    refused(await say(session, 'ticket', 'size', '5', '9'), /no ticket #5/);
    refused(await say(session, 'ticket', 'rewrite', '5', 'New text.'), /pull request/);
    assert.deepEqual(writes(session), []);
  });

  it('a size of the Barkeeper without its reason is refused', async () => {
    const session = made({ brewery: [ticket(12)] });
    seed(session, grantsOf(['size']));

    refused(await barkeeper(session, 'ticket', 'size', '12', '9'), /--reason/);
    assert.deepEqual(writes(session), []);
  });

  it('a command of a ticket or a milestone takes no pick, which would run it', async () => {
    const session = made({ brewery: [ticket(12)] });
    ok(await barkeeper(session, 'ticket', 'read', '12'));

    for (const argv of [
      ['ticket', 'rewrite', '12', 'New text.'],
      ['milestone', 'close', NEXT.title],
    ]) {
      refused(await say(session, 'pick', ...argv), /cannot be picked/);
    }
    assert.deepEqual(writes(session), []);
  });

  it('a milestone whose labels cannot be read is not set through once either', async () => {
    const session = made({
      web: [ticket(7)],
      instead: (method, url) =>
        method === 'GET' && url.pathname.endsWith('/repos/acme/web/issues/7')
          ? { status: 502, body: { message: 'the server broke' } }
          : undefined,
    });

    const result = await say(session, 'once', 'ticket', 'milestone', 'web#7', NEXT.title);

    assert.equal(result.exitCode, 1, result.stdout);
    assert.deepEqual(writes(session), []);
  });

  it('a right taken back while GitHub is written to is told to the caller', async () => {
    const session: BarkeeperSession = made({
      brewery: [ticket(12)],
      instead: (method) => {
        if (method === 'PATCH') seed(session, [rightRevokedEvent({ kind: 'size' })]);
        return undefined;
      },
    });
    seed(session, grantsOf(['size']));

    refused(await say(session, 'ticket', 'size', '12', '9'), /size/);
    assert.match(bodyOf(session), /^Size: about 9 changed lines\.$/m);
  });

  it('a Brewery that names no repository of its own sizes and files in its targets', async () => {
    const session = talkBrewery(
      { login: 'ann', targets: { 'acme/web': [ticket(7)] } },
      { brewery: undefined, repositories: { 'acme/web': repositoryConfig({ alias: 'web' }) } },
    );
    seed(session, grantsOf(['size', 'file']));

    ok(await say(session, 'ticket', 'size', 'web#7', '9'));
    ok(await say(session, 'file', 'It broke', 'Wrong.', '--repo', 'web', '--missed-in', 'web#31'));

    assert.match(issueOf(session, 'acme/web', 7).body ?? '', /^Size: about 9 changed lines\.$/m);
    assert.match(
      session.github.issues['acme/web']?.at(-1)?.body ?? '',
      /^Missed in acme\/web#31$/m,
    );
  });

  it('nothing reaches GitHub where nothing can', async () => {
    const context = { config: () => breweryConfig() } as unknown as CliContext;

    refused(
      await runTicket({ command: 'ticket', action: 'list', milestone: 'Next' }, context),
      /nothing here reaches GitHub/,
    );
    refused(
      await runMilestone({ command: 'milestone', action: 'close', name: 'Next' }, context),
      /nothing here reaches GitHub/,
    );
  });
});

describe('which tickets count as ordered', () => {
  const at = '2026-10-15T12:00:00.000Z';

  it("the Brewery issue of a claimed issue's stopped batch asks the engineer", async () => {
    const session = made({ brewery: [ticket(20)] });
    seed(session, [
      ...grantsOf(['size']),
      ...brewing('web-7', { issue: 7, repo: 'acme/web' }),
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'web-7', effect: 'order.issue' }),
        result: 20,
      }),
      eventBuilders['batch.stuck']({
        batchId: 'web-7',
        reason: { kind: 'attempts_exhausted', stepId: 'brew', attempts: 2, lastReason: 'red' },
        options: ['retry', 'cancel'],
        at,
      }),
    ]);

    refused(await say(session, 'ticket', 'size', '20', '9'), /it is ordered/);
    assert.deepEqual(writes(session), []);
  });

  it('a sub-order recorded as merged with no batch of its own is sized with the right', async () => {
    const session = made({ brewery: [ticket(92, { labels: ['foedrum:sub-order'] })] });
    seed(session, [
      ...grantsOf(['size']),
      eventBuilders['batch.ordered']({ batchId: '90-1', order: { issue: 90 }, routeBy: at }),
      eventBuilders['order.decomposed']({
        batchId: '90-1',
        subOrders: [{ issue: 92, repo: 'acme/web' }],
      }),
      subOrderMerged(92, 'https://github.com/acme/web/pull/9', '90-1'),
    ]);

    ok(await say(session, 'ticket', 'size', '92', '9'));

    assert.match(bodyOf(session, 92), /^Size: about 9 changed lines\.$/m);
  });
});

describe('what foedrum ticket size writes', () => {
  it('an empty text becomes the Size line, of one line in the singular', async () => {
    const session = made({ brewery: [ticket(12, { body: '' })] });
    seed(session, grantsOf(['size']));

    ok(await say(session, 'ticket', 'size', '12', '1'));

    assert.equal(bodyOf(session), 'Size: about 1 changed line.');
  });

  it('of two Size lines the last one is replaced', async () => {
    const session = made({
      brewery: [ticket(12, { body: 'Size: of the queue is unknown.\n\nSize: 250 changed lines.' })],
    });
    seed(session, grantsOf(['size']));

    ok(await say(session, 'ticket', 'size', '12', '9'));

    assert.equal(bodyOf(session), 'Size: of the queue is unknown.\n\nSize: about 9 changed lines.');
  });

  it('an old size line that looks like a secret stays out of the log', async () => {
    const key = ['ghp', 'A1'.repeat(20)].join('_');
    const session = made({ brewery: [ticket(12, { body: `Size: ${key}` })] });
    seed(session, grantsOf(['size']));
    const before = recorded(session).length;

    ok(await say(session, 'ticket', 'size', '12', '9'));

    const added = JSON.stringify(recorded(session).slice(before));
    assert.match(added, /left out/);
    assert.ok(!added.includes(key), added);
  });

  it('a person sets a size with no right and no yes', async () => {
    const session = made({ brewery: [ticket(12, { labels: ['recipe:pale'] })] });

    ok(await session.command(['ticket', 'size', '12', '9'], environment(session)));

    assert.match(bodyOf(session), /^Size: about 9 changed lines\.$/m);
  });
});

describe('what --missed-in takes', () => {
  const filing = (): BarkeeperSession => {
    const session = talkBrewery({ login: 'ann' });
    seed(session, grantsOf(['file']));
    return session;
  };
  const file = (session: BarkeeperSession, missed: string) =>
    say(session, 'file', 'It broke', 'The price is wrong.', '--missed-in', missed);

  it('a URL of another host or of another repository files nothing', async () => {
    const session = filing();

    refused(await file(session, 'https://example.com/acme/web/pull/31'), /example\.com/);
    refused(await file(session, 'https://github.com/other/web/pull/31'), /no repository/);
    assert.deepEqual(session.github.issues['acme/brewery'] ?? [], []);
  });

  it('the same words about another pull request file another ticket', async () => {
    const session = filing();

    ok(await file(session, 'web#31'));
    ok(await file(session, 'web#32'));
    const again = ok(await file(session, 'web#31'));

    assert.match(again.stdout, /filed already/);
    assert.equal(session.github.issues['acme/brewery']?.length, 2);
  });

  const w = verdictBrewery();

  it('only the issue Foedrum filed counts when its author is not in users', async () => {
    await w.reviewedWith(reviewDone());
    w.fields = { users: ['carol'] };
    w.f.setup = webSetup(w.f.dir.path, { users: ['carol'] });
    append(w.f.store, grantsOf(['file']));
    const github = githubWith('acme/web', [89]);
    const filing = async (title: string, ...missed: string[]) =>
      ok(
        await w.cli(
          ['file', title, 'The price is wrong.', '--repo', 'web', ...missed, '--reason', REASON],
          {
            surface: BARKEEPER,
            claims: () => github.host,
            issueMarks: () => ({ ...issueDesk(github), ...github.marks('ann') }),
          },
        ),
      );
    await filing('It broke', '--missed-in', `web#${w.number()}`);
    // A ticket the ledger holds no miss of, beside the one it does.
    await filing('Something else');
    const [filed] = github.opened('acme/web');
    const number = filed?.number ?? 0;
    const read = {
      labels: [],
      title: 'It broke',
      body: github.issue('acme/web', number).body ?? '',
      created: '2026-10-18T00:00:00.000Z',
    };
    const web = w.f.api.issues['acme/web'] ?? [];
    w.f.api.issues['acme/web'] = web;
    // The same text in a second issue, which Foedrum did not file.
    web.push({ ...read, number, author: 'ann' }, { ...read, number: number + 1, author: 'dave' });

    await w.serve();

    assert.deepEqual(
      eventsOf(w.f.store).flatMap((event) =>
        event.type === 'pull_request.missed' ? [event.issue] : [],
      ),
      [number],
    );
  });
});
