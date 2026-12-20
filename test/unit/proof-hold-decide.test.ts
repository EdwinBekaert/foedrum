// What decide does when the driver holds a prove attempt because the issue of its source changed since
// its approval: the batch goes Stuck on that proof; a continue approves that proof alone
// with `proof.approved`, never the source with `order.approved`; a skip ends that proof alone and the
// list is asked once the others ended. Also the fold and admission of `proof.approved`. Folded events,
// admit and decide; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { admit } from '../../src/engine/admit.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { PROOF_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import {
  attemptReadEvent,
  eventBuilders,
  proofApprovedEvent,
  proofChosenEvent,
  recipeChosenBy,
} from '../helpers/events.ts';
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

/** A finished, committed and read attempt of recipe nip, as a prove attempt may run it again. */
const sourceBatch = (batchId: string, issue: number): Event[] => {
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
    eventBuilders['step.finished']({ ...attempt, at: atNow }),
  ];
};

/** The crop of batch b1 asked a list of two rules, and the prove attempts `attempts` wait to run them. */
const waiting = (attempts: readonly (readonly [number, typeof proofA])[]): Event[] => [
  ...sourceBatch('908-1', 908),
  ...sourceBatch('909-1', 909),
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'repitch', reason: 'label' }),
  scheduled('crop', 1),
  started('crop', 1),
  eventBuilders['step.finished']({
    ...ref('crop', 1),
    at: atNow,
    outcome: {
      kind: 'needs_input',
      questions: [learningQuestion([rule('rule-a', '908-1'), rule('rule-b', '909-1')])],
    },
  }),
  ...attempts.flatMap(([attempt, proof]) => [
    scheduled('prove', attempt),
    proofChosenEvent({ ...ref('prove', attempt), ...proof }),
  ]),
];

const decided = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? [...decision.events] : [];
};

/** The command the driver issues when the source of prove attempt `attempt` changed. */
const proofChanged = (attempt: number, at = past): Command =>
  ({
    kind: 'proof_changed',
    ...ref('prove', attempt),
    repo: 'acme/web',
    issue: 908,
    changes: [{ what: 'body', by: 'stranger', at }],
    more: 0,
    upTo: at,
  }) as unknown as Command;

const answers = (...pairs: { q: string; answer: string }[]): Command => ({
  kind: 'answer',
  ...person,
  answers: pairs,
});
const continued = answers({ q: PROOF_CHANGED_QUESTION, answer: 'continue' });
const skipped = answers({ q: PROOF_CHANGED_QUESTION, answer: 'skip' });

const two = [
  [1, proofA],
  [2, proofB],
] as const;
/** Prove attempt 1 of rule A is held; attempt 2 of rule B waits too. */
const held = (): Event[] => {
  const before = waiting(two);
  return [...before, ...decided(before, proofChanged(1))];
};

const ofType = (events: readonly Event[], type: string) =>
  events.filter((event) => String(event.type) === type);
/** The attempt of the step.scheduled event followed by the proof.chosen of `proposal`. */
const attemptOfProof = (events: readonly Event[], proposal: string): number | undefined => {
  const chosen = events.find(
    (event) => event.type === 'proof.chosen' && event.proposal === proposal,
  );
  return chosen !== undefined && 'attempt' in chosen ? chosen.attempt : undefined;
};

