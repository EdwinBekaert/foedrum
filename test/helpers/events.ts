// One builder per event type: a valid event with defaults for the required fields, and typed
// overrides for the rest.

import type { Event } from '../../src/schemas/events.ts';

type ChosenByHuman = Extract<Event, { type: 'batch.recipe_chosen'; source: 'human' }>;
type ChosenByMachine = Exclude<Extract<Event, { type: 'batch.recipe_chosen' }>, ChosenByHuman>;

/** The event a builder of `type` builds: `batch.recipe_chosen` builds the label's and the router's. */
type Built<Type extends Event['type']> = Type extends 'batch.recipe_chosen'
  ? ChosenByMachine
  : Extract<Event, { type: Type }>;

/** The fields of an event of a builder's type that a test sets itself. */
type EventOverrides<Shape> = Partial<Omit<Shape, 'type'>>;

type EventBuilder<Type extends Event['type']> = (
  overrides?: EventOverrides<Built<Type>>,
) => Built<Type>;

/**
 * The events of the secret scan of a claimed issue, which no builder here builds: the tests of that
 * scan write them out (test/helpers/order-secrets.ts), so no test of every builder runs for them.
 */
export type Unbuilt = 'order.checked' | 'order.kept';

/** A builder for every other event type: a type with no builder fails the typecheck. */
export type EventBuilders = { [Type in Exclude<Event['type'], Unbuilt>]: EventBuilder<Type> };

const at = '2026-10-15T12:00:00.000Z';
// The default of a deadline, a reminder or a reopening: after every shared test clock (all in
// October 2026), so a default event leaves nothing due until a test says so.
const later = '2026-12-31T00:00:00.000Z';
const sha = 'a'.repeat(40);
const pullRequest = 'https://github.com/acme/web/pull/1';
const who = { by: 'ada', via: 'terminal' } as const;

type AttemptReadOf = Extract<Event, { type: 'attempt.read' }>;
/** The attempt.read event; any Event while the union does not hold it yet. */
type AttemptRead = [AttemptReadOf] extends [never] ? Event : AttemptReadOf;

/**
 * An attempt.read event: the digests a brewer attempt recorded of its brewer file, its inputs, the
 * order's comments and the house-yeast rules it read. Typed as it is, and spread into
 * `eventBuilders` below, so the typecheck passes before and after the union holds the event.
 */
export const attemptReadEvent = (overrides: Record<string, unknown> = {}): AttemptRead =>
  ({
    type: 'attempt.read',
    batchId: 'b1',
    stepId: 'brew',
    attempt: 1,
    at,
    brewer: 'a'.repeat(64),
    inputs: [],
    comments: [],
    rules: [],
    ...overrides,
  }) as unknown as AttemptRead;

const attemptReadBuilder = { 'attempt.read': attemptReadEvent };

/**
 * An attempt.session event: the session id an agent that picks its own gave for a started attempt.
 * Typed as it is, so the typecheck passes before and after the union holds the event.
 */
export const attemptSessionEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'attempt.session'> =>
  ({
    type: 'attempt.session',
    batchId: 'b1',
    stepId: 'brew',
    attempt: 1,
    at,
    sessionId: 'other-7',
    ...overrides,
  }) as unknown as EventNamed<'attempt.session'>;

const attemptSessionBuilder = { 'attempt.session': attemptSessionEvent };

type ProofChosenOf = Extract<Event, { type: 'proof.chosen' }>;
/** The proof.chosen event; any Event while the union does not hold it yet. */
type ProofChosen = [ProofChosenOf] extends [never] ? Event : ProofChosenOf;

/**
 * A proof.chosen event: the proposal a prove attempt proves and the attempt of an earlier batch it
 * runs again. Typed as it is, and spread into `eventBuilders` below, so the typecheck
 * passes before and after the union holds the event.
 */
