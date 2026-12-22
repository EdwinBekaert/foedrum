// The guest brief of a batch whose recipe is not on record has no system run to find: it gets no
// verdict and no system section. The effect runs over a fake code host.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { type GuestBriefHost, guestBriefEffects } from '../../src/engine/guest-brief.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const batchId = 'web-12';

describe('the guest brief of a batch with no recipe on record', () => {
  it('has neither a verdict nor a system run section', async () => {
    const comments: string[] = [];
    const host: GuestBriefHost = {
      hidden: async () => 'shown',
      hide: async () => 'hidden',
      find: async () => undefined,
      create: async (_repo, _number, body) => comments.push(body),
      title: async () => 'Bump left-pad from 1.0.0 to 1.1.0',
      changedFiles: async () => [{ path: 'package.json', lines: 4 }],
    };
    const events = [
      eventBuilders['batch.ordered']({
        batchId,
        order: { issue: 12, repo: 'acme/web' },
        routeBy: '2026-12-31T00:00:00.000Z',
        claimedPullRequest: claimOrigin(),
      }),
      eventBuilders['batch.stuck']({
        batchId,
        reason: { kind: 'guest_brief', stepId: 'run' },
        options: ['answer', 'cancel'],
        remindAt: '2026-12-21T12:00:00.000Z',
        at: '2026-12-19T11:00:00.000Z',
      }),
      eventBuilders['batch.resumed']({ batchId, by: 'ada', via: 'terminal', action: 'answer' }),
      eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
    ];
    const effects = guestBriefEffects({
      host,
      recipes: fakeRecipes({ guest: fakeRecipe({ steps: ['run'], checks: ['run'] }) }),
    });
    const [key] = effects.due(fold(events), batchId);
    assert.ok(key !== undefined, 'no brief was due');
    await effects.target.apply(effectKey.encode(key));
    assert.equal(comments.length, 1);
    assert.match(comments[0] ?? '', /### Guest tasting/);
    assert.doesNotMatch(comments[0] ?? '', /Ready to merge|Not ready|System run/);
  });
});
