// What the tests of a learning list's proofs share (ADR 1192h): the finished attempt a prove attempt
// runs again, the Brewery batch whose crop proposes the one rule that attempt is the source of, and
// the recipes of both.

import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { AttemptReads, Event } from '../../src/schemas/events.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { attemptReadEvent, eventBuilders, proofChosenEvent, recipeChosenBy } from './events.ts';
import { fakeRecipe, fakeRecipes } from './fake-recipes.ts';
import { cite, proposalOf } from './learning-store.ts';

export const at = '2026-10-15T12:00:00.000Z';
const sha = 'c'.repeat(40);

export const RULE = 'poll-needs-a-deadline';
/** The attempt the rule cites: the first taste attempt of batch 1-1, of recipe `stout`. */
export const SOURCE = cite('1-1', 'taste');
/** The line its source handed over. */
export const SAID = 'Name every stub in the order';
/** What an attempt read, as its out doc digests. */
export const READ: AttemptReads = { brewer: 'b'.repeat(64), inputs: [], comments: [], rules: [] };

/** The attempts of the batch `12-1`, whose recipe `pale` crops, proves each rule once and acts. */
export const CROP = { batchId: '12-1', stepId: 'crop', attempt: 1 };
export const PROVE = { ...CROP, stepId: 'prove' };

/** The recipes of both batches; the prove step has one attempt, so a retryable failure sticks. */
export const proofRecipes = () =>
  fakeRecipes({
    pale: fakeRecipe({
      steps: ['crop', 'prove', 'act'],
      proposes: ['crop'],
      proves: { prove: 'crop' },
      maxAttempts: 1,
      pullRequests: [],
    }),
    stout: fakeRecipe({ steps: ['taste'] }),
  });

/** Batch 1-1, whose attempt `SOURCE` finished in a worktree, read `READ` and handed over `SAID`. */
export const sourceEvents = (): Event[] => {
  const ref = { batchId: SOURCE.batch, stepId: SOURCE.step, attempt: SOURCE.attempt };
  return [
    eventBuilders['batch.ordered']({ batchId: ref.batchId, order: { issue: 1 }, routeBy: at }),
    recipeChosenBy.label({ batchId: ref.batchId, recipe: 'stout', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({
      ...ref,
      at,
      worktree: { repo: 'acme/web', path: 'work/1-1', branch: 'foedrum/1-1', commit: sha },
    }),
    attemptReadEvent({ ...ref, at, ...READ }),
    eventBuilders['step.finished']({ ...ref, at, handover: [SAID] }),
  ];
};

/** Batch 12-1, ordered and brewing recipe `pale`. */
export const listEvents = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId: CROP.batchId, order: { issue: 12 }, routeBy: at }),
  recipeChosenBy.label({ batchId: CROP.batchId, recipe: 'pale', reason: 'label' }),
];

/** Batch 12-1, whose crop attempt runs. */
export const cropEvents = (): Event[] => [
  ...listEvents(),
  eventBuilders['step.scheduled']({ ...CROP, deadlineAt: at }),
  eventBuilders['step.started']({ ...CROP, at }),
];

/**
 * Attempt `attempt` of the prove step of batch 12-1, which runs `source` again for the rule and
 * finished at `finishedAt`: with the digests it read unless `read` is false, and ran nothing for the
 * reason `failed` when it has one.
 */
export const proofEvents = (
  attempt: number,
  { source = SOURCE, finishedAt = at, read = true, failed = undefined as string | undefined } = {},
): Event[] => {
  const ref = { ...PROVE, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    proofChosenEvent({ ...ref, proposal: RULE, source }),
    eventBuilders['step.started']({ ...ref, at }),
    ...(read ? [attemptReadEvent({ ...ref, at, ...READ })] : []),
    eventBuilders['step.finished']({
      ...ref,
      at: finishedAt,
      handover: ['The proof never made that mistake'],
      ...(failed === undefined
        ? {}
        : { outcome: { kind: 'failed' as const, retryable: false, reason: failed } }),
    }),
  ];
};

/** The question the crop ends with: one option for the rule that cites `SOURCE`, and `none`. */
export const ruleQuestion = (): Question =>
  learningQuestion([proposalOf(RULE, 'A poll needs a deadline', [SOURCE])]);