describe('decide: a prove attempt whose source issue changed goes Stuck (ADR 1192f)', () => {
  it('sticks the batch with the proof it holds, the issue and the changes, though a later attempt waits', () => {
    const events = decided(waiting(two), proofChanged(1));
    const [stuck] = ofType(events, 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.deepStrictEqual(stuck.reason, {
      kind: 'proof_changed',
      stepId: 'prove',
      attempt: 1,
      repo: 'acme/web',
      issue: 908,
      changes: [{ what: 'body', by: 'stranger', at: past }],
      more: 0,
      upTo: past,
    });
    assert.deepStrictEqual(stuck.options, ['answer', 'cancel']);
  });

  it('refuses a prove attempt that has started', () => {
    const decision = decide(fold([...waiting(two), started('prove', 1)]), proofChanged(1), context);
    assert.equal(decision.kind, 'refused');
    assert.match(decision.kind === 'refused' ? decision.reason : '', /has started/);
  });

  it('refuses an attempt that proves nothing', () => {
    const plain = [...waiting([]), scheduled('act', 1)];
    const command = { ...proofChanged(1), stepId: 'act' } as Command;
    const decision = decide(fold(plain), command, context);
    assert.equal(decision.kind, 'refused');
    assert.match(decision.kind === 'refused' ? decision.reason : '', /proof|prove/i);
  });
});

describe('decide: a continue approves the held proof alone (ADR 1192f)', () => {
  it('records proof.approved for the attempt that runs the held proof again, up to what it was shown', () => {
    const events = decided(held(), continued);
    const attempt = attemptOfProof(events, 'rule-a');
    assert.ok(attempt !== undefined, JSON.stringify(events));
    assert.deepStrictEqual(ofType(events, 'proof.approved'), [
      proofApprovedEvent({ ...ref('prove', attempt), upTo: past, by: 'ann', via: 'terminal' }),
    ]);
  });

  it('records no order.approved, on the prove batch or on the source', () => {
    const events = decided(held(), continued);
    assert.deepStrictEqual(ofType(events, 'order.approved'), []);
    const next = fold([...held(), ...events]);
    assert.equal(next.batches.get('908-1')?.approvedUpTo, undefined);
    assert.equal(next.batches.get('b1')?.approvedUpTo, undefined);
  });

  it('runs again the held proof and the one beside it, each with its own proof, and approves only the first', () => {
    const events = decided(held(), continued);
    const resumed = ofType(events, 'batch.resumed');
    assert.equal(resumed.length, 1);
    assert.equal(ofType(events, 'step.scheduled').length, 2);
    const a = attemptOfProof(events, 'rule-a');
    const b = attemptOfProof(events, 'rule-b');
    assert.ok(a !== undefined && b !== undefined && a !== b, JSON.stringify(events));
    const approved = ofType(events, 'proof.approved').flatMap((event) =>
      'attempt' in event ? [event.attempt] : [],
    );
    assert.deepStrictEqual(approved, [a]);
  });

  it('keeps the approval of a proof in a log that folds in the order it was written', () => {
    const history = held();
    const events = decided(history, continued);
    assert.doesNotThrow(() => fold([...history, ...events]));
  });
});

describe('decide: a skip ends the held proof alone (ADR 1192f)', () => {
  it('records no approval, and schedules only the proof beside it again', () => {
    const events = decided(held(), skipped);
    assert.deepStrictEqual(ofType(events, 'proof.approved'), []);
    assert.deepStrictEqual(ofType(events, 'order.approved'), []);
    assert.deepStrictEqual(
      ofType(events, 'proof.chosen').map((event) => 'proposal' in event && event.proposal),
      ['rule-b'],
    );
    assert.equal(ofType(events, 'step.scheduled').length, 1);
  });

  it('asks the list once the proof beside it ended', () => {
    const history = [...held(), ...decided(held(), skipped)];
    const attempt = attemptOfProof(history.slice(held().length), 'rule-b');
    assert.ok(attempt !== undefined);
    const running = [...history, started('prove', attempt)];
    const events = decided(running, {
      kind: 'finish',
      ...ref('prove', attempt),
      ending: { kind: 'succeeded', output: null },
    });
    const [stuck] = ofType(events, 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.equal(stuck.reason.kind, 'needs_input');
    assert.equal(stuck.reason.stepId, 'crop');
  });

  it('asks the list at once when the held proof was the only one', () => {
    const before = waiting([[1, proofA]]);
    const history = [...before, ...decided(before, proofChanged(1))];
    const events = decided(history, skipped);
    assert.deepStrictEqual(ofType(events, 'step.scheduled'), []);
    const [stuck] = ofType(events, 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.equal(stuck.reason.kind, 'needs_input');
    assert.equal(stuck.reason.stepId, 'crop');
  });
});

describe('decide: the answers a held proof takes (ADR 1192f)', () => {
  const refused = (command: Command): string => {
    const decision = decide(fold(held()), command, context);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    return decision.kind === 'refused' ? decision.reason : '';
  };

  it('refuses stop, which is how an order that changed ends, and any other word', () => {
    for (const word of ['stop', 'maybe']) {
      refused(answers({ q: PROOF_CHANGED_QUESTION, answer: word }));
    }
  });

  it('refuses another question and two answers', () => {
    refused(answers({ q: 'Keep the old endpoint?', answer: 'continue' }));
    refused(
      answers(
        { q: PROOF_CHANGED_QUESTION, answer: 'continue' },
        { q: PROOF_CHANGED_QUESTION, answer: 'skip' },
      ),
    );
  });

  it('refuses a note, which no brewer would read', () => {
    assert.match(refused({ ...continued, note: 'go ahead' } as Command), /takes no --note/);
  });

  it('accepts continue and skip, so the refusals above are not a refusal of every answer', () => {
    assert.equal(decide(fold(held()), continued, context).kind, 'accepted');
    assert.equal(decide(fold(held()), skipped, context).kind, 'accepted');
  });
});

describe('fold and admit: proof.approved (ADR 1192f)', () => {
  const base = waiting([[1, proofA]]);
  const approval = proofApprovedEvent({
    ...ref('prove', 1),
    upTo: past,
    by: 'ann',
    via: 'terminal',
  });

  it('is kept for an attempt that was scheduled with a proof', () => {
    assert.doesNotThrow(() => fold([...base, approval]));
  });

  it('is refused for an attempt that was never scheduled', () => {
    assert.doesNotThrow(() => fold([...base, approval]));
    assert.throws(() => fold([...base, { ...approval, attempt: 2 } as Event]), {
      name: 'InvalidLogError',
      message: /attempt prove#2 of batch b1 was never scheduled/,
    });
  });

  it('is refused for an attempt that already started', () => {
    assert.doesNotThrow(() => fold([...base, approval]));
    assert.throws(() => fold([...base, started('prove', 1), approval]), {
      name: 'InvalidLogError',
      message: /attempt prove#1 of batch b1 is not scheduled/,
    });
  });

  it('is refused for an attempt that proves nothing', () => {
    assert.doesNotThrow(() => fold([...base, approval]));
    const plain = [...waiting([]), scheduled('act', 1)];
    assert.throws(() => fold([...plain, { ...approval, stepId: 'act' } as Event]), {
      name: 'InvalidLogError',
      message: /no proof/,
    });
  });

  it('is admitted for the attempt of a batch that brews', () => {
    assert.equal(admit(fold(base), [approval]).kind, 'accepted');
  });
});
