// A batch `b1` of issue 100 at each kind of stop, with the recipes they run and the answers a
// command gives there, for tests of what the Barkeeper may do at a stop. Plain events: no process.

import { GUEST_BRIEF_QUESTION } from '../../src/engine/guest-brief.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { ORDER_CHANGED_QUESTION, PROOF_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import { ORDER_SECRET_QUESTION } from '../../src/engine/order-secrets.ts';
import { PUSH_REFUSED_QUESTION } from '../../src/engine/push-refused.ts';
import type { Answer, Event, StuckOption, StuckReason } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { attemptReadEvent, eventBuilders, proofChosenEvent, recipeChosenBy } from './events.ts';
import { fakeRecipe, fakeRecipes } from './fake-recipes.ts';
import { findingsStopEvents } from './findings-stop.ts';
import { WHY } from './rule-why.ts';
import { stuckAtEvents } from './stuck-events.ts';
import { planTouching } from './sub-order-plan.ts';

const at = '2026-10-15T12:00:00.000Z';
const tip = 'c'.repeat(40);
const batchId = 'b1';

export const stopRecipes = fakeRecipes({
  'mash-in': fakeRecipe({ steps: ['innkeep'], chooses: ['innkeep'] }),
  nip: fakeRecipe({ steps: ['taste'] }),
  stout: fakeRecipe({
    steps: ['implement', 'taste', 'tidy'],
    routes: { taste: { findings: 'implement' } },
  }),
  asks: fakeRecipe({ steps: ['plan', 'brew'] }),
  check: fakeRecipe({ steps: ['check', 'fix'], verdicts: ['check'] }),
  opens: fakeRecipe({ steps: ['implement', 'open'], actions: { open: 'openPullRequest' } }),
  gated: fakeRecipe({ steps: ['plan', 'gate', 'brew'], actions: { gate: 'gate' } }),
  ideas: fakeRecipe({ steps: ['crop', 'act'], proposes: ['crop'] }),
  repitch: fakeRecipe({
    steps: ['crop', 'prove', 'act'],
    proposes: ['crop'],
    proves: { prove: 'crop' },
    maxAttempts: 5,
    pullRequests: [],
  }),
});

const question = (q: string, options: string[]) => ({
  q,
  options,
  recommended: options[0] ?? '',
  whyBlocking: 'the step cannot go on without it',
});

/**
 * `events` with the router's choice of a recipe in place of a label's, which counts as a person's
 * decision and would refuse the Barkeeper a cancel or another recipe.
 */
const routed = (events: readonly Event[]): Event[] =>
  events.map((event) =>
    event.type === 'batch.recipe_chosen'
      ? recipeChosenBy.router({ batchId: event.batchId, recipe: event.recipe })
      : event,
  );

/** The stop of a batch of `recipe` at `reason`, where the person answers or cancels. */
const answering = (recipe: string, reason: StuckReason): Event[] =>
  routed(stuckAtEvents(recipe, reason, ['answer', 'cancel'], batchId));

/** A stop where every option but answer and approve is offered, once `stepId` used up its attempts. */
export const failedStop = (recipe = 'asks', stepId = 'plan'): Event[] =>
  routed(
    stuckAtEvents(
      recipe,
      { kind: 'attempts_exhausted', stepId, attempts: 2, lastReason: 'tests fail' },
      ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
      batchId,
    ),
  );

/** A batch that asks `questions` at `stepId` of `recipe`. */
const asking = (recipe: string, stepId: string, q: string, options: string[]): Event[] =>
  answering(recipe, { kind: 'needs_input', stepId, questions: [question(q, options)] });

export const RECIPE_QUESTION = 'Which recipe brews this order?';
export const recipeStop = (): Event[] =>
  asking('mash-in', 'innkeep', RECIPE_QUESTION, ['nip', 'stout']);

