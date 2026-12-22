// The ends of the stocktake report action that its main tests leave out (#1888): the remote refuses
// the push, the secret scan names more findings than the summary shows or the ledger keeps, or few
// enough to name them all, the attempt's signal reaches the worktree's opening, the commit, the read
// of the base's tip, the scan, the push and the comment, and a comment that was posted before a kill
// is found by its key. Through the effects the driver applies, on fakes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { applyEffect, type Ledger } from '../../src/engine/effects.ts';
import { fold } from '../../src/engine/fold.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import type { StocktakePlan } from '../../src/engine/stocktake.ts';
import {
  type StocktakeActionsOptions,
  stocktakeActions,
} from '../../src/engine/stocktake-actions.ts';
import type { Event } from '../../src/schemas/events.ts';
import { PushResult } from '../../src/schemas/store.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';

const batchId = '100-1';
const ref = { batchId, stepId: 'report', attempt: 1 };
const commit = 'c'.repeat(40);
const pushed = 'd'.repeat(40);

const plan: StocktakePlan & { recipe: string } = {
  recipe: 'stocktake',
  issue: 100,
  repo: 'acme/api',
  commit,
  lenses: ['diff/security'],
  findings: [],
};

const ordered = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 100 } }),
  recipeChosenBy.label({ batchId, recipe: 'stocktake', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref }),
  eventBuilders['step.started']({ ...ref }),
];

const worktree: LearningWorktree = {
  open: async () => '/work/audits',
  write: async () => {},
  read: async () => undefined,
  commit: async () => pushed,
};

/** The comments the fake code host holds, found by the marker they carry. */
const host = (comments: { body: string }[] = []): StocktakeActionsOptions['marks'] => ({
  findComment: async (_repo, _issue, marker) =>
    comments.findIndex(({ body }) => body.includes(marker)) + 1 || undefined,
  comment: async (_repo, _issue, body) => comments.push({ body }),
});

/** Applies each due effect not in the ledger, in order, until none is left. */
const drive = async (
  actions: ReturnType<typeof stocktakeActions>,
  events: Event[],
  signal?: AbortSignal,
) => {
  for (;;) {
    const state = fold(events);
    const next = actions.due(state, ref).find((key) => !state.effects.has(effectKey.encode(key)));
    if (next === undefined) return { state, ending: actions.ending(state, ref) };
    const ledger: Ledger = {
      find: () => undefined,
      record: (key, result) =>
        events.push(eventBuilders['effect.applied']({ key: effectKey.encode(key), result })),
    };
    await applyEffect(ledger, next, actions.target, signal);
  }
};

const actionsOver = (
  push: ReturnType<typeof fakeBranchPush>,
  marks = host(),
  audits: LearningWorktree = worktree,
) =>
  stocktakeActions({
    audits: { worktree: audits, push, base: 'main' },
    marks,
    brewery: 'acme/brewery',
    isCommit: () => false,
    plan: () => plan,
  });

