// The stocktake report action where the shell gives no clone of the Brewery, and the scan of its
// push (#1888): without a clone the report is the comment alone, which says the findings file is not
// written, and the step succeeds; with one, the push's scan reads from the remote's tip for the
// branch, or from the Brewery's base while the branch is not on the remote. Through the effects the
// driver applies, on fakes: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { applyEffect, type Ledger } from '../../src/engine/effects.ts';
import { fold } from '../../src/engine/fold.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import {
  AUDITS_BRANCH,
  type ReportFinding,
  type StocktakePlan,
} from '../../src/engine/stocktake.ts';
import {
  type StocktakeActionsOptions,
  stocktakeActions,
} from '../../src/engine/stocktake-actions.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';

const batchId = '100-1';
const ref = { batchId, stepId: 'report', attempt: 1 };
const SHORT = '0123456789ab';
const commit = [SHORT, 'cdef'.repeat(7)].join('');
const findingsPath = 'acme.api/findings.json';
const AUDIT_COMMIT = 'd'.repeat(40);
// Four tips that differ, so the test can tell which one the scan started from.
const PARENT = 'a'.repeat(40);
const BASE_TIP = 'b'.repeat(40);
const REMOTE_TIP = 'e'.repeat(40);

const finding = (
  more: Partial<ReportFinding> = {},
): ReportFinding & { recipe: string; step: string } => ({
  recipe: 'stocktake',
  step: 'correctness',
  lens: 'diff/correctness',
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what: 'WHAT-kept',
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
  refuted: false,
  fixed: false,
  reason: 'no check before it',
  ...more,
});

const planOf = (findings: readonly ReportFinding[]): StocktakePlan & { recipe: string } => ({
  recipe: 'stocktake',
  issue: 100,
  repo: 'acme/api',
  commit,
  lenses: ['diff/correctness'],
  findings,
});

const ordered = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 100 } }),
  recipeChosenBy.label({ batchId, recipe: 'stocktake', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref }),
  eventBuilders['step.started']({ ...ref }),
];

/** The comments the fake code host holds, found by the marker they carry. */
const host = (comments: { body: string }[]): StocktakeActionsOptions['marks'] => ({
  findComment: async (_repo, _issue, marker) =>
    comments.findIndex(({ body }) => body.includes(marker)) + 1 || undefined,
  comment: async (_repo, _issue, body) => comments.push({ body }),
});

/** What the fake Brewery clone saw. */
const clone = (remoteTip: string | undefined) => {
  const opened: string[] = [];
  const bases: string[] = [];
  const scans: { from: string; to: string }[] = [];
  const pushes: string[] = [];
  const worktree: LearningWorktree = {
    open: async (branch) => {
      opened.push(branch);
      return '/work/audits';
    },
    write: async () => {},
    read: async () => undefined,
    commit: async () => AUDIT_COMMIT,
  };
  const push = fakeBranchPush({
    // What a scan of the commit alone would read from.
    commit: async () => PARENT,
    baseTip: async (base) => {
      bases.push(base);
      return BASE_TIP;
    },
    remoteTip: async () => remoteTip,
    secretScan: async (from, to) => {
      scans.push({ from, to });
      return [];
    },
    push: async (sha, branch) => {
      pushes.push(`${sha} ${branch}`);
    },
  });
  return { opened, bases, scans, pushes, audits: { worktree, push, base: 'trunk' } };
};

/** Applies each due effect not in the ledger, in order, until none is left. */
const drive = async (actions: ReturnType<typeof stocktakeActions>, events: Event[] = ordered()) => {
  for (;;) {
    const state = fold(events);
    const next = actions.due(state, ref).find((key) => !state.effects.has(effectKey.encode(key)));
    if (next === undefined) return { state, ending: actions.ending(state, ref) };
    const ledger: Ledger = {
      find: () => undefined,
      record: (key, result) =>
        events.push(eventBuilders['effect.applied']({ key: effectKey.encode(key), result })),
    };
    await applyEffect(ledger, next, actions.target);
  }
};

const actionsOver = (
  audits: StocktakeActionsOptions['audits'],
  comments: { body: string }[],
  findings: readonly ReportFinding[] = [finding()],
) =>
  stocktakeActions({
    audits,
    marks: host(comments),
    brewery: 'acme/brewery',
    isCommit: () => false,
    plan: () => planOf(findings),
  });

