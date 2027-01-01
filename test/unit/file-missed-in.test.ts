// `foedrum file --missed-in <pull-request>`: the line the filed ticket names its pull request with,
// and the miss it counts. Through the CLI as the session runs it, on a fake GitHub behind gh: no
// process starts.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CliResult } from '../../src/cli/run.ts';
import { append, BARKEEPER, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { githubWith, issueDesk } from '../helpers/barkeeper-issues.ts';
import type { BarkeeperSession } from '../helpers/barkeeper-session.ts';
import { removeBreweries, seed, talkBrewery } from '../helpers/discussion.ts';
import { reviewDone, verdictBrewery, webSetup } from '../helpers/review-verdict.ts';

afterEach(removeBreweries);

const ok = (result: CliResult): void => assert.equal(result.exitCode, 0, result.stderr);

/** A Brewery whose gh login is in `users`, as the engineer's is, and may file. */
const filing = (): BarkeeperSession => {
  const made = talkBrewery({ login: 'ann' });
  seed(made, grantsOf(['file']));
  return made;
};

const file = (made: BarkeeperSession, ...argv: string[]) =>
  made.command(['file', 'It broke', 'The price is wrong.', ...argv, '--reason', REASON], {
    PATH: '/made-up/bin',
    HOME: made.home,
    FOEDRUM_SURFACE: 'barkeeper',
  });

const filed = (made: BarkeeperSession, repo: string) => made.github.issues[repo] ?? [];

describe('a ticket filed for a problem a review missed', () => {
  const w = verdictBrewery();

  it('a filed ticket names the pull request its problem was missed in, and counts as a miss', async () => {
    await w.reviewedWith(reviewDone());
    // From here on gh's login, which the ticket is filed under, is not in `users`.
    w.fields = { users: ['carol'] };
    w.f.setup = webSetup(w.f.dir.path, { users: ['carol'] });
    append(w.f.store, grantsOf(['file']));
    const github = githubWith('acme/web', [89]);

    ok(
      await w.cli(
        [
          'file',
          'It broke',
          'The price is wrong.',
          ...['--repo', 'web', '--missed-in', `web#${w.number()}`, '--reason', REASON],
        ],
        {
          surface: BARKEEPER,
          claims: () => github.host,
          issueMarks: () => ({ ...issueDesk(github), ...github.marks('ann') }),
        },
      ),
    );

    const [issue, ...others] = github.opened('acme/web');
    assert.deepEqual(others, []);
    assert.equal(issue?.title, 'It broke');
    assert.deepEqual(github.issue('acme/web', issue?.number ?? 0).labels, []);
    const body = issue?.body ?? '';
    assert.ok(body.includes('The price is wrong.'), body);
    assert.ok(body.split('\n').includes(`Missed in acme/web#${w.number()}`), body);

    // The filed ticket, as serve reads it on GitHub.
    const web = w.f.api.issues['acme/web'] ?? [];
    w.f.api.issues['acme/web'] = web;
    web.push({
      number: issue?.number ?? 0,
      labels: [],
      author: 'ann',
      title: issue?.title ?? '',
      body,
      created: '2026-10-18T00:00:00.000Z',
    });
    await w.serve();
    const printed = await w.cli(['lenses']);
    ok(printed);
    assert.match(printed.stdout, /^1 pull request reviewed, 1 with a miss$/m);
  });

  it('a miss filed in a repository whose name has capitals counts', async () => {
    await w.reviewedWith(reviewDone());
    w.fields = { users: ['carol'] };
    w.f.setup = webSetup(w.f.dir.path, { users: ['carol'] });
    append(w.f.store, grantsOf(['file']));
    // The Brewery is configured as Acme/Brewery, and the ticket is filed there.
    const github = githubWith('Acme/Brewery', []);

    ok(
      await w.cli(
        [
          'file',
          'It broke',
          'The price is wrong.',
          ...['--missed-in', `web#${w.number()}`, '--reason', REASON],
        ],
        {
          surface: BARKEEPER,
          claims: () => github.host,
          issueMarks: () => ({ ...issueDesk(github), ...github.marks('ann') }),
        },
      ),
    );

    const [issue] = github.opened('Acme/Brewery');
    w.f.api.issues['acme/brewery']?.push({
      number: issue?.number ?? 0,
      labels: [],
      author: 'ann',
      title: issue?.title ?? '',
      body: issue?.body ?? '',
      created: '2026-10-18T00:00:00.000Z',
    });
    await w.serve();
    const printed = await w.cli(['lenses']);
    ok(printed);
    assert.match(printed.stdout, /^1 pull request reviewed, 1 with a miss$/m);
  });
});

describe('the value of --missed-in', () => {
  it('a missed pull request given by its URL is named by its repository and number', async () => {
    const made = filing();

    ok(await file(made, '--missed-in', 'https://github.com/acme/web/pull/31'));

    const body = filed(made, 'acme/brewery')[0]?.body ?? '';
    assert.ok(body.split('\n').includes('Missed in acme/web#31'), body);
  });

  it("a missed pull request that is none of the Brewery's files nothing", async () => {
    const made = filing();
    ok(await file(made, '--missed-in', 'web#31'));

    for (const given of ['other#31', '31', 'web#x']) {
      const result = await file(made, '--missed-in', given);
      assert.notEqual(result.exitCode, 0, `${given}: ${result.stdout}`);
    }

    assert.equal(filed(made, 'acme/brewery').length, 1);
  });
});
