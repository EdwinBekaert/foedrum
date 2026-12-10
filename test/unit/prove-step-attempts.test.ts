// The prove attempts of a step run side by side (ADR 1192e): admission, deadlines and a retry reach
// each of them, not only the step's latest attempt; a prove step whose `when` is false schedules
// none, and no rewind goes to one. Folded events, admit, decide and planTick; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { admit } from '../../src/engine/admit.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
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
  const twoRules: Event[] = [
    ...cropped('roomy'),
    scheduled('prove', 1),
    proofChosenEvent({ ...ref('prove', 1), ...proofA }),
    scheduled('prove', 2),
    proofChosenEvent({ ...ref('prove', 2), ...proofB }),
    started('prove', 1),
    started('prove', 2),
  ];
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

  it("gives a person's retry of the step the latest attempt's proof", () => {
    const events = decided([...twoRules, stuck], {
      kind: 'retry',
      batchId: 'b1',
      by: 'ann',
      via: 'terminal',
    });
    assert.deepStrictEqual(retriedProof(events, 3), proofB);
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
});

describe("decide: the prove step's `when` and a rewind to it (ADR 1192e)", () => {
  const cite = { batch: '908-1', step: 'taste', attempt: 1 };
  const rule: LearningProposal = {
    id: 'poll-needs-a-deadline',
    kind: 'rule',
    text: 'A poll needs a deadline',
    repo: 'brewery',
    scope: { globs: ['src/**'] },
    ruleKind: 'semantic',
    recipe: 'nip',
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
          'step prove proves the list of step crop: rewind to crop, which asks the list again (ADR 1192e)',
      });
    });

    it('is accepted to the step before it', () => {
      assert.equal(decide(fold(events), rewind('crop'), context).kind, 'accepted');
    });
  });
});