describe('the stocktake report action where the shell gives no clone of the Brewery (#1888)', () => {
  it('posts the ranked comment, writes nothing, and ends succeeded with no output', async () => {
    const comments: { body: string }[] = [];
    const { ending, state } = await drive(actionsOver(undefined, comments));
    assert.deepEqual(ending, { kind: 'succeeded', output: {} });
    assert.equal(comments.length, 1);
    assert.match(comments[0]?.body ?? '', /Stocktake of `acme\/api`/);
    assert.match(comments[0]?.body ?? '', /WHAT-kept/);
    const effects = [...state.effects.keys()].map((key) => effectKey.decode(key).effect);
    assert.deepEqual(effects, ['stocktake.comment']);
  });

  it('says in the comment that the findings file is not written, and points to no file or branch', async () => {
    const comments: { body: string }[] = [];
    await drive(actionsOver(undefined, comments));
    const body = comments[0]?.body ?? '';
    assert.match(body, /findings file is not written/);
    assert.ok(!body.includes(findingsPath), body);
    assert.ok(!body.includes(AUDITS_BRANCH), body);
    assert.equal(body.split('\n').filter((line) => /not written/.test(line)).length, 1);
  });

  it('says the findings it cuts are left out, and names no file for them', async () => {
    // Eighty kept findings of about 1.3 thousand characters each, more than a comment holds.
    const long = (at: number) =>
      finding({ what: `WHAT-${at} ${'w'.repeat(590)}`, example: 'x'.repeat(600), confidence: 0.5 });
    const findings = Array.from({ length: 80 }, (_, at) => long(at));
    const comments: { body: string }[] = [];
    const { ending } = await drive(actionsOver(undefined, comments, findings));
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    const body = comments[0]?.body ?? '';
    assert.ok(body.length <= 65_536, `${body.length} characters`);
    assert.match(body, /\d+ more findings.*left out/);
    assert.ok(!body.includes(findingsPath), 'the cut points to a file nothing wrote');
  });

  it('finds the comment a killed run posted by its key, and posts no second', async () => {
    const comments: { body: string }[] = [];
    const events = ordered();
    const first = await drive(actionsOver(undefined, comments), events);
    const [key] = [...first.state.effects.keys()];
    assert.ok(key !== undefined);
    const lost = events.filter((event) => !(event.type === 'effect.applied' && event.key === key));
    const again = await drive(actionsOver(undefined, comments), lost);
    assert.equal(again.ending.kind, 'succeeded', JSON.stringify(again.ending));
    assert.equal(comments.length, 1);
  });

  it('fails the step, with the reason, where the batch’s steps cannot be read', async () => {
    const comments: { body: string }[] = [];
    const actions = stocktakeActions({
      audits: undefined,
      marks: host(comments),
      brewery: 'acme/brewery',
      isCommit: () => false,
      plan: () => {
        throw new Error('the steps cannot be read');
      },
    });
    const { ending } = await drive(actions);
    assert.equal(ending.kind, 'failed');
    assert.match(ending.kind === 'failed' ? ending.reason : '', /the steps cannot be read/);
    assert.deepEqual(comments, []);
  });
});

describe('the stocktake report action where the shell gives the clone of the Brewery (#1888)', () => {
  it('still names the findings file and its branch in the comment, and pushes the commit', async () => {
    const fakes = clone(undefined);
    const comments: { body: string }[] = [];
    const { ending } = await drive(actionsOver(fakes.audits, comments));
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    assert.deepEqual(fakes.pushes, [`${AUDIT_COMMIT} ${AUDITS_BRANCH}`]);
    const body = comments[0]?.body ?? '';
    assert.ok(body.includes(findingsPath), body);
    assert.ok(body.includes(AUDITS_BRANCH), body);
    assert.doesNotMatch(body, /findings file is not written/);
  });

  it('scans the push from the remote’s tip for the branch, not from the parent of the commit', async () => {
    const fakes = clone(REMOTE_TIP);
    const { ending } = await drive(actionsOver(fakes.audits, []));
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    assert.deepEqual(fakes.scans, [{ from: REMOTE_TIP, to: AUDIT_COMMIT }]);
    assert.deepEqual(fakes.bases, []);
  });

  it('scans the push from the tip of the Brewery’s base while the branch is not on the remote', async () => {
    const fakes = clone(undefined);
    const { ending } = await drive(actionsOver(fakes.audits, []));
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    assert.deepEqual(fakes.scans, [{ from: BASE_TIP, to: AUDIT_COMMIT }]);
    assert.deepEqual(fakes.bases, ['trunk']);
  });
});