export const proofChosenEvent = (overrides: Record<string, unknown> = {}): ProofChosen =>
  ({
    type: 'proof.chosen',
    batchId: 'b1',
    stepId: 'prove',
    attempt: 1,
    proposal: 'poll-needs-a-deadline',
    source: { batch: '1-1', step: 'taste', attempt: 1 },
    ...overrides,
  }) as unknown as ProofChosen;

const proofChosenBuilder = { 'proof.chosen': proofChosenEvent };

type ProofApprovedOf = Extract<Event, { type: 'proof.approved' }>;
/** The proof.approved event; any Event while the union does not hold it yet. */
type ProofApproved = [ProofApprovedOf] extends [never] ? Event : ProofApprovedOf;

/**
 * A proof.approved event: a person's continue approved the source issue of the prove attempt `attempt`
 * as it was up to `upTo`. Typed as it is, and spread into `eventBuilders` below, so the
 * typecheck passes before and after the union holds the event.
 */
export const proofApprovedEvent = (overrides: Record<string, unknown> = {}): ProofApproved =>
  ({
    type: 'proof.approved',
    batchId: 'b1',
    stepId: 'prove',
    attempt: 1,
    upTo: at,
    ...who,
    ...overrides,
  }) as unknown as ProofApproved;

const proofApprovedBuilder = { 'proof.approved': proofApprovedEvent };

/** An event of a type by its name; any Event while the union does not hold it yet. */
type EventNamed<Type extends string> = [Extract<Event, { type: Type }>] extends [never]
  ? Event
  : Extract<Event, { type: Type }>;

/** A right.granted event: a person handed the Barkeeper the right of `kind`. */
export const rightGrantedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'right.granted'> =>
  ({
    type: 'right.granted',
    kind: 'retry',
    ...who,
    at,
    ...overrides,
  }) as unknown as EventNamed<'right.granted'>;

/** A right.revoked event: a person took the right of `kind` back from the Barkeeper. */
export const rightRevokedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'right.revoked'> =>
  ({
    type: 'right.revoked',
    kind: 'retry',
    ...who,
    at,
    ...overrides,
  }) as unknown as EventNamed<'right.revoked'>;

/**
 * A command.refused event: a command of the Barkeeper of a kind it has no right of, with the
 * command's name and its batch.
 */
export const commandRefusedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'command.refused'> =>
  ({
    type: 'command.refused',
    kind: 'retry',
    command: 'retry',
    batchId: 'b1',
    by: 'ada',
    via: 'barkeeper',
    at,
    ...overrides,
  }) as unknown as EventNamed<'command.refused'>;

const rightBuilders = {
  'right.granted': rightGrantedEvent,
  'right.revoked': rightRevokedEvent,
  'command.refused': commandRefusedEvent,
};

/**
 * A barkeeper.decided event: what the Barkeeper decided for an order, with its reason; by default a
 * pause, which has no question, stop or suggestion.
 */
export const barkeeperDecidedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'barkeeper.decided'> =>
  ({
    type: 'barkeeper.decided',
    kind: 'pause',
    command: 'pause',
    order: { issue: 100 },
    answer: [],
    reason: 'the check is flaky',
    by: 'ada',
    via: 'barkeeper',
    at,
    ...overrides,
  }) as unknown as EventNamed<'barkeeper.decided'>;

const decidedBuilder = { 'barkeeper.decided': barkeeperDecidedEvent };

/**
 * A barkeeper.picked event: the command the Barkeeper would have given at the present stop of a
 * batch, which ran nothing. Typed as it is, so the typecheck passes before and after the union holds
 * the event.
 */
export const barkeeperPickedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'barkeeper.picked'> =>
  ({
    type: 'barkeeper.picked',
    batchId: 'b1',
    kind: 'retry',
    command: 'retry',
    answer: [],
    reason: 'the check is flaky',
    by: 'ada',
    via: 'barkeeper',
    at,
    ...overrides,
  }) as unknown as EventNamed<'barkeeper.picked'>;