export const QUESTION = 'Which store should the cache use?';
export const questionsStop = (): Event[] => asking('asks', 'plan', QUESTION, ['sqlite', 'redis']);

export const findingsStop = (): Event[] => routed(findingsStopEvents({ batchId, recipe: 'stout' }));

export const VERDICT_QUESTION = 'Is this report a bug?';
export const verdictStop = (): Event[] =>
  asking('check', 'check', VERDICT_QUESTION, ['brew', 'close']);

export const EVALUATION_QUESTION = 'The evaluation of this change is open: go on?';
export const evaluationStop = (): Event[] =>
  asking('opens', 'open', EVALUATION_QUESTION, ['yes', 'no']);

export const briefStop = (): Event[] => answering('nip', { kind: 'guest_brief', stepId: 'taste' });

export const changedStop = (): Event[] =>
  answering('asks', {
    kind: 'order_changed',
    stepId: 'plan',
    changes: [{ what: 'body', by: 'stranger', at }],
    more: 0,
    upTo: at,
  });

export const sanitizeStop = (): Event[] =>
  answering('asks', {
    kind: 'sanitize',
    stepId: 'plan',
    found: [
      {
        part: { what: 'comment', comment: 501 },
        by: 'stranger',
        at,
        line: 3,
        kind: 'GitHub token',
      },
    ],
    more: 0,
  });

export const pushStop = (): Event[] =>
  answering('opens', {
    kind: 'push_refused',
    stepId: 'open',
    commit: tip,
    findings: [{ commit: tip, place: 'notes/aws.txt', line: 3, kind: 'AWS access key id' }],
    more: 0,
  });

const rule: LearningProposal = {
  id: 'rule-a',
  kind: 'rule',
  text: 'rule-a text',
  repo: 'brewery',
  scope: { globs: ['src/**'] },
  ruleKind: 'semantic',
  recipe: 'nip',
  ...WHY,
  sources: [{ batch: '908-1', step: 'taste', attempt: 1 }],
};

/** A list of two proposals the batch asks which to accept of, with all a stop of questions offers. */
export const PROPOSALS_QUESTION = 'Which proposals are accepted?';
export const proposalsStop = (): Event[] =>
  routed(
    stuckAtEvents(
      'ideas',
      {
        kind: 'needs_input',
        stepId: 'crop',
        questions: [
          question(PROPOSALS_QUESTION, ['Poll with a deadline', 'Name the stub', 'none']),
        ],
      },
      ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
      batchId,
    ),
  );

/** A batch whose proof of the source issue 908 is held, since that issue changed. */
export const heldProofStop = (): Event[] => {
  const source = { batchId: '908-1', stepId: 'taste', attempt: 1 };
  const crop = { batchId, stepId: 'crop', attempt: 1 };
  const prove = { batchId, stepId: 'prove', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId: '908-1', order: { issue: 908, repo: 'acme/web' } }),
    recipeChosenBy.router({ batchId: '908-1', recipe: 'nip' }),
    eventBuilders['step.scheduled'](source),
    eventBuilders['step.started']({
      ...source,
      at,
      worktree: { repo: 'acme/web', path: 'work/908', branch: 'foedrum/908', commit: tip },
    }),
    attemptReadEvent({ ...source, at }),
    eventBuilders['step.finished']({ ...source, at }),
    eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
    recipeChosenBy.router({ batchId, recipe: 'repitch' }),
    eventBuilders['step.scheduled'](crop),
    eventBuilders['step.started']({ ...crop, at }),
    eventBuilders['step.finished']({
      ...crop,
      at,
      outcome: { kind: 'needs_input', questions: [learningQuestion([rule])] },
    }),
    eventBuilders['step.scheduled'](prove),
    proofChosenEvent({
      ...prove,
      proposal: 'rule-a',
      source: { batch: '908-1', step: 'taste', attempt: 1 },
    }),
    eventBuilders['batch.stuck']({
      batchId,
      reason: {
        kind: 'proof_changed',
        stepId: 'prove',
        attempt: 1,
        repo: 'acme/web',
        issue: 908,
        changes: [{ what: 'body', by: 'stranger', at }],
        more: 0,
        upTo: at,
      },
      options: ['answer', 'cancel'],
      remindAt: '2026-10-17T12:00:00.000Z',
      at,
    }),
  ];
};

