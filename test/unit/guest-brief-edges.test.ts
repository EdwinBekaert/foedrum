// The edges of the guest brief's effect that the main test's batch never reaches: a change of lock
// files only, a recipe with no check, and a key the effect never gave out. Fake code host; no process
// starts and nothing reaches GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { type GuestBriefHost, guestBriefEffects } from '../../src/engine/guest-brief.ts';
import type { ChangedFile } from '../../src/engine/read-first.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

const batchId = 'web-12';
const recipes = fakeRecipes({ guest: fakeRecipe({ steps: ['taste'], pullRequests: [] }) });
const key = effectKey.encode({ batchId, effect: 'guest-brief' });

/** A claimed batch whose only step, a Taster with nothing to say, ended and was answered post. */
const answered = (): Event[] => {
  const ref = { batchId, stepId: 'taste', attempt: 1 } as const;
  return [
    eventBuilders['batch.ordered']({
      batchId,
      order: { issue: 12, repo: 'acme/web' },
      routeBy: '2026-12-31T00:00:00.000Z',
      claimedPullRequest: claimOrigin(),
    }),
    recipeChosenBy.label({ batchId, recipe: 'guest', reason: 'label' }),
    eventBuilders['step.scheduled'](ref),
    eventBuilders['step.started']({ ...ref, at: '2026-11-17T11:00:00.000Z' }),
    eventBuilders['step.finished']({
      ...ref,
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Tasted',
          assumptions: [],
          verdict: 'approve',
          findings: [],
        },
      },
    }),
    eventBuilders['batch.stuck']({
      batchId,
      reason: { kind: 'guest_brief', stepId: 'taste' },
      options: ['answer', 'cancel'],
      remindAt: '2026-11-19T12:00:00.000Z',
      at: '2026-11-17T11:00:00.000Z',
    }),
    eventBuilders['batch.resumed']({
      batchId,
      by: 'ada',
      via: 'terminal',
      action: 'answer',
    }),
    eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
  ];
};

const hostOf = (changed: readonly ChangedFile[]) => {
  const bodies: string[] = [];
  const host: GuestBriefHost = {
    hidden: async () => 'shown',
    hide: async () => 'hidden',
    find: async () => undefined,
    create: async (_repo, _number, body) => {
      bodies.push(body);
      return 1;
    },
    title: async () => 'A title',
    changedFiles: async () => changed,
  };
  return { host, bodies };
};

describe('foedrum answer at a guest brief', () => {
  it('asks the one question of the brief, and refuses a second word with the words it takes', async () => {
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of stuckAtEvents('pint', { kind: 'guest_brief', stepId: 'plan' })) {
        tx.append(event);
      }
    });
    const before = store.lastEventId();
    const refused = await runCli(
      ['answer', '100', 'post', 'stop'],
      storeCliContext(store, fakeRecipes({ pint: fakeRecipe({ steps: ['plan'] }) })),
    );
    assert.equal(refused.exitCode, 1);
    assert.match(refused.stderr, /asked 1 question; give one answer to each, in order: .*post/);
    assert.equal(store.lastEventId(), before);
    store.close();
  });
});

describe('the effect of a guest brief: its edges', () => {
  it('leaves out the read-first line when only lock files changed, and the checks when no step is one', async () => {
    const { host, bodies } = hostOf([{ path: 'package-lock.json', lines: 900 }]);
    const effects = guestBriefEffects({ host, recipes });
    assert.deepStrictEqual(effects.due(fold(answered()), batchId), [
      { batchId, effect: 'guest-brief' },
    ]);
    await effects.target.apply(key);
    const [body] = bodies;
    assert.ok(body?.includes('### Guest tasting: A title'), body);
    assert.ok(!/Read first|Effort/.test(body ?? ''), body);
    assert.ok(!(body ?? '').includes('**Checks**'), body);
    assert.ok((body ?? '').includes('No finding was recorded.'), body);
  });

  it('names the read-first line when a file that is no lock file changed', async () => {
    const { host, bodies } = hostOf([{ path: 'src/a.ts', lines: 5 }]);
    const effects = guestBriefEffects({ host, recipes });
    effects.due(fold(answered()), batchId);
    await effects.target.apply(key);
    assert.ok(bodies[0]?.includes('**Read first:** src/a.ts'), bodies[0]);
  });

  it('refuses to find or post a brief that no due call gave out, and is due for no unknown batch', async () => {
    const effects = guestBriefEffects({ host: hostOf([]).host, recipes });
    await assert.rejects(effects.target.find(key), /No guest brief/);
    await assert.rejects(effects.target.apply(key), /No guest brief/);
    assert.deepStrictEqual(effects.due(fold(answered()), 'other-1'), []);
  });
});