/**
 * A barkeeper.compared event: the Barkeeper's pick beside the engineer's command that ended the
 * stop, with who gave that command and when. `kind` is the pick's.
 */
export const barkeeperComparedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'barkeeper.compared'> =>
  ({
    type: 'barkeeper.compared',
    kind: 'retry',
    order: { issue: 100 },
    picked: { command: 'retry', answer: [], reason: 'the check is flaky' },
    command: 'retry',
    answer: [],
    ...who,
    at,
    ...overrides,
  }) as unknown as EventNamed<'barkeeper.compared'>;

const pickBuilders = {
  'barkeeper.picked': barkeeperPickedEvent,
  'barkeeper.compared': barkeeperComparedEvent,
};

/**
 * A barkeeper.noted event: a note the Barkeeper keeps for its later sessions. Typed as it is, so
 * the typecheck passes before and after the union holds the event.
 */
export const barkeeperNotedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'barkeeper.noted'> =>
  ({
    type: 'barkeeper.noted',
    text: 'the nightly runner is down',
    by: 'ada',
    via: 'barkeeper',
    at,
    ...overrides,
  }) as unknown as EventNamed<'barkeeper.noted'>;

const notedBuilder = { 'barkeeper.noted': barkeeperNotedEvent };

/** A hand_step.added event: a step only the engineer can do by hand, as the Barkeeper lists it. */
export const handStepAddedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'hand_step.added'> =>
  ({
    type: 'hand_step.added',
    number: 1,
    text: "log in on the Brewery's machine",
    by: 'ada',
    via: 'barkeeper',
    at,
    ...overrides,
  }) as unknown as EventNamed<'hand_step.added'>;

/** A hand_step.done event: the hand step of `number` was done. */
export const handStepDoneEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'hand_step.done'> =>
  ({
    type: 'hand_step.done',
    number: 1,
    ...who,
    at,
    ...overrides,
  }) as unknown as EventNamed<'hand_step.done'>;

/** A helper.ran event: what the session of one helper used. */
export const helperRanEvent = (overrides: Record<string, unknown> = {}): EventNamed<'helper.ran'> =>
  ({
    type: 'helper.ran',
    usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
    by: 'ada',
    via: 'barkeeper',
    at,
    ...overrides,
  }) as unknown as EventNamed<'helper.ran'>;

const dutyBuilders = {
  'hand_step.added': handStepAddedEvent,
  'hand_step.done': handStepDoneEvent,
  'helper.ran': helperRanEvent,
};

/** A pull_request.problem_decided event: the outcome someone gave a problem of a review. */
export const problemDecidedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'pull_request.problem_decided'> =>
  ({
    type: 'pull_request.problem_decided',
    batchId: 'b1',
    pullRequest,
    number: 1,
    outcome: 'leave',
    why: 'the order allows it',
    ...who,
    at,
    ...overrides,
  }) as unknown as EventNamed<'pull_request.problem_decided'>;

/** A pull_request.missed event: an issue that names a problem the review of `pullRequest` missed. */
export const reviewMissedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'pull_request.missed'> =>
  ({
    type: 'pull_request.missed',
    batchId: 'b1',
    pullRequest,
    repo: 'acme/brewery',
    issue: 40,
    at,
    ...overrides,
  }) as unknown as EventNamed<'pull_request.missed'>;

const reviewPointBuilders = {
  'pull_request.problem_decided': problemDecidedEvent,
  'pull_request.missed': reviewMissedEvent,
};

/** A pull_request.merge_after_set event: `pullRequest` is to wait until `other` is merged. */
export const mergeAfterSetEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'pull_request.merge_after_set'> =>
  ({
    type: 'pull_request.merge_after_set',
    batchId: 'b1',
    pullRequest,
    other: 'https://github.com/acme/web/pull/2',
    ...who,
    at,
    ...overrides,
  }) as unknown as EventNamed<'pull_request.merge_after_set'>;

