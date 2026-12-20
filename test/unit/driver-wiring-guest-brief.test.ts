// The brief of a later guest round through the driver wiring `foedrum serve` and `brew` share, on
// serve's fixture: the earlier brief is hidden through the shell's GitHub, so dropping `hidden` or
// `hide` from the wiring fails a test. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { answeredPost, NEW_HEAD, posted, REVIEWED_HEAD } from '../helpers/guest-rounds.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

const EARLIER = 900;

describe('wireDriver: the brief of a later guest round', () => {
  const f = serveFixture();

  it("hides the earlier brief as outdated through the shell's GitHub and posts the new one", async () => {
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/web': [{ number: 7, labels: [], author: 'bob', title: 'Greet', body: 'Greets.' }],
      },
    });
    const hidden: unknown[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname === `/repos/acme/web/issues/comments/${EARLIER}`) {
        return Response.json({ id: EARLIER, node_id: 'IC_old', user: { login: 'ann' } });
      }
      if (pathname === '/repos/acme/web/pulls/7/files') return Response.json([]);
      const body = String(init?.body);
      if (pathname !== '/graphql' || !body.includes('IC_old')) return api.fetch(input, init);
      if (!body.includes('minimizeComment')) {
        return Response.json({ data: { node: { isMinimized: false } } });
      }
      hidden.push(JSON.parse(body).variables.input);
      const minimizedComment = { isMinimized: true };
      return Response.json({ data: { minimizeComment: { minimizedComment } } });
    };
    f.store.withTransaction((tx) => {
      const events = [
        ...posted({ batchId: 'web-7', head: REVIEWED_HEAD, issue: 7 }, EARLIER),
        ...answeredPost({ batchId: 'web-7-2', head: NEW_HEAD, issue: 7 }),
      ];
      for (const event of events) tx.append(event);
      // The claims both rounds held are released, so only the brief is due for them.
      for (const batchId of ['web-7', 'web-7-2']) {
        for (const effect of ['label', 'order_comment', 'order', 'ref']) {
          const key = effectKey.encode({ batchId, effect: `release.${effect}` });
          tx.append(eventBuilders['effect.applied']({ key, result: null }));
        }
      }
    });
    const { driver } = await wireDriver(
      f.setup,
      f.shell({ fetch }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    await driver.tick();
    assert.deepStrictEqual(hidden, [{ subjectId: 'IC_old', classifier: 'OUTDATED' }]);
    assert.ok(
      api.requests.some((request) =>
        /POST .*\/repos\/acme\/web\/issues\/7\/comments/.test(request),
      ),
      api.requests.join('\n'),
    );
  });
});
