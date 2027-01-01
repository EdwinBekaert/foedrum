// `foedrum file --missed-in <pull-request>`: the line the filed ticket names its pull request with,
// and the miss it counts. Through the CLI as the session runs it, on a fake GitHub behind gh: no
// process starts.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CliResult } from '../../src/cli/run.ts';
import { grantsOf, REASON } from '../helpers/barkeeper.ts';
import type { BarkeeperSession } from '../helpers/barkeeper-session.ts';
import { removeBreweries, seed, talkBrewery } from '../helpers/discussion.ts';
import { reviewDone, verdictBrewery } from '../helpers/review-verdict.ts';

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
    const made = filing();

    ok(await file(made, '--repo', 'web', '--missed-in', `web#${w.number()}`));

    const [issue, ...others] = filed(made, 'acme/web');
    assert.deepEqual(others, []);
    assert.equal(issue?.title, 'It broke');
    assert.deepEqual(issue?.labels, []);
    const body = issue?.body ?? '';
    assert.ok(body.includes('The price is wrong.'), body);
    assert.ok(body.split('\n').includes(`Missed in acme/web#${w.number()}`), body);

    // The filed ticket, as the Brewery that reviewed the pull request reads it.
    const web = w.f.api.issues['acme/web'] ?? [];
    w.f.api.issues['acme/web'] = web;
    web.push({
      number: 90,
      labels: [],
      author: issue?.author ?? '',
      title: issue?.title ?? '',
      body,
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
