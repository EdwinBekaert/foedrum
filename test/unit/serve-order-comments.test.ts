// `foedrum serve` hands its brewers the maintainers' comments: through the driver's wiring
// and the fake host, with the Brewery's login, so Foedrum's own comments on the issue stay out.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { markedComment } from '../../src/engine/claim-effects.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderComments } from '../../src/github/order-text.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('foedrum serve: the order holds the comments', () => {
  const f = serveFixture();

  it("a maintainer's comment reaches the brewer, and a status comment by the same login and a stranger's do not", async () => {
    f.api.comments.set('acme/brewery#12', [
      {
        id: 9001,
        author: 'ann',
        body: markedComment(
          'THE-STATUS-TEXT',
          effectKey.encode({ batchId: '12-1', effect: 'status.1' }),
        ),
      },
      { id: 9002, author: 'mallory', body: 'THE-STRANGER-TEXT', association: 'NONE' },
      { id: 9003, author: 'ann', body: 'THE-MAINTAINER-TEXT', created: '2026-11-05T19:44:00Z' },
    ]);
    assert.equal(await runServe(f.setup, f.shell()), 0);
    const prompt = f.plans[0]?.prompt ?? '';
    assert.match(prompt, /Add a --json flag\./);
    assert.match(
      prompt,
      /source="comment 9003 on Acme\/Brewery#12, by ann \(OWNER\), 2026-11-05T19:44:00Z" name="order">\nTHE-MAINTAINER-TEXT\n/,
    );
    assert.doesNotMatch(prompt, /THE-STATUS-TEXT/);
    assert.doesNotMatch(prompt, /THE-STRANGER-TEXT/);
  });

  /**
   * The prompt of the first brewer, in a Brewery whose users are ann, whose login gh uses, and
   * their colleague Bea, with `comments` on the order's issue.
   */
  const promptWith = async (
    ...comments: { id: number; author: string; body: string; association?: string }[]
  ): Promise<string> => {
    f.api.comments.set('acme/brewery#12', comments);
    const users = ['ann', 'Bea'];
    const setup = { ...f.setup, intake: { ...f.setup.intake, users } };
    assert.equal(await runServe(setup, f.shell()), 0);
    return f.plans[0]?.prompt ?? '';
  };
  const statusOf = (text: string) =>
    markedComment(text, effectKey.encode({ batchId: '12-1', effect: 'status.1' }));

  it("a comment a colleague's Foedrum posted does not reach the brewer", async () => {
    const prompt = await promptWith(
      { id: 9001, author: 'bea', body: statusOf('THE-COLLEAGUE-STATUS'), association: 'MEMBER' },
      { id: 9002, author: 'ann', body: 'THE-MAINTAINER-TEXT' },
    );
    assert.match(prompt, /THE-MAINTAINER-TEXT/);
    assert.doesNotMatch(prompt, /THE-COLLEAGUE-STATUS/);
  });

  it('a comment a colleague wrote with no marker reaches the brewer', async () => {
    const prompt = await promptWith({
      id: 9001,
      author: 'bea',
      body: 'THE-COLLEAGUE-WORDS',
      association: 'MEMBER',
    });
    assert.match(prompt, /THE-COLLEAGUE-WORDS/);
  });

  it('a marked comment of a maintainer who is not in users reaches the brewer', async () => {
    const prompt = await promptWith({
      id: 9001,
      author: 'carol',
      body: statusOf('THE-PASTED-STATUS'),
      association: 'MEMBER',
    });
    assert.match(prompt, /THE-PASTED-STATUS/);
  });

  it('the comments serve itself posts stay out of what the next attempt reads', async () => {
    assert.equal(await runServe(f.setup, f.shell()), 0);
    // It posted on the issue as the login that reads as OWNER, with nothing else there.
    const posted = f.api.comments.get('acme/brewery#12') ?? [];
    assert.match(posted[0]?.body ?? '', /Foedrum · batch/);
    assert.equal(posted[0]?.author, 'ann');
    const reads = createGitHubReads(createGitHubClient({ exec: ghOver(f.api.fetch).exec }));
    const read = githubOrderComments(reads, 'acme/brewery', 'ann');
    assert.deepEqual(await read([{ issue: 12 }]), []);
  });

  it('a read of the comments that fails does not brew on without them', async () => {
    const failing = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          { number: 12, labels: [], author: 'ann', title: 'Add a --json flag', body: 'Please.' },
        ],
      },
      instead: (method, url) =>
        method === 'GET' && url.pathname.endsWith('/issues/12/comments')
          ? { status: 500, body: { message: 'Server Error' } }
          : undefined,
    });
    await runServe(f.setup, f.shell({ fetch: failing.fetch }));
    assert.deepEqual(f.plans, []);
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    const batch = log.state().batches.get('12-1');
    assert.notEqual(batch?.lane.kind, 'on_tap', JSON.stringify(batch?.lane));
    // Its attempt started and ended on the read that failed, which it names.
    const attempts = [...(batch?.steps.values() ?? [])].flatMap((step) => [
      ...step.attempts.values(),
    ]);
    const [first] = attempts;
    assert.ok(
      first?.phase === 'finished' && first.outcome.kind === 'failed',
      JSON.stringify(first),
    );
    assert.match(first.outcome.reason, /GitHub answered 500 to the comments of Acme\/Brewery#12/);
    assert.ok(failing.requests.some((request) => /\/issues\/12\/comments/.test(request)));
  });
});
