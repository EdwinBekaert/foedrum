// The prove attempts of a step run side by side: admission, deadlines and a retry reach
// each of them, not only the step's latest attempt; a prove step whose `when` is false schedules
// none, and no rewind goes to one. Folded events, admit, decide and planTick; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { admit } from '../../src/engine/admit.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { ORDER_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import { planTick } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import {
  attemptReadEvent,
  eventBuilders,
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
  learn: fakeRecipe({
    steps: ['crop', 'prove', 'act'],
    proposes: ['crop'],
    proves: { prove: 'crop' },
    pullRequests: [],
  }),
  // Room for one retry after the two attempts a test starts with.
  roomy: fakeRecipe({
    steps: ['crop', 'prove', 'act'],
    proposes: ['crop'],
    proves: { prove: 'crop' },
    maxAttempts: 3,
    pullRequests: [],
  }),
  gated: fakeRecipe({
    steps: ['crop', 'prove', 'act'],
    proposes: ['crop'],
    proves: { prove: 'crop' },
    skips: { prove: "crop.mode == 'quick'" },
    pullRequests: [],
  }),
});
const context: Context = { now, reminderMs: 48 * hour, routingMs: hour, recipes };

const decided = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? [...decision.events] : [];
};

const ref = (stepId: string, attempt: number) => ({ batchId: 'b1', stepId, attempt });
const scheduled = (stepId: string, attempt: number, deadlineAt = ahead, extra = {}) =>
  eventBuilders['step.scheduled']({ ...ref(stepId, attempt), deadlineAt, ...extra });
const started = (stepId: string, attempt: number) =>
  eventBuilders['step.started']({ ...ref(stepId, attempt), at: atNow });

/** Batch b1 of recipe `recipe`, after a finished `crop`. */
const cropped = (recipe = 'learn'): Event[] => [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe, reason: 'label' }),
  scheduled('crop', 1),
  started('crop', 1),
  eventBuilders['step.finished']({ ...ref('crop', 1), at: atNow }),
];

/** Two prove attempts of b1 side by side: attempt 1 due at `first`, attempt 2 at `ahead`, both started. */
const proving = (first = past): Event[] => [
  ...cropped(),
  scheduled('prove', 1, first),
  proofChosenEvent(ref('prove', 1)),
  scheduled('prove', 2),
  proofChosenEvent(ref('prove', 2)),
  started('prove', 1),
  started('prove', 2),
];

/** Two attempts of the plain step `act`, which replace each other. */
const acting: Event[] = [
  ...cropped(),
  scheduled('act', 1, past),
  started('act', 1),
  scheduled('act', 2),
  started('act', 2),
];

const cite = { batch: '908-1', step: 'taste', attempt: 1 };
const rule: LearningProposal = {
  id: 'poll-needs-a-deadline',
  kind: 'rule',
  text: 'A poll needs a deadline',
  repo: 'brewery',
  scope: { globs: ['src/**'] },
  ruleKind: 'semantic',
  recipe: 'nip',
  ...WHY,
  sources: [cite],
};
// An attempt of recipe nip a prove attempt can run again: finished, committed and read.
const taste = ref('taste', 1);
const store: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '908-1', order: { issue: 908 } }),
  recipeChosenBy.label({ batchId: '908-1', recipe: 'nip', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...taste, batchId: '908-1' }),
  eventBuilders['step.started']({
    ...taste,
    batchId: '908-1',
    at: atNow,
    worktree: { repo: 'acme/web', path: 'work/908-1', branch: 'foedrum/908-1', commit: sha },
  }),
  attemptReadEvent({ ...taste, batchId: '908-1', at: atNow }),
  eventBuilders['step.finished']({ ...taste, batchId: '908-1', at: atNow }),
];

