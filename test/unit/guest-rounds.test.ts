// The edges of a later guest round: what counts as a batch's own pull request, when the whole
// change is read again, how two judgements of one finding settle, and what a brief does when an
// earlier one cannot be hidden. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DriverEffects } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { type GuestBriefHost, guestBriefEffects } from '../../src/engine/guest-brief.ts';
import { carriedFindings } from '../../src/engine/guest-rounds.ts';
import { openingBatchOf } from '../../src/engine/open-pull-requests-input.ts';
import { bottleBranch } from '../../src/engine/pull-request.ts';
import type { Event } from '../../src/schemas/events.ts';
import { remoteBranch } from '../../src/workspace/attempt-worktrees.ts';
import type { Git } from '../../src/workspace/git.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { BRANCH_POINT, promptOf } from '../helpers/guest-prompt.ts';
import {
  answeredPost,
  guestFinding,
  NEW_HEAD,
  posted,
  REVIEWED_HEAD,
  THIRD_HEAD,
  tasting,
} from '../helpers/guest-rounds.ts';

const first = { batchId: 'web-7', head: REVIEWED_HEAD, issue: 7 };
const second = { batchId: 'web-7-2', head: NEW_HEAD, issue: 7 };
const GREY = 'The error text is grey';

/** The effects of each batch's brief, driven once over `events`; the comments posted. */
const driveBriefs = async (events: Event[], host: Partial<GuestBriefHost> = {}) => {
  const bodies: string[] = [];
  const effects: DriverEffects = guestBriefEffects({
    host: {
      find: async () => undefined,
      create: async (_repo, _number, body) => bodies.push(body),
      title: async () => 'Add a --json flag',
      changedFiles: async () => [],
      ...host,
    },
    recipes: fakeRecipes({ 'guest-tasting': fakeRecipe({ steps: ['checks', 'run', 'taste'] }) }),
  });
  const state = fold(events);
  for (const key of [...state.batches.keys()].flatMap((id) => effects.due(state, id))) {
    await effects.target.apply(effectKey.encode(key));
  }
  return bodies;
};

describe('the batch that opened a pull request', () => {
  const state = fold([
    eventBuilders['batch.ordered']({ batchId: 'web-3', order: { issue: 3, repo: 'acme/web' } }),
    eventBuilders['batch.on_tap']({
      batchId: 'web-3',
      pullRequests: ['https://github.com/acme/web/pull/8'],
    }),
  ]);
  const of = (branch: string) =>
    openingBatchOf(state, { repo: 'acme/web', number: 7, branch }) ?? 'none';

  it('is none for a batch whose pull request has another number', () => {
    assert.equal(of('feature/greet'), 'none');
  });

  it('is the one the store holds with it, though its head branch names another batch', () => {
    const branch = 'foedrum/acme.brewery/web-9/acme.web';
    assert.equal(openingBatchOf(state, { repo: 'acme/web', number: 8, branch }), 'web-3');
  });

  it('is named by a branch of exactly the form a batch pushes', () => {
    assert.equal(of('foedrum/acme.brewery/web-9/acme.web'), 'web-9');
    for (const near of [
      'foedrum/web-9/acme.web',
      'foedrum/acme.brewery/web-9/acme.web/more',
      'feature/foedrum/acme.brewery/web-9/acme.web',
      'foedrum-docs/acme.brewery/web-9/acme.web',
      'foedrum//web-9/acme.web',
    ]) {
      assert.equal(of(near), 'none', near);
    }
  });

  it("recognises a Brewery's own branch built the way the push builds it", () => {
    assert.equal(of(remoteBranch('acme/brewery', bottleBranch('web-9', 'acme/web'))), 'web-9');
  });

  // A batch pushes to a repository only the branch that ends in that repository's own name.
  it('is none for a branch whose last part is not the pull request’s repository', () => {
    for (const near of ['foedrum/acme.brewery/web-9/acme.api', 'foedrum/docs/readme/typo']) {
      assert.equal(of(near), 'none', near);
    }
  });

  // Anyone may name a head branch, and the refusal prints what this returns.
  it('is none for a branch whose batch part is no batch id', () => {
    for (const batch of ['Web-9', '@team', 'web-9\u2028done']) {
      assert.equal(of(`foedrum/acme.brewery/${batch}/acme.web`), 'none', JSON.stringify(batch));
    }
  });

  it('is named by a branch that writes the repository in lower case: regression test', () => {
    const branch = 'foedrum/acme.brewery/web-9/acme.web';
    assert.equal(openingBatchOf(state, { repo: 'Acme/Web', number: 7, branch }), 'web-9');
  });
});

