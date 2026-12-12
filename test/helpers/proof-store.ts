// What the tests of a learning list's proofs share (ADR 1192h): the finished attempt a prove attempt
// runs again, the Brewery batch whose crop proposes the one rule that attempt is the source of, and
// the recipes of both.

import type { Attempt, State } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { AttemptReads, Event, Receipt } from '../../src/schemas/events.ts';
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

/** The prove attempts of batch 12-1 in `state`: the round of its list a mark is read from. */
export const roundProofs = (state: State): Attempt[] => [
  ...(state.batches.get(PROVE.batchId)?.steps.get(PROVE.stepId)?.attempts.values() ?? []),
];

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

/** The line a proof hands over unless a test says otherwise: not the one its source handed over. */
export const PROOF_SAID = 'The proof never made that mistake';

/** What one attempt left, as its events record it. */
export interface Ran {
  handover?: string[] | undefined;
  receipt?: Receipt | undefined;
  /** What it read: the digests of `READ` by default, none when false. */
  read?: AttemptReads | boolean;
  /** It ended without a result, for this reason. */
  failed?: string | undefined;
  /** A stop ended it, with no result and no reason. */
  cancelled?: boolean;
  finishedAt?: string;
}

interface Ref {
  batchId: string;
  stepId: string;
  attempt: number;
}

/** One attempt's events: scheduled, chosen when a proof, started, what it read, and its end unless `unfinished`. */
const attemptEvents = (
  ref: Ref,
  { handover, receipt, read = true, failed, cancelled = false, finishedAt = at }: Ran,
  more: {
    worktree?: boolean;
    chosen?: { proposal: string; source: typeof SOURCE };
    unfinished?: boolean;
  } = {},
): Event[] => {
  const model = receipt?.models?.[0]?.model;
  const digests = read === true ? READ : read;
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    ...(more.chosen === undefined ? [] : [proofChosenEvent({ ...ref, ...more.chosen })]),
    eventBuilders['step.started']({
      ...ref,
      at,
      ...(more.worktree === true
        ? {
            worktree: {
              repo: 'acme/web',
              path: `work/${ref.batchId}`,
              branch: `foedrum/${ref.batchId}`,
              commit: sha,
            },
          }
        : {}),
    }),
    ...(digests === false ? [] : [attemptReadEvent({ ...ref, at, ...digests })]),
    ...(more.unfinished === true
      ? []
      : [
          eventBuilders['step.finished']({
            ...ref,
            at: finishedAt,
            ...(handover === undefined ? {} : { handover }),
            ...(receipt === undefined ? {} : { receipt }),
            ...(model === undefined ? {} : { claude: { version: '2.1.0', model } }),
            ...(failed === undefined
              ? {}
              : { outcome: { kind: 'failed' as const, retryable: false, reason: failed } }),
            ...(cancelled ? { outcome: { kind: 'cancelled' as const } } : {}),
          }),
        ]),
  ];
};

/**
 * A source batch (1-1 of recipe `stout` by default), whose attempt 1 of `step` ended as `ran` says
 * (handing over `SAID` by default), run in a worktree unless `worktree` is false.
 */
export const sourceEvents = (
  ran: Ran = {},
  {
    batch = SOURCE.batch,
    issue = 1,
    recipe = 'stout',
    step = SOURCE.step,
    worktree = true,
    unfinished = false,
  } = {},
): Event[] => [
  eventBuilders['batch.ordered']({ batchId: batch, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId: batch, recipe, reason: 'label' }),
  ...attemptEvents(
    { batchId: batch, stepId: step, attempt: 1 },
    { handover: [SAID], ...ran },
    { worktree, unfinished },
  ),
];

/** Batch 12-1 (or `batch` of issue `issue`), ordered and brewing recipe `pale`. */
export const listEvents = (batch = CROP.batchId, issue = 12): Event[] => [
  eventBuilders['batch.ordered']({ batchId: batch, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId: batch, recipe: 'pale', reason: 'label' }),
];

/** Batch 12-1, whose crop attempt runs. */
export const cropEvents = (): Event[] => [
  ...listEvents(),
  eventBuilders['step.scheduled']({ ...CROP, deadlineAt: at }),
  eventBuilders['step.started']({ ...CROP, at }),
];

/**
 * Attempt `attempt` of the prove step of batch 12-1 (or `batch`), which runs `source` again for the
 * rule and ended as `ran` says: with the digests it read unless `read` is false, and ran nothing for
 * the reason `failed` when it has one.
 */
export const proofEvents = (
  attempt: number,
  {
    source = SOURCE,
    proposal = RULE,
    batch = PROVE.batchId,
    ...ran
  }: Ran & { source?: typeof SOURCE; proposal?: string; batch?: string } = {},
): Event[] =>
  attemptEvents(
    { ...PROVE, batchId: batch, attempt },
    { handover: [PROOF_SAID], ...ran },
    { chosen: { proposal, source } },
  );

/** The question the crop ends with: one option for the rule that cites `SOURCE`, and `none`. */
export const ruleQuestion = (): Question =>
  learningQuestion([proposalOf(RULE, 'A poll needs a deadline', [SOURCE])]);
