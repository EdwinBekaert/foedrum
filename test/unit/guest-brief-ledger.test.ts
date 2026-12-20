// The ledger of a later guest brief: each hide of an earlier brief is an effect under a key of
// its own, found before it is applied, and the comment an earlier brief was posted as is read
// through its schema. No process starts and nothing reaches GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DriverEffects } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { type GuestBriefHost, guestBriefEffects } from '../../src/engine/guest-brief.ts';
import type { MergeBriefHost } from '../../src/engine/merge-brief-post.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { answeredPost, NEW_HEAD, posted, REVIEWED_HEAD } from '../helpers/guest-rounds.ts';

const first = { batchId: 'web-12', head: REVIEWED_HEAD, issue: 12 };
const second = { batchId: 'web-12-2', head: NEW_HEAD, issue: 12 };

type Answer = Awaited<ReturnType<MergeBriefHost['hidden']>>;

const bare: GuestBriefHost = {
  find: async () => undefined,
  create: async () => 102,
  title: async () => 'Add a --json flag',
  changedFiles: async () => [],
};

/** A host whose earlier comment is `there`, and that answers a hide with `made`. */
const hostOf = (there: Answer, made: 'hidden' | 'gone' = 'hidden') => {
  const hides: number[] = [];
  const host: GuestBriefHost = {
    ...bare,
    hidden: async () => there,
    hide: async (_repo, comment) => {
      hides.push(comment);
      return made;
    },
  };
  return { host, hides };
};

const effectsOf = (host: GuestBriefHost): DriverEffects =>
  guestBriefEffects({
    host,
    recipes: fakeRecipes({ 'guest-tasting': fakeRecipe({ steps: ['checks', 'run', 'taste'] }) }),
  });

const twoRounds = (): Event[] => [...posted(first), ...answeredPost(second)];

/** The keys due for the later round, as the ledger writes them. */
const dueKeys = (effects: DriverEffects, events: Event[]): string[] =>
  effects.due(fold(events), second.batchId).map((key) => effectKey.encode(key));

const BRIEF = effectKey.encode({ batchId: second.batchId, effect: 'guest-brief' });

/** The effects and the key of the one hide due before the later brief. */
const dueHide = (host: GuestBriefHost) => {
  const effects = effectsOf(host);
  const [hide, ...rest] = dueKeys(effects, twoRounds());
  assert.ok(hide !== undefined && hide !== BRIEF, `no hide is due: ${hide}`);
  assert.deepStrictEqual(rest, [BRIEF]);
  return { effects, hide };
};

describe('the hide of an earlier guest brief in the ledger', () => {
  it('is an effect of its own, due before the brief that outdates it', async () => {
    const { host, hides } = hostOf('shown');
    const { effects, hide } = dueHide(host);
    assert.deepStrictEqual(await effects.target.apply(hide), {
      comment: 101,
      hidden: 'outdated',
    });
    assert.deepStrictEqual(hides, [101]);
  });

  it('records a comment that is gone as it is hidden', async () => {
    const { effects, hide } = dueHide(hostOf('shown', 'gone').host);
    assert.deepStrictEqual(await effects.target.apply(hide), { comment: 101, gone: true });
  });

  it('is found made when the comment is hidden or gone already, and only then', async () => {
    const found = async (there: Answer) => {
      const { effects, hide } = dueHide(hostOf(there).host);
      return effects.target.find(hide);
    };
    assert.equal(await found('shown'), undefined);
    assert.deepStrictEqual(await found('hidden'), {
      result: { comment: 101, hidden: 'outdated' },
    });
    assert.deepStrictEqual(await found('gone'), { result: { comment: 101, gone: true } });
  });

  it('is not due again once recorded, while the brief still is', () => {
    const { effects, hide } = dueHide(hostOf('shown').host);
    const events = [
      ...twoRounds(),
      eventBuilders['effect.applied']({ key: hide, result: { comment: 101, hidden: 'outdated' } }),
    ];
    assert.deepStrictEqual(dueKeys(effects, events), [BRIEF]);
  });

  it('is not due on a host that cannot both ask about a comment and hide it', () => {
    const asks: GuestBriefHost = { ...bare, hidden: async () => 'shown' };
    const hidesOnly: GuestBriefHost = { ...bare, hide: async () => 'hidden' };
    for (const host of [asks, hidesOnly]) {
      assert.deepStrictEqual(dueKeys(effectsOf(host), twoRounds()), [BRIEF]);
    }
  });
});

describe('the comment an earlier guest brief was posted as', () => {
  it('is read through its schema, never taken on trust', () => {
    const events = [
      ...answeredPost(first),
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: first.batchId, effect: 'guest-brief' }),
        result: { comment: '101' },
      }),
      ...answeredPost(second),
    ];
    assert.throws(
      () => dueKeys(effectsOf(hostOf('shown').host), events),
      /\["web-12","guest-brief"\] is not a guest brief/,
    );
  });
});