describe('a later guest round that cannot read from the head reviewed before', () => {
  const calls: string[][] = [];
  const merged: Git = async (_cwd, args) => {
    calls.push([...args]);
    // The new head holds the reviewed one, which does not hold the commit it now branches at. Only
    // that one question is answered no: the new head does hold the commit it branches at.
    const no =
      args.includes('--is-ancestor') &&
      args.at(-2) === BRANCH_POINT &&
      args.at(-1) === REVIEWED_HEAD;
    return { code: no ? 1 : 0, stdout: `${BRANCH_POINT}\n`, stderr: '' };
  };

  it('reads the whole change when the base was merged in since that head', async () => {
    const { prompt } = await promptOf(posted(first), second, 0, { git: merged });
    const asked = calls.filter((args) => args.includes('--is-ancestor'));
    assert.deepStrictEqual(
      asked.map((args) => args.slice(-2)),
      [
        [REVIEWED_HEAD, NEW_HEAD],
        [BRANCH_POINT, REVIEWED_HEAD],
      ],
    );
    assert.deepStrictEqual(calls.find((args) => args.includes('diff'))?.slice(-2), [
      BRANCH_POINT,
      NEW_HEAD,
    ]);
    assert.match(prompt, /\{change\} holds the whole change/);
  });

  it('reads the whole change when no Taster read an earlier head', async () => {
    const { prompt, calls: asked } = await promptOf(posted({ ...first, skipped: true }), second);
    assert.deepStrictEqual(asked.find((args) => args.includes('diff'))?.slice(-2), [
      BRANCH_POINT,
      NEW_HEAD,
    ]);
    assert.match(prompt, /\{change\} holds the whole change/);
  });
});

describe('the findings a later guest round carries', () => {
  const carried = (events: Event[], batchId: string): string[] => {
    const state = fold(events);
    const batch = state.batches.get(batchId);
    assert.ok(batch, `no batch ${batchId}`);
    return carriedFindings(state, batch).map(({ finding }) => finding.why);
  };

  it('carries a finding a later round did not judge into the round after it', () => {
    const third = { batchId: 'web-7-3', head: THIRD_HEAD, issue: 7 };
    const events = [
      ...posted({ ...first, findings: [guestFinding('No readme line'), guestFinding(GREY)] }),
      ...posted({ ...second, earlier: [{ id: 1, state: 'fixed', reason: 'Named now' }] }),
      ...tasting(third),
    ];
    assert.deepStrictEqual(carried(events, third.batchId), [GREY]);
  });

  it('carries the findings of a round that was stopped and retried before its brief', () => {
    const events = [
      ...posted({ ...first, retried: true, findings: [guestFinding(GREY)] }),
      ...tasting(second),
    ];
    assert.deepStrictEqual(carried(events, second.batchId), [GREY]);
  });

  it('carries the findings of a round ordered under another case of the repository', () => {
    const events = [
      ...posted({ ...first, repo: 'Acme/Web', findings: [guestFinding(GREY)] }),
      ...tasting(second),
    ];
    assert.deepStrictEqual(carried(events, second.batchId), [GREY]);
  });
});

describe('the brief of a later guest round: its edges', () => {
  const earlier = { ...first, findings: [guestFinding(GREY)] };

  it('posts no brief for a post answer until the batch is on tap', async () => {
    const onTap = answeredPost(earlier);
    // The same log without its last event, batch.on_tap.
    assert.deepStrictEqual(await driveBriefs(onTap.slice(0, -1)), []);
    assert.equal((await driveBriefs(onTap)).length, 1);
  });

  it('keeps a finding open that any judgement of its number holds open', async () => {
    for (const states of [
      ['open', 'fixed'],
      ['fixed', 'open'],
    ] as const) {
      const judged = states.map((state) => ({ id: 1, state, reason: 'Seen' }));
      const bodies = await driveBriefs([
        ...posted(earlier),
        ...answeredPost({ ...second, earlier: judged }),
      ]);
      assert.match(bodies[0] ?? '', /- open: .*The error text is grey/, states.join(' then '));
    }
  });

  it('asks the host nothing about an earlier brief the ledger holds no comment of', async () => {
    const asked: number[] = [];
    const bodies = await driveBriefs([...answeredPost(earlier), ...answeredPost(second)], {
      hidden: async (_repo, comment) => {
        asked.push(comment);
        return 'shown';
      },
    });
    assert.equal(bodies.length, 2);
    assert.deepStrictEqual(asked, []);
  });

  it('posts the later brief through a host that cannot hide the earlier one', async () => {
    const bodies = await driveBriefs([...posted(earlier), ...answeredPost(second)]);
    assert.equal(bodies.length, 1);
    assert.match(bodies[0] ?? '', /\*\*Earlier findings\*\*/);
  });
});