describe('admit: the prove attempts of a step run side by side (ADR 1192e)', () => {
  const finish = (stepId: string) =>
    eventBuilders['step.finished']({ ...ref(stepId, 1), at: atNow });

  it('lets a prove attempt that a later one followed finish', () => {
    assert.equal(admit(fold(proving()), [finish('prove')]).kind, 'accepted');
  });

  it('lets a prove attempt that a later one followed start', () => {
    const waiting = [...cropped(), scheduled('prove', 1), proofChosenEvent(ref('prove', 1))];
    const events = [...waiting, scheduled('prove', 2), proofChosenEvent(ref('prove', 2))];
    assert.equal(admit(fold(events), [started('prove', 1)]).kind, 'accepted');
  });

  it('still refuses the end of an attempt of a plain step that a later one followed', () => {
    const decision = admit(fold(acting), [finish('act')]);
    assert.equal(decision.kind, 'refused');
    assert.match(
      decision.kind === 'refused' ? decision.reason : '',
      /attempt act#1 of batch b1 is not the latest attempt of its step/,
    );
  });
});

describe("deadlines: a prove attempt that is not its step's latest has one (ADR 1192e)", () => {
  const tick = (events: Event[]) =>
    planTick({
      state: fold(events),
      due: [{ batchId: 'b1', deadlineAt: new Date(past) }],
      expiredLeases: [],
      progress: { progress: () => undefined },
      recipes,
      now,
    });

  it('has the supervisor expire it, while the later attempt still has time', () => {
    assert.deepStrictEqual(tick(proving()).commands, [
      { kind: 'expire', batchId: 'b1', stepId: 'prove', attempt: 1 },
    ]);
  });

  it('has the supervisor expire no attempt of a plain step that a later one followed', () => {
    assert.deepStrictEqual(tick(acting).commands, []);
  });

  it('has decide stick the batch on it, with its step', () => {
    const events = decided(proving(), { kind: 'expire', ...ref('prove', 1) });
    const stuck = events.find((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.deepStrictEqual(stuck.reason, {
      kind: 'deadline_passed',
      stepId: 'prove',
      deadlineAt: past,
    });
  });

  it('has decide refuse to expire an attempt of a plain step that a later one followed', () => {
    const decision = decide(fold(acting), { kind: 'expire', ...ref('act', 1) }, context);
    assert.deepStrictEqual(decision, {
      kind: 'refused',
      reason: 'attempt act#1 of batch b1 is not running',
    });
  });

  it('has decide refuse to expire a prove attempt that finished', () => {
    const events = [
      ...proving(),
      eventBuilders['step.finished']({ ...ref('prove', 1), at: atNow }),
    ];
    const decision = decide(fold(events), { kind: 'expire', ...ref('prove', 1) }, context);
    assert.deepStrictEqual(decision, {
      kind: 'refused',
      reason: 'attempt prove#1 of batch b1 is not running',
    });
  });
});

describe('decide: a retry of a prove attempt proves what the attempt it retries proved (ADR 1192e)', () => {
  const proofA = { proposal: 'rule-a', source: { batch: '1-1', step: 'taste', attempt: 1 } };
  const proofB = { proposal: 'rule-b', source: { batch: '2-1', step: 'taste', attempt: 2 } };
  // Prove attempt 1 proves rule A, attempt 2 rule B, both started.
  const twoRulesIn = (recipe: string): Event[] => [
    ...cropped(recipe),
    scheduled('prove', 1),
    proofChosenEvent({ ...ref('prove', 1), ...proofA }),
    scheduled('prove', 2),
    proofChosenEvent({ ...ref('prove', 2), ...proofB }),
    started('prove', 1),
    started('prove', 2),
  ];
  const twoRules = twoRulesIn('roomy');
  const retriedProof = (events: Event[], attempt: number): unknown => {
    const next = fold([...twoRules, ...events]);
    return next.batches.get('b1')?.steps.get('prove')?.attempts.get(attempt)?.proof;
  };
  const failed = (attempt: number): Command => ({
    kind: 'finish',
    ...ref('prove', attempt),
    ending: { kind: 'failed', retryable: true, reason: 'tool crashed' },
  });
  const stuck = eventBuilders['batch.stuck']({
    at: atNow,
    batchId: 'b1',
    reason: { kind: 'blocked', stepId: 'prove', blockerKind: 'environment', summary: 'down' },
    options: ['retry', 'rewind', 'cancel'],
    remindAt: ahead,
  });

  it("records the lost earlier attempt's proof for its retry, not the latest attempt's", () => {
    const events = decided(twoRules, { kind: 'lose', ...ref('prove', 1), reason: 'lease expired' });
    assert.deepStrictEqual(retriedProof(events, 3), proofA);
  });

  it("records the failed earlier attempt's proof for its retry", () => {
    const events = decided(twoRules, failed(1));
    assert.deepStrictEqual(retriedProof(events, 3), proofA);
  });

  it("schedules a person's retry of the step for each rule the Stuck abandoned", () => {
    const events = decided([...twoRules, stuck], {
      kind: 'retry',
      batchId: 'b1',
      by: 'ann',
      via: 'terminal',
    });
    assert.deepStrictEqual(retriedProof(events, 3), proofA);
    assert.deepStrictEqual(retriedProof(events, 4), proofB);
  });

  it('gives the retry of a plain step no proof', () => {
    const plain = [...cropped('roomy'), ...acting.slice(cropped().length)];
    const events = decided(plain, { kind: 'lose', ...ref('act', 2), reason: 'lease expired' });
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'proof.chosen'),
      [],
    );
    assert.ok(events.some((event) => event.type === 'step.scheduled' && event.retry === true));
  });

  // Recipe `learn` allows two attempts of a step: with the sibling's attempt in the count, the
  // first failure of either of two rules would leave no retry.
  it('gives a rule a retry although the attempts of the other rules fill the step', () => {
    const events = decided(twoRulesIn('learn'), failed(1));
    const next = fold([...twoRulesIn('learn'), ...events]);
    const retry = next.batches.get('b1')?.steps.get('prove')?.attempts.get(3);
    assert.deepStrictEqual(retry?.proof, proofA);
    assert.equal(
      events.some((event) => event.type === 'batch.stuck'),
      false,
    );
  });

  it("counts a rule's own attempts against its retries, whichever the other rules ran", () => {
    const afterFirst = [...twoRulesIn('learn'), ...decided(twoRulesIn('learn'), failed(1))];
    const retrying = [...afterFirst, started('prove', 3)];
    const events = decided(retrying, failed(3));
    const stuck = events.find((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.deepStrictEqual(stuck.reason, {
      kind: 'attempts_exhausted',
      stepId: 'prove',
      attempts: 2,
      lastReason: 'tool crashed',
    });
  });

  // One rule proved on two sources (attempts 1 and 2), or two rules on one source.
  const sameRule = { proposal: 'rule-a', source: { batch: '3-1', step: 'taste', attempt: 1 } };
  const sameSource = { proposal: 'rule-b', source: proofA.source };
  const provingTwo = (second: typeof sameRule): Event[] => [
    ...cropped('learn'),
    scheduled('prove', 1),
    proofChosenEvent({ ...ref('prove', 1), ...proofA }),
    scheduled('prove', 2),
    proofChosenEvent({ ...ref('prove', 2), ...second }),
    started('prove', 1),
    started('prove', 2),
  ];
  const endedUnrun = (attempt: number): Command => ({
    kind: 'finish',
    ...ref('prove', attempt),
    ending: { kind: 'failed', retryable: false, reason: 'its commit is gone' },
  });

  it("gives a source a retry although the rule's attempts on its other sources ended unrun", () => {
    const first = decided(provingTwo(sameRule), endedUnrun(1));
    const history = [...provingTwo(sameRule), ...first];
    const events = decided(history, failed(2));
    assert.equal(
      events.some((event) => event.type === 'batch.stuck'),
      false,
      JSON.stringify(events),
    );
    const retry = fold([...history, ...events])
      .batches.get('b1')
      ?.steps.get('prove')
      ?.attempts.get(3);
    assert.deepStrictEqual(retry?.proof, sameRule);
    assert.equal(retry?.retry, true);
  });

  it("counts a source's own attempts of a rule against its retries", () => {
    // Attempt 1 failed and was retried as attempt 2, on the same source: two attempts of recipe learn.
    const history = [
      ...cropped('learn'),
      scheduled('prove', 1),
      proofChosenEvent({ ...ref('prove', 1), ...proofA }),
      started('prove', 1),
      eventBuilders['step.finished']({
        ...ref('prove', 1),
        at: atNow,
        outcome: { kind: 'failed', retryable: true, reason: 'tool crashed' },
      }),
      scheduled('prove', 2, ahead, { retry: true }),
      proofChosenEvent({ ...ref('prove', 2), ...proofA }),
      started('prove', 2),
    ];
    const stuck = decided(history, failed(2)).find((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck');
    assert.equal(stuck.reason.kind, 'attempts_exhausted');
  });

  it('gives a rule a retry although the attempts of the other rules on its source fill the step', () => {
    const history = provingTwo(sameSource);
    const events = decided(history, failed(1));
    const retry = fold([...history, ...events])
      .batches.get('b1')
      ?.steps.get('prove')
      ?.attempts.get(3);
    assert.deepStrictEqual(retry?.proof, proofA);
    assert.equal(
      events.some((event) => event.type === 'batch.stuck'),
      false,
    );
  });
});

describe('decide: a skip of a prove attempt that is Stuck (ADR 1192e)', () => {
  // The crop that asked the list, and the prove attempts of its rules, the first past its deadline.
  const asked: Event[] = [
    ...store,
    ...cropped('learn').slice(0, 4),
    eventBuilders['step.finished']({
      ...ref('crop', 1),
      at: atNow,
      outcome: { kind: 'needs_input', questions: [learningQuestion([rule])] },
    }),
    scheduled('prove', 1, past),
    proofChosenEvent(ref('prove', 1)),
    started('prove', 1),
  ];
  const skip: Command = { kind: 'skip', batchId: 'b1', by: 'ann', via: 'terminal' };

  it('asks the list it proves, which no later step would', () => {
    const stuck = decided(asked, { kind: 'expire', ...ref('prove', 1) });
    const events = decided([...asked, ...stuck], skip);
    const next = events.find((event) => event.type === 'batch.stuck');
    assert.ok(next?.type === 'batch.stuck', JSON.stringify(events));
    assert.equal(next.reason.kind, 'needs_input');
    assert.equal(next.reason.stepId, 'crop');
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'step.scheduled'),
      [],
    );
  });
});

describe('decide: a Stuck prove step that has no attempt in the batch (ADR 1192e)', () => {
  // The stop names the prove step, which the batch never scheduled.
  const noAttempt: Event[] = [
    ...store,
    ...cropped('learn').slice(0, 4),
    eventBuilders['step.finished']({
      ...ref('crop', 1),
      at: atNow,
      outcome: { kind: 'needs_input', questions: [learningQuestion([rule])] },
    }),
    eventBuilders['batch.stuck']({
      at: atNow,
      batchId: 'b1',
      reason: { kind: 'deadline_passed', stepId: 'prove', deadlineAt: past },
      options: ['retry', 'skip', 'cancel'],
      remindAt: ahead,
    }),
  ];
  const person = { batchId: 'b1', by: 'ann', via: 'terminal' } as const;

  it('asks the list on a skip', () => {
    const next = decided(noAttempt, { kind: 'skip', ...person }).find(
      (event) => event.type === 'batch.stuck',
    );
    assert.ok(next?.type === 'batch.stuck');
    assert.equal(next.reason.kind, 'needs_input');
    assert.equal(next.reason.stepId, 'crop');
  });

  it('schedules nothing on a retry', () => {
    const events = decided(noAttempt, { kind: 'retry', ...person });
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'step.scheduled'),
      [],
    );
  });
});

