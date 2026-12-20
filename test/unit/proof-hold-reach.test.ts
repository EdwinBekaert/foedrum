// The lines of the proof hold that the held-proof tests do not reach: two held proofs one
// after the other, the approval a new round of proofs never inherits, the comments a source heard, the
// later of two approvals, and a source whose attempt has not finished. Folded events, decide, the order
// check and an in-memory driver; no process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import {
  createOrderCheck,
  heardUpTo,
  type OrderActivity,
  PROOF_CHANGED_QUESTION,
} from '../../src/engine/order-changes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import {
  attemptReadEvent,
  eventBuilders,
  proofApprovedEvent,
  proofChosenEvent,
  recipeChosenBy,
} from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { WHY } from '../helpers/rule-why.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const atNow = now.toISOString();
const past = '2026-10-15T11:00:00.000Z';
const ahead = '2026-10-15T13:00:00.000Z';
const sha = 'c'.repeat(40);

const recipes = fakeRecipes({
  repitch: fakeRecipe({
    steps: ['crop', 'prove', 'act'],
    proposes: ['crop'],
    proves: { prove: 'crop' },
    maxAttempts: 5,
    pullRequests: [],
  }),
  nip: fakeRecipe({ steps: ['taste'] }),
});
const context: Context = { now, reminderMs: 48 * hour, routingMs: hour, recipes };

const person = { batchId: 'b1', by: 'ann', via: 'terminal' } as const;
const ref = (stepId: string, attempt: number) => ({ batchId: 'b1', stepId, attempt });
const scheduled = (stepId: string, attempt: number) =>
  eventBuilders['step.scheduled']({ ...ref(stepId, attempt), deadlineAt: ahead });
const started = (stepId: string, attempt: number) =>
  eventBuilders['step.started']({ ...ref(stepId, attempt), at: atNow });

const proofA = { proposal: 'rule-a', source: { batch: '908-1', step: 'taste', attempt: 1 } };
const proofB = { proposal: 'rule-b', source: { batch: '909-1', step: 'taste', attempt: 1 } };
const rule = (id: string, batch: string): LearningProposal => ({
  id,
  kind: 'rule',
  text: `${id} text`,
  repo: 'brewery',
  scope: { globs: ['src/**'] },
  ruleKind: 'semantic',
  recipe: 'nip',
  ...WHY,
  sources: [{ batch, step: 'taste', attempt: 1 }],
});
const list = learningQuestion([rule('rule-a', '908-1'), rule('rule-b', '909-1')]);

/** Batch `batchId` of acme/web#`issue`, whose attempt 1 of `taste` ran, `finished` or not. */
const sourceBatch = (batchId: string, issue: number, finished = true): Event[] => {
  const attempt = { batchId, stepId: 'taste', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue, repo: 'acme/web' } }),
    recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'label' }),
    eventBuilders['step.scheduled'](attempt),
    eventBuilders['step.started']({
      ...attempt,
      at: atNow,
      worktree: {
        repo: 'acme/web',
        path: `work/${batchId}`,
        branch: `foedrum/${batchId}`,
        commit: sha,
      },
    }),
    attemptReadEvent({ ...attempt, at: atNow }),
    ...(finished ? [eventBuilders['step.finished']({ ...attempt, at: atNow })] : []),
  ];
};

/** Batch b1 after the end of attempt 1 of `crop`, which asked the list of two rules. */
const asked = (): Event[] => [
  ...sourceBatch('908-1', 908),
  ...sourceBatch('909-1', 909),
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'repitch', reason: 'label' }),
  scheduled('crop', 1),
  started('crop', 1),
  eventBuilders['step.finished']({
    ...ref('crop', 1),
    at: atNow,
    outcome: { kind: 'needs_input', questions: [list] },
  }),
];

const decided = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? [...decision.events] : [];
};
const ofType = (events: readonly Event[], type: string) =>
  events.filter((event) => String(event.type) === type);
const proposalsOf = (events: readonly Event[]) =>
  ofType(events, 'proof.chosen').map((event) => 'proposal' in event && event.proposal);

const proofChanged = (attempt: number): Command =>
  ({
    kind: 'proof_changed',
    ...ref('prove', attempt),
    repo: 'acme/web',
    issue: 908,
    changes: [{ what: 'body', by: 'stranger', at: past }],
    more: 0,
    upTo: past,
  }) as unknown as Command;
const answer = (word: string): Command => ({
  kind: 'answer',
  ...person,
  answers: [{ q: PROOF_CHANGED_QUESTION, answer: word }],
});

