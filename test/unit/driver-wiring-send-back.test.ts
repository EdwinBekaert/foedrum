// The driver wiring gives the reply on a pull request the login gh uses, which it names for who
// typed a send-back note. A fake GitHub and fake worktrees; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { SEND_BACK_IDS } from '../../src/schemas/events.ts';
import { answeredRound, doneWith, reviewRoute, reviewsRead } from '../helpers/answered-round.ts';
import { append } from '../helpers/barkeeper.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { openedOnTap, secondHead } from '../helpers/open-pull-request.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('wireDriver with a batch a send-back note sent back', () => {
  const f = serveFixture();

  it('names the login gh uses in the reply on the pull request', async () => {
    const id = SEND_BACK_IDS + 1;
    append(f.store, [
      ...openedOnTap(),
      reviewsRead([{ id, by: 'ada', body: 'Name it.', comments: [], via: 'terminal' }]),
      ...answeredRound(reviewRoute([id]), doneWith([{ disposition: 'fixed' }]), secondHead),
    ]);
    const api = fakeGitHubApi({
      login: 'octocat',
      issues: {
        'acme/brewery': [
          { number: 100, labels: [], author: 'octocat', title: 'Order', body: 'Order.' },
        ],
        'acme/api': [{ number: 12, labels: [], author: 'octocat', title: 'Fix', body: 'Fix.' }],
      },
      visibilities: { 'acme/api': 'public' },
    });
    const comments: string[] = [];
    const fetch: typeof api.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (init?.method === 'POST' && /\/repos\/acme\/api\/issues\/12\/comments$/i.test(url)) {
        comments.push((JSON.parse(String(init.body)) as { body: string }).body);
      }
      return api.fetch(input, init);
    };
    const wired = await wireDriver(
      f.setup,
      f.shell({ fetch }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );

    await wired.driver.applyEffects();

    assert.match(comments.join('\n'), /remarks of send-back note 1 by octocat:/);
  });
});