describe('decide: a driver that takes the batch gives each waiting attempt a deadline (ADR 1192e)', () => {
  const rescheduled = (events: Event[]): string[] =>
    decided(events, { kind: 'take', batchId: 'b1' }).flatMap((event) =>
      event.type === 'step.rescheduled' ? [`${event.stepId}#${event.attempt}`] : [],
    );

  it('reaches every prove attempt that has not started, not only the latest', () => {
    const prove = [
      ...cropped(),
      scheduled('prove', 1, past),
      proofChosenEvent(ref('prove', 1)),
      scheduled('prove', 2, past),
      proofChosenEvent(ref('prove', 2)),
    ];
    assert.deepStrictEqual(rescheduled(prove), ['prove#1', 'prove#2']);
  });

  it('reaches the latest attempt of a plain step only', () => {
    const acts = [scheduled('act', 1, past), scheduled('act', 2, past)];
    assert.deepStrictEqual(rescheduled([...cropped(), ...acts]), ['act#2']);
  });
});

describe('decide: a prove attempt scheduled again carries its proof (ADR 1192e)', () => {
  const proofA = { proposal: 'rule-a', source: { batch: '1-1', step: 'taste', attempt: 1 } };
  const question = {
    q: 'Keep it?',
    options: ['keep', 'drop'],
    recommended: 'keep',
    whyBlocking: 'it is old',
  };
  const asking: Event[] = [
    ...cropped(),
    scheduled('prove', 1),
    proofChosenEvent({ ...ref('prove', 1), ...proofA }),
    started('prove', 1),
    eventBuilders['step.finished']({
      ...ref('prove', 1),
      at: atNow,
      outcome: { kind: 'needs_input', questions: [question] },
    }),
    eventBuilders['batch.stuck']({
      at: atNow,
      batchId: 'b1',
      reason: { kind: 'needs_input', stepId: 'prove', questions: [question] },
      options: ['answer', 'cancel'],
      remindAt: ahead,
    }),
  ];

  it("records it for the attempt a person's answer schedules", () => {
    const events = decided(asking, {
      kind: 'answer',
      batchId: 'b1',
      by: 'ann',
      via: 'terminal',
      answers: [{ q: question.q, answer: 'keep' }],
    });
    const scheduledAgain = events.find((event) => event.type === 'step.scheduled');
    assert.ok(scheduledAgain?.type === 'step.scheduled', JSON.stringify(events));
    assert.equal(scheduledAgain.answered, true);
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'proof.chosen'),
      [proofChosenEvent({ ...ref('prove', 2), ...proofA })],
    );
  });
});