describe('decide: two held proofs, one after the other (ADR 1192f)', () => {
  /** Proof A (attempt 1) is skipped; proof B waits as attempt 3 and is held. */
  const bHeld = (): Event[] => {
    const both = [
      ...asked(),
      scheduled('prove', 1),
      proofChosenEvent({ ...ref('prove', 1), ...proofA }),
      scheduled('prove', 2),
      proofChosenEvent({ ...ref('prove', 2), ...proofB }),
    ];
    const aHeld = [...both, ...decided(both, proofChanged(1))];
    const aSkipped = [...aHeld, ...decided(aHeld, answer('skip'))];
    return [...aSkipped, ...decided(aSkipped, proofChanged(3))];
  };

  it('does not schedule the skipped proof again when the other is skipped', () => {
    const events = decided(bHeld(), answer('skip'));
    assert.deepStrictEqual(ofType(events, 'step.scheduled'), []);
    const [stuck] = ofType(events, 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.equal(stuck.reason.kind, 'needs_input');
  });

  it('does not schedule the skipped proof again when the other is continued', () => {
    const events = decided(bHeld(), answer('continue'));
    assert.equal(ofType(events, 'step.scheduled').length, 1);
    assert.deepStrictEqual(proposalsOf(events), ['rule-b']);
    assert.equal(ofType(events, 'proof.approved').length, 1);
  });
});

describe('decide: the approval of a proof stays with its attempts (ADR 1192f)', () => {
  it('gives the proofs of a new round no approval of the round before', () => {
    const round = [
      ...asked(),
      scheduled('prove', 1),
      proofChosenEvent({ ...ref('prove', 1), ...proofA }),
      proofApprovedEvent({ ...ref('prove', 1), upTo: past, by: 'ann', via: 'terminal' }),
      started('prove', 1),
      eventBuilders['step.finished']({ ...ref('prove', 1), at: atNow }),
      scheduled('crop', 2),
      started('crop', 2),
    ];
    const events = decided(round, {
      kind: 'finish',
      ...ref('crop', 2),
      ending: { kind: 'needs_input', questions: [list] },
    });
    assert.deepStrictEqual(proposalsOf(events), ['rule-a', 'rule-b']);
    assert.deepStrictEqual(ofType(events, 'proof.approved'), []);
  });
});

describe('heardUpTo: the comments a source heard (ADR 1192f)', () => {
  const marks = [
    { repo: 'acme/web', issue: 908, id: 4 },
    { repo: 'Acme/Web', issue: 908, id: 7 },
    { repo: 'acme/web', issue: 909, id: 20 },
    { repo: 'acme/api', issue: 908, id: 30 },
  ];

  it('is the highest id of the repository and the issue, whatever the case of the repository', () => {
    assert.equal(heardUpTo(marks, 'acme/web', 908), 7);
  });

  it('is none for an issue, or a repository, it heard nothing of', () => {
    assert.equal(heardUpTo(marks, 'acme/web', 910), 0);
    assert.equal(heardUpTo(marks, 'acme/docs', 908), 0);
  });

  it('is none for an attempt that recorded no marks', () => {
    assert.equal(heardUpTo(undefined, 'acme/web', 908), 0);
  });
});

describe('the order check of a proof (ADR 1192f)', () => {
  const labelled = '2026-11-10T10:00:00Z';
  const edited = '2026-11-10T11:00:00Z';
  const continued = '2026-11-10T12:00:00Z';
  const activity: OrderActivity = {
    labelled: [{ label: 'foedrum:brew', by: 'maintainer', at: labelled }],
    renamed: [],
    edited: [{ by: 'stranger', at: continued }],
    comments: [],
  };
  const check = createOrderCheck({
    activity: async () => activity,
    users: ['maintainer'],
    login: 'brewery-bot',
    filterOf: () => ({ labels: ['foedrum:brew'] }),
  });
  const source = (...more: Event[]) => {
    const batch = fold([...sourceBatch('908-1', 908), ...more]).batches.get('908-1');
    assert.ok(batch !== undefined);
    return batch;
  };

  it('counts the later of the approval of the source and the approval of the proof', async () => {
    const approvedLater = eventBuilders['order.approved']({
      batchId: '908-1',
      upTo: continued,
      by: 'maintainer',
      via: 'terminal',
    });
    const reads = { heardUpTo: 0, approvedUpTo: edited };
    assert.deepStrictEqual(await check(source(approvedLater), undefined, reads), undefined);
    const earlier = await check(source(), undefined, reads);
    assert.deepStrictEqual(earlier?.changes, [{ what: 'body', by: 'stranger', at: continued }]);
  });
});

describe('a prove attempt whose source attempt has not finished (ADR 1192f)', () => {
  let store: EventStore;
  let driver: Driver;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of [
        ...sourceBatch('908-1', 908, false),
        eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
        recipeChosenBy.label({ batchId: 'b1', recipe: 'repitch', reason: 'label' }),
        eventBuilders['step.scheduled'](ref('prove', 1)),
        proofChosenEvent({ ...ref('prove', 1), ...proofA }),
      ]) {
        tx.append(event);
      }
    });
  });
  afterEach(() => {
    driver.close();
    store.close();
  });

  it('heard no comment, so a comment made after its approval holds nothing', async () => {
    const orderCheck = createOrderCheck({
      activity: async () => ({
        labelled: [{ label: 'foedrum:brew', by: 'maintainer', at: '2026-11-10T10:00:00Z' }],
        renamed: [],
        edited: [],
        comments: [
          {
            id: 1,
            by: 'stranger',
            association: 'NONE',
            created: '2026-11-10T11:00:00Z',
            updated: '2026-11-10T11:00:00Z',
            body: 'Also drop the old API.',
          },
        ],
      }),
      users: ['maintainer'],
      login: 'brewery-bot',
      filterOf: () => ({ labels: ['foedrum:brew'] }),
    });
    const started: unknown[] = [];
    driver = await openDriver({
      store,
      runner: {
        start: ({ ref: attempt }) => {
          started.push(attempt);
          return { ended: new Promise(() => {}), stop: () => {} };
        },
        progress: () => undefined,
      },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      orderCheck,
    });
    await driver.tick();
    assert.equal(started.length, 1);
  });
});