describe('the stocktake report action: the ends its main tests leave out (#1888)', () => {
  it('ends blocked on the environment with the remote’s words when it refuses the push, and comments nothing', async () => {
    const comments: { body: string }[] = [];
    const push = fakeBranchPush({ push: async () => ({ rejected: 'remote: no write access' }) });
    const { ending } = await drive(actionsOver(push, host(comments)), ordered());
    assert.equal(ending.kind, 'blocked', JSON.stringify(ending));
    assert.equal(ending.kind === 'blocked' ? ending.blockerKind : undefined, 'environment');
    assert.match(
      ending.kind === 'blocked' ? ending.summary : '',
      /refused by the remote.*no write access/,
    );
    assert.deepEqual(comments, []);
  });

  it('names three of the findings of the scan and counts the rest', async () => {
    const found = Array.from({ length: 5 }, (_, at) => ({
      commit: pushed,
      place: `audit/file-${at}.json`,
      kind: 'long hexadecimal string',
    }));
    const push = fakeBranchPush({ secretScan: async () => found });
    const { ending } = await drive(actionsOver(push), ordered());
    const summary = ending.kind === 'blocked' ? ending.summary : '';
    assert.equal(ending.kind, 'blocked', JSON.stringify(ending));
    for (const at of [0, 1, 2]) assert.match(summary, new RegExp(`file-${at}\\.json`));
    assert.doesNotMatch(summary, /file-3\.json/);
    assert.match(summary, /and 2 more/);
  });

  it('keeps 50 of the findings when the scan finds 51, and still ends blocked on the environment', async () => {
    const found = Array.from({ length: 51 }, (_, at) => ({
      commit: pushed,
      place: `audit/file-${at}.json`,
      kind: 'long hexadecimal string',
    }));
    const push = fakeBranchPush({ secretScan: async () => found });
    const { state, ending } = await drive(actionsOver(push), ordered());
    assert.equal(ending.kind, 'blocked', JSON.stringify(ending));
    assert.equal(ending.kind === 'blocked' ? ending.blockerKind : undefined, 'environment');
    const recorded = state.effects.get(effectKey.encode({ ...ref, effect: 'stocktake.push' }));
    assert.deepEqual(PushResult.safeParse(recorded).data?.refused, found.slice(0, 50));
  });

  it('names every finding of a push refused for three or fewer, with no count of the rest', async () => {
    const found = Array.from({ length: 2 }, (_, at) => ({
      commit: pushed,
      place: `audit/file-${at}.json`,
      kind: 'long hexadecimal string',
    }));
    const push = fakeBranchPush({ secretScan: async () => found });
    const { ending } = await drive(actionsOver(push), ordered());
    const summary = ending.kind === 'blocked' ? ending.summary : '';
    assert.equal(ending.kind, 'blocked', JSON.stringify(ending));
    for (const at of [0, 1]) assert.match(summary, new RegExp(`file-${at}\\.json`));
    assert.doesNotMatch(summary, /more/);
  });

  it('gives the opening of the commit’s worktree the signal of the attempt', async () => {
    const { signal } = new AbortController();
    const got: (AbortSignal | undefined)[] = [];
    const audits: LearningWorktree = {
      ...worktree,
      open: async (_branch, given) => {
        got.push(given);
        return '/work/audits';
      },
    };
    await drive(actionsOver(fakeBranchPush(), host(), audits), ordered(), signal);
    assert.equal(got.length, 1);
    assert.equal(got[0], signal);
  });

  it('gives the read of the base’s tip before the scan the signal of the attempt', async () => {
    const { signal } = new AbortController();
    const got: (AbortSignal | undefined)[] = [];
    const push = fakeBranchPush({
      baseTip: async (_base, given) => {
        got.push(given);
        return 'b'.repeat(40);
      },
    });
    await drive(actionsOver(push), ordered(), signal);
    assert.equal(got.length, 1);
    assert.equal(got[0], signal);
  });

  it('gives the comment of the report the signal of the attempt', async () => {
    const { signal } = new AbortController();
    const got: (AbortSignal | undefined)[] = [];
    const marks: StocktakeActionsOptions['marks'] = {
      ...host(),
      comment: async (_repo, _issue, _body, given) => {
        got.push(given);
        return 1;
      },
    };
    await drive(actionsOver(fakeBranchPush(), marks), ordered(), signal);
    assert.equal(got.length, 1);
    assert.equal(got[0], signal);
  });

  it('gives the commit of the findings file the signal of the attempt', async () => {
    const { signal } = new AbortController();
    const got: (AbortSignal | undefined)[] = [];
    const audits: LearningWorktree = {
      ...worktree,
      commit: async (_path, _message, given) => {
        got.push(given);
        return pushed;
      },
    };
    await drive(actionsOver(fakeBranchPush(), host(), audits), ordered(), signal);
    assert.equal(got.length, 1);
    assert.equal(got[0], signal);
  });

  it('gives the secret scan before the push the signal of the attempt', async () => {
    const { signal } = new AbortController();
    const got: (AbortSignal | undefined)[] = [];
    const push = fakeBranchPush({
      secretScan: async (_from, _commit, given) => {
        got.push(given);
        return [];
      },
    });
    await drive(actionsOver(push), ordered(), signal);
    assert.equal(got.length, 1);
    assert.equal(got[0], signal);
  });

  it('gives the push of the findings the signal of the attempt', async () => {
    const { signal } = new AbortController();
    const got: (AbortSignal | undefined)[] = [];
    const push = fakeBranchPush({
      push: async (_commit, _branch, given) => {
        got.push(given);
      },
    });
    await drive(actionsOver(push), ordered(), signal);
    assert.equal(got.length, 1);
    assert.equal(got[0], signal);
  });

  it('makes only the comment due where the shell gives no clone of the Brewery, and refuses the keys of a commit and a push', async () => {
    const actions = stocktakeActions({
      audits: undefined,
      marks: host(),
      brewery: 'acme/brewery',
      isCommit: () => false,
      plan: () => plan,
    });
    const due = actions.due(fold(ordered()), ref).map((key) => key.effect);
    assert.deepEqual(due, ['stocktake.comment']);
    for (const stage of ['commit', 'push']) {
      const key = effectKey.encode({ ...ref, effect: `stocktake.${stage}` });
      await assert.rejects(actions.target.find(key), /No stocktake effect/);
      await assert.rejects(actions.target.apply(key), /No stocktake effect/);
    }
  });

  it('finds the comment a killed run posted by its key, and posts no second', async () => {
    const comments: { body: string }[] = [];
    const marks = host(comments);
    const events = ordered();
    const first = await drive(actionsOver(fakeBranchPush(), marks), events);
    assert.equal(comments.length, 1);
    const [key] = [...first.state.effects.keys()].filter((each) =>
      comments[0]?.body.includes(effectMarker(each)),
    );
    assert.ok(key !== undefined, 'the comment carries the key of its effect');
    // The ledger lost the comment's record: the run is killed before it was written.
    const lost = events.filter((event) => !(event.type === 'effect.applied' && event.key === key));
    const again = await drive(actionsOver(fakeBranchPush(), marks), lost);
    assert.equal(again.ending.kind, 'succeeded', JSON.stringify(again.ending));
    assert.equal(comments.length, 1);
  });
});