describe("decide: a person's retry, answer or continue of a prove step (ADR 1192e)", () => {
  const proofA = { proposal: 'rule-a', source: { batch: '1-1', step: 'taste', attempt: 1 } };
  const proofB = { proposal: 'rule-b', source: { batch: '2-1', step: 'taste', attempt: 2 } };
  const question = {
    q: 'Keep it?',
    options: ['keep', 'drop'],
    recommended: 'keep',
    whyBlocking: 'it is old',
  };
  const person = { batchId: 'b1', by: 'ann', via: 'terminal' } as const;
  // Prove attempt 1 proves rule A, attempt 2 rule B, both started.
  const twoRules: Event[] = [
    ...cropped(),
    scheduled('prove', 1),
    proofChosenEvent({ ...ref('prove', 1), ...proofA }),
    scheduled('prove', 2),
    proofChosenEvent({ ...ref('prove', 2), ...proofB }),
    started('prove', 1),
    started('prove', 2),
  ];
  const after = (events: Event[], more: Event[]) => fold([...events, ...more]);
  const attemptOf = (events: Event[], attempt: number) =>
    after(events, []).batches.get('b1')?.steps.get('prove')?.attempts.get(attempt);

  it('proves nothing for a rule whose attempt failed for good, and leaves the batch and the other rule running', () => {
    // Rule A fails for good while rule B, the step's latest attempt, still runs: no Stuck, no retry.
    const events = decided(twoRules, {
      kind: 'finish',
      ...ref('prove', 1),
      ending: { kind: 'failed', retryable: false, reason: 'tool crashed' },
    });
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'batch.stuck' || event.type === 'step.scheduled'),
      [],
    );
    const ended = attemptOf([...twoRules, ...events], 1);
    assert.equal(ended?.phase, 'finished');
    assert.equal(attemptOf([...twoRules, ...events], 2)?.phase, 'started');
  });

  it('goes on to the step after once the rule that succeeded is the only one left, with no retry of the one that failed for good', () => {
    const finishedB = eventBuilders['step.finished']({ ...ref('prove', 2), at: atNow });
    const events = decided([...twoRules, finishedB], {
      kind: 'finish',
      ...ref('prove', 1),
      ending: { kind: 'failed', retryable: false, reason: 'tool crashed' },
    });
    assert.equal(
      events.some((event) => event.type === 'batch.stuck'),
      false,
    );
    assert.deepStrictEqual(
      events.flatMap((event) => (event.type === 'step.scheduled' ? [event.stepId] : [])),
      ['act'],
    );
    assert.equal(attemptOf([...twoRules, finishedB, ...events], 3), undefined);
  });

  // Rule A's attempt 1 is past its deadline while rule B's attempt 2, the step's latest, still runs.
  const aDue: Event[] = [
    ...cropped(),
    scheduled('prove', 1, past),
    proofChosenEvent({ ...ref('prove', 1), ...proofA }),
    scheduled('prove', 2),
    proofChosenEvent({ ...ref('prove', 2), ...proofB }),
    started('prove', 1),
    started('prove', 2),
  ];

  it("schedules the rule whose attempt a deadline stopped, not the latest rule, and the rule it abandoned, in a person's retry", () => {
    const stopped = decided(aDue, { kind: 'expire', ...ref('prove', 1) });
    const history = [...aDue, ...stopped];
    const retried = [...history, ...decided(history, { kind: 'retry', ...person })];
    assert.deepStrictEqual(attemptOf(retried, 3)?.proof, proofA);
    assert.equal(attemptOf(retried, 3)?.retry, true);
    assert.deepStrictEqual(attemptOf(retried, 4)?.proof, proofB);
    assert.equal(attemptOf(retried, 5), undefined);
  });

  it("leaves a rule that succeeded as it is when a person's retry runs the rule a deadline stopped again", () => {
    const finishedB = eventBuilders['step.finished']({ ...ref('prove', 2), at: atNow });
    const stopped = decided([...aDue, finishedB], { kind: 'expire', ...ref('prove', 1) });
    const history = [...aDue, finishedB, ...stopped];
    const retried = [...history, ...decided(history, { kind: 'retry', ...person })];
    assert.deepStrictEqual(attemptOf(retried, 3)?.proof, proofA);
    assert.equal(attemptOf(retried, 4), undefined);
  });

  it('resumes the session of a rule whose running attempt a deadline stopped', () => {
    const late = [
      ...cropped(),
      scheduled('prove', 1, past),
      proofChosenEvent({ ...ref('prove', 1), ...proofA }),
      started('prove', 1),
    ];
    const stopped = decided(late, { kind: 'expire', ...ref('prove', 1) });
    const history = [...late, ...stopped];
    const retried = [...history, ...decided(history, { kind: 'retry', ...person })];
    assert.equal(attemptOf(retried, 2)?.retry, true);
  });

  it('answers the question of the rule that asked it, and runs the other rule it abandoned again', () => {
    const asked = decided(twoRules, {
      kind: 'finish',
      ...ref('prove', 1),
      ending: { kind: 'needs_input', questions: [question] },
    });
    const history = [...twoRules, ...asked];
    const answered = [
      ...history,
      ...decided(history, {
        kind: 'answer',
        ...person,
        answers: [{ q: question.q, answer: 'keep' }],
      }),
    ];
    assert.deepStrictEqual(attemptOf(answered, 3)?.proof, proofA);
    assert.equal(attemptOf(answered, 3)?.answered, true);
    assert.deepStrictEqual(attemptOf(answered, 4)?.proof, proofB);
    assert.equal(attemptOf(answered, 4)?.answered, undefined);
  });

  it("resumes the session of each rule a person's stop cut off", () => {
    const stopped = decided(twoRules, {
      kind: 'stop',
      order: { issue: 100 },
      by: 'ann',
      via: 'terminal',
    });
    const history = [...twoRules, ...stopped];
    const retried = [...history, ...decided(history, { kind: 'retry', ...person })];
    assert.equal(attemptOf(retried, 3)?.retry, true);
    assert.equal(attemptOf(retried, 4)?.retry, true);
  });

  it('schedules each rule again when a person continues a changed order', () => {
    const waiting: Event[] = [
      ...cropped(),
      scheduled('prove', 1),
      proofChosenEvent({ ...ref('prove', 1), ...proofA }),
      scheduled('prove', 2),
      proofChosenEvent({ ...ref('prove', 2), ...proofB }),
    ];
    const changed = decided(waiting, {
      kind: 'order_changed',
      ...ref('prove', 2),
      changes: [{ what: 'body', by: 'stranger', at: past }],
      more: 0,
      upTo: past,
    });
    const history = [...waiting, ...changed];
    const continued = [
      ...history,
      ...decided(history, {
        kind: 'answer',
        ...person,
        answers: [{ q: ORDER_CHANGED_QUESTION, answer: 'continue' }],
      }),
    ];
    assert.deepStrictEqual(attemptOf(continued, 3)?.proof, proofA);
    assert.deepStrictEqual(attemptOf(continued, 4)?.proof, proofB);
  });

  it('gives a rule scheduled again the route, retry and answer marks of the attempt it runs again', () => {
    const marks = { route: { from: 'crop', why: 'failed' }, retry: true, answered: true };
    const waiting: Event[] = [
      ...cropped(),
      scheduled('prove', 1),
      proofChosenEvent({ ...ref('prove', 1), ...proofA }),
      scheduled('prove', 2, ahead, marks),
      proofChosenEvent({ ...ref('prove', 2), ...proofB }),
    ];
    const changed = decided(waiting, {
      kind: 'order_changed',
      ...ref('prove', 2),
      changes: [{ what: 'body', by: 'stranger', at: past }],
      more: 0,
      upTo: past,
    });
    const history = [...waiting, ...changed];
    const continued = [
      ...history,
      ...decided(history, {
        kind: 'answer',
        ...person,
        answers: [{ q: ORDER_CHANGED_QUESTION, answer: 'continue' }],
      }),
    ];
    const own = attemptOf(continued, 3);
    const marked = attemptOf(continued, 4);
    assert.deepStrictEqual(own?.proof, proofA);
    assert.equal(own?.route, undefined);
    assert.equal(own?.retry, undefined);
    assert.equal(own?.answered, undefined);
    assert.deepStrictEqual(marked?.proof, proofB);
    assert.deepStrictEqual(marked?.route, marks.route);
    assert.equal(marked?.retry, true);
    assert.equal(marked?.answered, true);
  });

  it('runs again the rules of a list whose step has not started yet on the batch', () => {
    const waiting: Event[] = [
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
      scheduled('prove', 1),
      proofChosenEvent({ ...ref('prove', 1), ...proofA }),
    ];
    const changed = decided(waiting, {
      kind: 'order_changed',
      ...ref('prove', 1),
      changes: [{ what: 'body', by: 'stranger', at: past }],
      more: 0,
      upTo: past,
    });
    const history = [...waiting, ...changed];
    const continued = [
      ...history,
      ...decided(history, {
        kind: 'answer',
        ...person,
        answers: [{ q: ORDER_CHANGED_QUESTION, answer: 'continue' }],
      }),
    ];
    assert.deepStrictEqual(attemptOf(continued, 2)?.proof, proofA);
  });

  it('counts the retries of a rule in the round of its list, not the rounds before', () => {
    // Round one of the list: rule A failed its one attempt. Round two asks the list again.
    const roundTwo: Event[] = [
      ...cropped(),
      scheduled('prove', 1),
      proofChosenEvent({ ...ref('prove', 1), ...proofA }),
      started('prove', 1),
      eventBuilders['step.finished']({
        ...ref('prove', 1),
        at: atNow,
        outcome: { kind: 'failed', retryable: true, reason: 'tool crashed' },
      }),
      scheduled('crop', 2),
      started('crop', 2),
      eventBuilders['step.finished']({ ...ref('crop', 2), at: atNow }),
      scheduled('prove', 2),
      proofChosenEvent({ ...ref('prove', 2), ...proofA }),
      started('prove', 2),
    ];
    const events = decided(roundTwo, {
      kind: 'finish',
      ...ref('prove', 2),
      ending: { kind: 'failed', retryable: true, reason: 'tool crashed' },
    });
    assert.equal(
      events.some((event) => event.type === 'batch.stuck'),
      false,
    );
    const retry = after(roundTwo, events).batches.get('b1')?.steps.get('prove')?.attempts.get(3);
    assert.equal(retry?.retry, true);
    assert.deepStrictEqual(retry?.proof, proofA);
  });
});