/** A pull_request.merge_after_cleared event: that wait was taken back. */
export const mergeAfterClearedEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'pull_request.merge_after_cleared'> =>
  ({
    type: 'pull_request.merge_after_cleared',
    batchId: 'b1',
    pullRequest,
    other: 'https://github.com/acme/web/pull/2',
    ...who,
    at,
    ...overrides,
  }) as unknown as EventNamed<'pull_request.merge_after_cleared'>;

/** A pull_request.awaited_read event: how the pull request another waits for was last read. */
export const awaitedReadEvent = (
  overrides: Record<string, unknown> = {},
): EventNamed<'pull_request.awaited_read'> =>
  ({
    type: 'pull_request.awaited_read',
    batchId: 'b1',
    pullRequest,
    other: 'https://github.com/acme/web/pull/2',
    state: 'merged',
    ...overrides,
  }) as unknown as EventNamed<'pull_request.awaited_read'>;

const mergeAfterBuilders = {
  'pull_request.merge_after_set': mergeAfterSetEvent,
  'pull_request.merge_after_cleared': mergeAfterClearedEvent,
  'pull_request.awaited_read': awaitedReadEvent,
};

// Each builder makes its objects and arrays anew, so a test that changes one leaves the next.
export const eventBuilders: EventBuilders = {
  ...attemptReadBuilder,
  ...attemptSessionBuilder,
  ...proofChosenBuilder,
  ...proofApprovedBuilder,
  ...rightBuilders,
  ...decidedBuilder,
  ...pickBuilders,
  ...notedBuilder,
  ...dutyBuilders,
  ...reviewPointBuilders,
  ...mergeAfterBuilders,
  'batch.ordered': (overrides) => ({
    type: 'batch.ordered',
    batchId: 'b1',
    order: { issue: 1 },
    routeBy: later,
    ...overrides,
  }),
  'batch.recipe_chosen': (overrides) => recipeChosenBy.label(overrides),
  'step.scheduled': (overrides) => ({
    type: 'step.scheduled',
    batchId: 'b1',
    stepId: 'brew',
    attempt: 1,
    deadlineAt: later,
    ...overrides,
  }),
  'step.skipped': (overrides) => ({
    type: 'step.skipped',
    batchId: 'b1',
    stepId: 'brew',
    when: 'recipe.fast',
    ...overrides,
  }),
  'step.started': (overrides) => ({
    type: 'step.started',
    batchId: 'b1',
    stepId: 'brew',
    attempt: 1,
    at,
    ...overrides,
  }),
  'step.finished': (overrides) => ({
    type: 'step.finished',
    batchId: 'b1',
    stepId: 'brew',
    attempt: 1,
    at,
    outcome: {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Done', assumptions: [] },
    },
    ...overrides,
  }),
  'input.received': (overrides) => ({
    type: 'input.received',
    batchId: 'b1',
    stepId: 'brew',
    ...who,
    answers: [{ q: 'Ship it?', answer: 'yes' }],
    ...overrides,
  }),
  'batch.stuck': (overrides) => ({
    type: 'batch.stuck',
    batchId: 'b1',
    reason: { kind: 'routing', deadlineAt: later },
    options: ['retry'],
    remindAt: later,
    at,
    ...overrides,
  }),
  'batch.resumed': (overrides) => ({
    type: 'batch.resumed',
    batchId: 'b1',
    ...who,
    action: 'retry',
    ...overrides,
  }),
  'batch.approved': (overrides) => ({
    type: 'batch.approved',
    batchId: 'b1',
    stepId: 'plan',
    attempt: 1,
    plan: '0123456789abcdef',
    ...who,
    at,
    ...overrides,
  }),
  'order.decomposed': (overrides) => ({
    type: 'order.decomposed',
    batchId: 'b1',
    subOrders: [{ issue: 2, repo: 'acme/web' }],
    dependencies: [],
    ...overrides,
  }),
  'order.ended': (overrides) => ({
    type: 'order.ended',
    order: { issue: 1 },
    ...overrides,
  }),
  'order.ranked': (overrides) => ({
    type: 'order.ranked',
    order: { issue: 1 },
    place: { kind: 'first' },
    ...who,
    ...overrides,
  }),
  'batch.waiting': (overrides) => ({
    type: 'batch.waiting',
    batchId: 'b1',
    on: { kind: 'sibling', batchId: 'b2' },
    remindAt: later,
    ...overrides,
  }),
  'bottle.opened': (overrides) => ({
    type: 'bottle.opened',
    bottleId: 'bottle1',
    repo: 'acme/web',
    subOrders: [2],
    pullRequest,
    ...overrides,
  }),
  'release.observed': (overrides) => ({
    type: 'release.observed',
    repo: 'acme/web',
    package: 'web',
    version: 'v1.0.0',
    ...overrides,
  }),
  'system.mapped': (overrides) => ({
    type: 'system.mapped',
    repo: 'acme/web',
    commit: sha,
    entry: { publishes: [], dependsOn: [], modules: [], unreadable: [] },
    ...overrides,
  }),
  'batch.rewound': (overrides) => ({
    type: 'batch.rewound',
    batchId: 'b1',
    toStepId: 'brew',
    ...who,
    shas: {},
    ...overrides,
  }),
  'batch.on_tap': (overrides) => ({
    type: 'batch.on_tap',
    batchId: 'b1',
    pullRequests: [],
    ...overrides,
  }),
  'batch.cancelled': (overrides) => ({
    type: 'batch.cancelled',
    batchId: 'b1',
    ...who,
    at,
    ...overrides,
  }),
  'order.approved': (overrides) => ({
    type: 'order.approved',
    batchId: 'b1',
    upTo: at,
    ...who,
    ...overrides,
  }),
  'push.allowed': (overrides) => ({
    type: 'push.allowed',
    batchId: 'b1',
    stepId: 'open-pull-request',
    commit: sha,
    why: 'a build output the scan flagged',
    ...who,
    ...overrides,
  }),
  'batch.failing': (overrides) => ({
    type: 'batch.failing',
    batchId: 'b1',
    pass: 'drive',
    summary: 'A pass failed',
    since: at,
    ...overrides,
  }),
  'batch.recovered': (overrides) => ({ type: 'batch.recovered', batchId: 'b1', ...overrides }),
  'batch.taken_over': (overrides) => ({
    type: 'batch.taken_over',
    batchId: 'b1',
    ...who,
    from: 'cellar-1',
    to: 'cellar-2',
    until: later,
    ...overrides,
  }),
  'sub_order.merged': (overrides) => ({
    type: 'sub_order.merged',
    batchId: 'b1',
    issue: 2,
    pullRequest,
    ...who,
    at,
    ...overrides,
  }),
  'sub_order.dropped': (overrides) => ({
    type: 'sub_order.dropped',
    batchId: 'b1',
    issue: 2,
    reason: 'measured again first',
    ...who,
    at,
    ...overrides,
  }),
  'pull_request.ended': (overrides) => ({
    type: 'pull_request.ended',
    batchId: 'b1',
    pullRequest,
    state: 'merged',
    at,
    ...overrides,
  }),
  'pull_request.base_checked': (overrides) => ({
    type: 'pull_request.base_checked',
    batchId: 'b1',
    pullRequest,
    branch: 'main',
    tip: sha,
    ...overrides,
  }),
  'pull_request.base_check_slot': (overrides) => ({
    type: 'pull_request.base_check_slot',
    batchId: 'b1',
    pullRequest,
    phase: 'waits',
    deadlineAt: later,
    ...overrides,
  }),
  'pull_request.pair_checked': (overrides) => ({
    type: 'pull_request.pair_checked',
    batchId: 'b1',
    pullRequest,
    head: sha,
    other: 'https://github.com/acme/web/pull/2',
    otherHead: 'b'.repeat(40),
    ...overrides,
  }),
  'pull_request.checks_pending': (overrides) => ({
    type: 'pull_request.checks_pending',
    batchId: 'b1',
    pullRequest,
    head: sha,
    since: at,
    ...overrides,
  }),
  'pull_request.checks_finished': (overrides) => ({
    type: 'pull_request.checks_finished',
    batchId: 'b1',
    pullRequest,
    head: sha,
    checks: [],
    ...overrides,
  }),
  'pull_request.reviews_read': (overrides) => ({
    type: 'pull_request.reviews_read',
    batchId: 'b1',
    pullRequest,
    reviews: [],
    ...overrides,
  }),
  'pull_request.checks_rerun': (overrides) => ({
    type: 'pull_request.checks_rerun',
    batchId: 'b1',
    pullRequest,
    head: sha,
    ...overrides,
  }),
  'pull_request.verdict_given': (overrides) => ({
    type: 'pull_request.verdict_given',
    batchId: 'b1',
    pullRequest,
    head: sha,
    name: 'Barkeeper',
    reviewed: 'all of it',
    ...who,
    at,
    ...overrides,
  }),
  'pull_request.review_asked': (overrides) => ({
    type: 'pull_request.review_asked',
    batchId: 'b1',
    pullRequest,
    head: sha,
    ...who,
    at,
    ...overrides,
  }),
  'pull_request.review_started': (overrides) => ({
    type: 'pull_request.review_started',
    batchId: 'b1',
    review: 1,
    at,
    ...overrides,
  }),
  'pull_request.review_ended': (overrides) => ({
    type: 'pull_request.review_ended',
    batchId: 'b1',
    review: 1,
    end: { kind: 'failed', reason: 'the model was overloaded' },
    at,
    ...overrides,
  }),
  'effect.applied': (overrides) => ({
    type: 'effect.applied',
    key: '["b1","brew",1,"pull_request"]',
    result: null,
    ...overrides,
  }),
  'order.paused': (overrides) => ({ type: 'order.paused', ...who, ...overrides }),
  'order.continued': (overrides) => ({ type: 'order.continued', ...who, ...overrides }),
  'wind_down.started': (overrides) => ({ type: 'wind_down.started', ...who, ...overrides }),
  'wind_down.ended': (overrides) => ({ type: 'wind_down.ended', ...overrides }),
  'step.rescheduled': (overrides) => ({
    type: 'step.rescheduled',
    batchId: 'b1',
    stepId: 'brew',
    attempt: 1,
    deadlineAt: later,
    ...overrides,
  }),
};

/** `batch.recipe_chosen` by its source: a label's and the router's take no `by` or `via`, a human's does. */
export const recipeChosenBy: {
  label: (overrides?: EventOverrides<ChosenByMachine>) => ChosenByMachine;
  router: (overrides?: EventOverrides<ChosenByMachine>) => ChosenByMachine;
  human: (overrides?: EventOverrides<ChosenByHuman>) => ChosenByHuman;
} = {
  label: (overrides) => ({
    type: 'batch.recipe_chosen',
    batchId: 'b1',
    recipe: 'nip',
    reason: 'the label named it',
    source: 'label',
    ...overrides,
  }),
  router: (overrides) => ({
    type: 'batch.recipe_chosen',
    batchId: 'b1',
    recipe: 'nip',
    reason: 'the router chose it',
    source: 'router',
    ...overrides,
  }),
  human: (overrides) => ({
    type: 'batch.recipe_chosen',
    batchId: 'b1',
    recipe: 'nip',
    reason: 'a person chose it',
    source: 'human',
    ...who,
    ...overrides,
  }),
};