const reviewOptions: StuckOption[] = ['approve', 'lauter', 'retry', 'recipe', 'cancel'];

/** The attempt of the step `stepId` that succeeded with `output`. */
const succeeded = (stepId: string, output: unknown): Event[] => {
  const attempt = { batchId, stepId, attempt: 1 };
  return [
    eventBuilders['step.scheduled']({ ...attempt, deadlineAt: at }),
    eventBuilders['step.started']({ ...attempt, at }),
    eventBuilders['step.finished']({
      ...attempt,
      at,
      outcome: { kind: 'succeeded', output: output as null },
    }),
  ];
};

/**
 * A batch of `recipe` whose step `stepId` wrote `output` and waits for a person's review of it,
 * after the attempts of `before`.
 */
const reviewing = (
  recipe: string,
  stepId: string,
  output: unknown,
  before: readonly Event[] = [],
): Event[] => {
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
    recipeChosenBy.router({ batchId, recipe }),
    ...before,
    ...succeeded(stepId, output),
    eventBuilders['batch.stuck']({
      batchId,
      reason: { kind: 'plan_review', stepId, attempt: 1 },
      options: reviewOptions,
      remindAt: '2026-10-17T12:00:00.000Z',
      at,
    }),
  ];
};

export const planStop = (plan: unknown = planTouching(['src/a.ts'])): Event[] =>
  reviewing('asks', 'plan', plan);

export const scopeStop = (): Event[] =>
  reviewing('asks', 'plan', {
    status: 'done',
    summary: 'Scoped the pilot',
    assumptions: [],
    points: [{ number: 1, text: 'Cache the lookup of a route', tokenHint: 'about 40k' }],
  });

/** The human gate of a batch, after the step that wrote `plan` when one is given. */
export const gateStop = (plan?: unknown): Event[] =>
  reviewing('gated', 'gate', null, plan === undefined ? [] : succeeded('plan', plan));

/** What a command that answers a stop gives: the answers to its one question. */
export const reply = (q: string, answer: string): { answers: Answer[] } => ({
  answers: [{ q, answer }],
});

export const replies = {
  recipe: reply(RECIPE_QUESTION, 'nip'),
  questions: reply(QUESTION, 'sqlite'),
  verdict: reply(VERDICT_QUESTION, 'brew'),
  evaluation: reply(EVALUATION_QUESTION, 'yes'),
  brief: reply(GUEST_BRIEF_QUESTION, 'post'),
  briefStop: reply(GUEST_BRIEF_QUESTION, 'stop'),
  changedContinue: reply(ORDER_CHANGED_QUESTION, 'continue'),
  changedStop: reply(ORDER_CHANGED_QUESTION, 'stop'),
  sanitizeContinue: reply(ORDER_SECRET_QUESTION, 'continue'),
  sanitizeKeep: reply(ORDER_SECRET_QUESTION, 'keep'),
  sanitizeStop: reply(ORDER_SECRET_QUESTION, 'stop'),
  pushAllow: { ...reply(PUSH_REFUSED_QUESTION, 'allow'), why: 'a build output the scan flagged' },
  pushStop: reply(PUSH_REFUSED_QUESTION, 'stop'),
  proofContinue: reply(PROOF_CHANGED_QUESTION, 'continue'),
  proofSkip: reply(PROOF_CHANGED_QUESTION, 'skip'),
  proposalNumbers: reply(PROPOSALS_QUESTION, '1'),
  proposalsNone: reply(PROPOSALS_QUESTION, 'none'),
};