describe('fold: the proof of a prove attempt is chosen once (ADR 1192e)', () => {
  it('refuses a second proof.chosen on the same attempt', () => {
    const events = [
      ...cropped(),
      scheduled('prove', 1),
      proofChosenEvent(ref('prove', 1)),
      proofChosenEvent({ ...ref('prove', 1), proposal: 'other' }),
    ];
    assert.throws(() => fold(events), /already has its proof/);
  });
});

describe("decide: the prove step's `when` and a rewind to it (ADR 1192e)", () => {
  const cropEnds: Command = {
    kind: 'finish',
    ...ref('crop', 1),
    ending: { kind: 'needs_input', questions: [learningQuestion([rule])] },
  };
  const cropping = (recipe: string): Event[] => [...store, ...cropped(recipe).slice(0, 4)];

  it('schedules the prove attempt of a prove step whose `when` is true', () => {
    const events = decided(cropping('learn'), cropEnds);
    assert.deepStrictEqual(
      events.flatMap((event) => (event.type === 'step.scheduled' ? [event.stepId] : [])),
      ['prove'],
    );
  });

  it('records a prove step whose `when` is false as skipped, schedules none and asks the list', () => {
    const events = decided(cropping('gated'), cropEnds);
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'step.skipped'),
      [
        eventBuilders['step.skipped']({
          batchId: 'b1',
          stepId: 'prove',
          when: "crop.mode == 'quick'",
        }),
      ],
    );
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'step.scheduled'),
      [],
    );
    const stuck = events.find((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.equal(stuck.reason.kind, 'needs_input');
  });

  describe('a rewind', () => {
    const stuck = eventBuilders['batch.stuck']({
      at: atNow,
      batchId: 'b1',
      reason: { kind: 'blocked', stepId: 'prove', blockerKind: 'environment', summary: 'down' },
      options: ['retry', 'rewind', 'cancel'],
      remindAt: ahead,
    });
    const rewind = (toStepId: string): Command => ({
      kind: 'rewind',
      batchId: 'b1',
      toStepId,
      shas: { 'acme/web': sha },
      by: 'octocat',
      via: 'plugin',
    });
    const events = [...proving(), stuck];

    it('is refused to the prove step, naming the step it proves', () => {
      assert.deepStrictEqual(decide(fold(events), rewind('prove'), context), {
        kind: 'refused',
        reason:
          'step prove proves the list of step crop: rewind to crop, which asks the list again',
      });
    });

    it('is accepted to the step before it', () => {
      assert.equal(decide(fold(events), rewind('crop'), context).kind, 'accepted');
    });
  });
});
