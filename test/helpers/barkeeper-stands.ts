// A batch `b1` of issue 100 that has read every step of one recipe, the decisions a person or the
// Barkeeper takes on it, each through the command log, the stops it waits at afterwards, and the
// Barkeeper's commands there through runCli. An in-memory event store and a fake git: no process.

import assert from 'node:assert/strict';
import { firstParentLine } from '../../src/cli/rewind-commits.ts';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type Command, stuckOptions } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { ORDER_CHANGED_QUESTION, PROOF_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import { ORDER_SECRET_QUESTION } from '../../src/engine/order-secrets.ts';
import { PUSH_REFUSED_QUESTION } from '../../src/engine/push-refused.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { graphGit } from './attempt-graph-git.ts';
import { append, BARKEEPER, because, eventsOf, grantsOf, KINDS, REASON } from './barkeeper.ts';
import { changedStop, heldProofStop, pushStop, sanitizeStop } from './barkeeper-stops.ts';
import { storeCliContext } from './cli-context.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from './events.ts';
import { fakeRecipe, fakeRecipes } from './fake-recipes.ts';
import { findingsStopReason, openFindings } from './findings-stop.ts';
import { firstHead, fixPullRequest } from './open-pull-request.ts';
import { stored } from './stored-finding.ts';
import { planTouching } from './sub-order-plan.ts';

export const at = '2026-10-15T12:00:00.000Z';
const remindAt = '2026-10-17T12:00:00.000Z';
const NOW = new Date(at);

// Built at run time: a full sha written out would look like a key to the commit secret scan.
const sha = (digit: string): string => digit.repeat(40);
/** The line of acme/api the batch worked along, oldest first. */
export const START = sha('1');
export const PLAN_TIP = sha('2');
export const BREW_TIP = sha('3');
export const TIP = sha('4');

export const recipes = fakeRecipes({
  all: fakeRecipe({
    steps: ['plan', 'gate', 'lauter', 'brew', 'taste', 'crop', 'prove', 'tidy', 'open'],
    actions: { gate: 'gate', open: 'openPullRequest' },
    routes: {
      brew: { findings: 'plan' },
      taste: { findings: 'plan' },
      open: { pull_request: 'brew' },
    },
    proposes: ['crop'],
    proves: { prove: 'crop' },
    verdicts: ['tidy'],
    chosen: { lauter: 'lauter' },
    maxAttempts: 9,
    pullRequests: [],
  }),
  grouped: fakeRecipe({
    steps: ['plan', 'review', 'tidy'],
    groups: { review: ['taste', 'smell'] },
    routes: { taste: { findings: 'plan' } },
    maxAttempts: 9,
    pullRequests: [],
  }),
  'mash-in': fakeRecipe({ steps: ['innkeep'], chooses: ['innkeep'] }),
  nip: fakeRecipe({ steps: ['taste'] }),
  repitch: fakeRecipe({
    steps: ['crop', 'prove', 'act'],
    proposes: ['crop'],
    proves: { prove: 'crop' },
    maxAttempts: 5,
    pullRequests: [],
  }),
});

/** Who takes a decision or types a command: the person `bea`, or the Barkeeper `ada` runs. */
export const PERSON = { by: 'bea', via: 'terminal' } as const;
export const ASSISTANT = { by: 'ada', via: BARKEEPER, ...because } as const;
export type Who = typeof PERSON | typeof ASSISTANT;

/** The git that tells the line of commits of acme/api. */
export const lineInClone: NonNullable<CliContext['firstParentLine']> = (repo, from, to) => {
  const { git } = graphGit(
    {
      [START]: { parents: [] },
      [PLAN_TIP]: { parents: [START] },
      [BREW_TIP]: { parents: [PLAN_TIP] },
      [TIP]: { parents: [BREW_TIP] },
    },
    { 'refs/remotes/origin/main': START },
  );
  return firstParentLine(repo, from, to, {
    git,
    cloneOf: (named) => `/clones/${named}`,
    exists: () => true,
    baseOf: () => 'refs/remotes/origin/main',
  });
};

type Outcome = Extract<Event, { type: 'step.finished' }>['outcome'];

const succeeded = (output: unknown = null): Outcome => ({
  kind: 'succeeded',
  output: output as null,
});

const tree = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: `/w/${stepId}`,
  branch: 'foedrum/b1',
  commit,
});

/** The events of one attempt, started at `from` in acme/api when it is given, ending at `tip`. */
export const attemptEvents = (
  stepId: string,
  attempt: number,
  outcome: Outcome = succeeded(),
  { from, tip }: { from?: string; tip?: string } = {},
  batchId = 'b1',
): Event[] => {
  const ref = { batchId, stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({
      ...ref,
      at,
      ...(from === undefined ? {} : { worktree: tree(stepId, from) }),
    }),
    eventBuilders['step.finished']({ ...ref, at, outcome, ...(tip === undefined ? {} : { tip }) }),
  ];
};

type BatchOrder = { issue: number; repo?: string };

/** A batch of `order` that was cancelled, with its claim released when it is a target issue's. */
export const cancelledBatch = (batchId: string, order: BatchOrder, recipe = 'nip'): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
  eventBuilders['batch.cancelled']({ batchId, at }),
  ...(order.repo === undefined
    ? []
    : ['release.label', 'release.comment', 'release.intake', 'release.ref'].map((effect) =>
        eventBuilders['effect.applied']({ key: effectKey.encode({ batchId, effect }) }),
      )),
];

/** A batch of `order` that ran its taste step and ended on tap. */
export const onTapBatch = (batchId: string, order: BatchOrder): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'label' }),
  ...attemptEvents('taste', 1, undefined, {}, batchId),
  eventBuilders['batch.on_tap']({ batchId }),
];

/** The number the next attempt of `stepId` of `b1` takes. */
export const nextAttempt = (store: EventStore, stepId: string): number =>
  1 +
  eventsOf(store).filter(
    (event) => event.type === 'step.scheduled' && event.batchId === 'b1' && event.stepId === stepId,
  ).length;

/** Appends one more attempt of `stepId` and returns its number. */
export const ran = (
  store: EventStore,
  stepId: string,
  outcome?: Outcome,
  trees?: { from?: string; tip?: string },
): number => {
  const attempt = nextAttempt(store, stepId);
  append(store, attemptEvents(stepId, attempt, outcome, trees));
  return attempt;
};

export const stick = (store: EventStore, reason: StuckReason, batchId = 'b1'): void => {
  append(store, [
    eventBuilders['batch.stuck']({
      batchId,
      reason,
      options: stuckOptions(reason),
      remindAt,
      at,
    }),
  ]);
};

/** A stop of `stepId` once its attempts are used up. */
export const fail = (store: EventStore, stepId: string): void => {
  ran(store, stepId, { kind: 'failed', retryable: true, reason: 'the check failed' });
  stick(store, { kind: 'attempts_exhausted', stepId, attempts: 2, lastReason: 'the check failed' });
};

export const QUESTION = 'Which store should the cache use?';
/** A stop where `stepId` asks `q`. */
export const asks = (
  store: EventStore,
  stepId: string,
  q = QUESTION,
  options: [string, string] = ['sqlite', 'redis'],
  /** What else the question holds, such as the verdict of a check of a bug report. */
  more: Record<string, unknown> = {},
): void => {
  const questions = [
    {
      q,
      options,
      recommended: options[0],
      whyBlocking: 'the step cannot go on without it',
      ...more,
    },
  ];
  ran(store, stepId, { kind: 'needs_input', questions });
  stick(store, { kind: 'needs_input', stepId, questions });
};

/** A stop of `stepId` with both findings open; `why` rewords the first. */
export const findings = (store: EventStore, stepId = 'taste', why?: string): void => {
  const open = openFindings.map((finding, at) =>
    stored(at === 0 && why !== undefined ? { ...finding, why } : finding),
  );
  const attempt = nextAttempt(store, stepId);
  const [scheduled, started, finished] = attemptEvents(stepId, attempt, {
    kind: 'failed',
    retryable: false,
    reason: 'blocked (findings): the Taster asks for changes',
  }) as [Event, Event, Event];
  append(store, [scheduled, started, { ...finished, findings: { kept: open, more: 0 } } as Event]);
  stick(store, { ...findingsStopReason(), stepId, roundsOut: { rounds: 1, open, more: 0 } });
};

/** A stop for a review of the attempt `attempt` of `stepId`, one that succeeded. */
export const review = (store: EventStore, stepId: string, attempt = 1): void =>
  stick(store, { kind: 'plan_review', stepId, attempt });

/** The reason of the stop of `events`, at `stepId`. */
const reasonAt = <Kind extends StuckReason['kind']>(
  events: readonly Event[],
  stepId: string,
): Extract<StuckReason, { kind: Kind }> => {
  const stuck = events.find((event) => event.type === 'batch.stuck');
  assert.ok(stuck?.type === 'batch.stuck');
  return { ...stuck.reason, stepId } as Extract<StuckReason, { kind: Kind }>;
};

export const changed = (store: EventStore, stepId = 'brew'): void =>
  stick(store, reasonAt<'order_changed'>(changedStop(), stepId));
export const sanitize = (store: EventStore, stepId = 'brew'): void =>
  stick(store, reasonAt<'sanitize'>(sanitizeStop(), stepId));
export const refusedPush = (store: EventStore, stepId = 'brew'): void =>
  stick(store, reasonAt<'push_refused'>(pushStop(), stepId));

/** A review of a person of the Brewery that asks for changes. */
export const personReview = { id: 1, by: 'bea', body: 'Please rename it.', comments: [] };

/** Records what was read of the reviews of the batch's open pull request. */
export const reviewsRead = (
  store: EventStore,
  reviews: readonly (typeof personReview)[] = [personReview],
): void => {
  append(store, [
    eventBuilders['pull_request.reviews_read']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      reviews: [...reviews],
    }),
  ]);
};

/** The stop of the review itself, at the step that opened the pull request. */
export const reviewStop = (store: EventStore): void => {
  append(store, [
    eventBuilders['batch.stuck']({
      batchId: 'b1',
      reason: {
        kind: 'pull_request_failed',
        stepId: 'open',
        pullRequest: fixPullRequest,
        head: firstHead,
        rounds: 1,
        failed: [],
        more: 0,
        cause: { kind: 'review', reviews: [{ id: 1, by: 'bea' }], more: 0 },
      },
      options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
      at,
    }),
  ]);
};

/** A stop that holds the proof of `proposal`, since its source issue 908 changed. */
export const heldProof = (store: EventStore, proposal = 'rule-a'): void => {
  const attempt = nextAttempt(store, 'prove');
  const ref = { batchId: 'b1', stepId: 'prove', attempt };
  append(store, [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    proofChosenEvent({ ...ref, proposal, source: { batch: '908-1', step: 'taste', attempt: 1 } }),
  ]);
  stick(store, { ...reasonAt<'proof_changed'>(heldProofStop(), 'prove'), attempt });
};

/** The source batch of a held proof, and the outcome of the step that listed the proposals. */
const proofSource = (): Event[] =>
  heldProofStop().filter((event) => 'batchId' in event && event.batchId === '908-1');
const listed = (): Outcome => {
  const event = heldProofStop().find(
    (each) => each.type === 'step.finished' && each.batchId === 'b1',
  );
  assert.ok(event?.type === 'step.finished');
  return event.outcome;
};

/** What `b1` starts from: its order, its recipe's choice, and each step read once. */
export const history = ({
  ordered = {},
  chosen = recipeChosenBy.router({ batchId: 'b1', recipe: 'all' }),
  end = TIP,
}: {
  ordered?: Record<string, unknown>;
  chosen?: Event;
  /** The commit the last step leaves the branch at. */
  end?: string;
} = {}): Event[] => [
  ...proofSource(),
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: at, ...ordered }),
  chosen,
  ...attemptEvents('plan', 1, succeeded(planTouching(['src/a.ts'])), {
    from: START,
    tip: PLAN_TIP,
  }),
  ...attemptEvents('gate', 1),
  ...attemptEvents('brew', 1, succeeded(), { from: PLAN_TIP, tip: BREW_TIP }),
  ...attemptEvents('taste', 1, succeeded(), { from: BREW_TIP, tip: BREW_TIP }),
  ...attemptEvents('crop', 1, listed(), { from: BREW_TIP, tip: BREW_TIP }),
  ...attemptEvents('tidy', 1, succeeded(), { from: BREW_TIP, tip: end }),
];

/** A store that holds `events` once every right is handed over. */
export const storeOf = (events: readonly Event[] = history()): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, [...grantsOf(KINDS), ...events]);
  return store;
};

/** Takes `command` through the command log, which must accept it. */
export const issue = (store: EventStore, command: Record<string, unknown>): void => {
  const decision = createCommandLog({ store, recipes }).issue(command as unknown as Command, NOW);
  assert.equal(decision.kind, 'accepted', decision.kind === 'refused' ? decision.reason : '');
};

const onBatch = (store: EventStore, who: Who, command: Record<string, unknown>): void =>
  issue(store, { batchId: 'b1', ...command, ...who });

const answered = (store: EventStore, who: Who, q: string, answer: string, more = {}): void =>
  onBatch(store, who, { kind: 'answer', answers: [{ q, answer }], ...more });

const findingsAnswered = (store: EventStore, who: Who, lists: Record<string, unknown>): void =>
  onBatch(store, who, { kind: 'answer', answers: [], findings: lists });

const ORDER = { order: { issue: 100 } } as const;

/** Each decision, taken at its stop by `who`. */
export const decisions = {
  recipeChosen: (store: EventStore, who: Who = PERSON) => {
    fail(store, 'brew');
    onBatch(store, who, { kind: 'recipe', recipe: 'all', reason: 'the order wants it' });
  },
  questionAnswered: (store: EventStore, who: Who = PERSON) => {
    asks(store, 'brew');
    answered(store, who, QUESTION, 'sqlite');
  },
  markedFix: (store: EventStore, who: Who = PERSON) => {
    findings(store);
    findingsAnswered(store, who, { fix: 'all', ignore: [] });
  },
  ignored: (store: EventStore, who: Who = PERSON) => {
    findings(store);
    findingsAnswered(store, who, { fix: [], ignore: 'all' });
  },
  approved: (store: EventStore, who: Who = PERSON) => {
    review(store, 'gate');
    onBatch(store, who, { kind: 'approve' });
  },
  retried: (store: EventStore, who: Who = PERSON) => {
    fail(store, 'brew');
    onBatch(store, who, { kind: 'retry' });
  },
  skipped: (store: EventStore, who: Who = PERSON) => {
    fail(store, 'brew');
    onBatch(store, who, { kind: 'skip' });
  },
  rewound: (store: EventStore, who: Who = PERSON) => {
    fail(store, 'brew');
    onBatch(store, who, { kind: 'rewind', toStepId: 'brew', shas: { 'acme/api': TIP } });
  },
  lautered: (store: EventStore) => {
    review(store, 'plan');
    onBatch(store, PERSON, { kind: 'lauter' });
  },
  continuedChanged: (store: EventStore) => {
    changed(store);
    answered(store, PERSON, ORDER_CHANGED_QUESTION, 'continue');
  },
  continuedSanitize: (store: EventStore) => {
    sanitize(store);
    answered(store, PERSON, ORDER_SECRET_QUESTION, 'continue');
  },
  keptSanitize: (store: EventStore) => {
    sanitize(store);
    answered(store, PERSON, ORDER_SECRET_QUESTION, 'keep');
  },
  allowedPush: (store: EventStore) => {
    refusedPush(store);
    answered(store, PERSON, PUSH_REFUSED_QUESTION, 'allow', { why: 'a build output' });
  },
  continuedProof: (store: EventStore) => {
    heldProof(store);
    answered(store, PERSON, PROOF_CHANGED_QUESTION, 'continue');
  },
  stopped: (store: EventStore) => {
    const attempt = nextAttempt(store, 'brew');
    const [scheduled, started] = attemptEvents('brew', attempt) as [Event, Event];
    append(store, [scheduled, started]);
    issue(store, { kind: 'stop', ...ORDER, ...PERSON });
  },
  paused: (store: EventStore, who: Who = PERSON) => {
    issue(store, { kind: 'pause', ...ORDER, ...who });
  },
  pausedAll: (store: EventStore, who: Who = PERSON) => {
    issue(store, { kind: 'pause', ...who });
  },
  continued: (store: EventStore, who: Who = PERSON) => {
    issue(store, { kind: 'pause', ...ORDER, ...who });
    issue(store, { kind: 'continue', ...ORDER, ...who });
  },
  continuedAll: (store: EventStore, who: Who = PERSON) => {
    issue(store, { kind: 'pause', ...who });
    issue(store, { kind: 'continue', ...who });
  },
  ranked: (store: EventStore) => {
    append(store, [eventBuilders['order.ranked']({ ...ORDER, ...PERSON })]);
  },
  takenOver: (store: EventStore) => {
    append(store, [eventBuilders['batch.taken_over']({ batchId: 'b1', ...PERSON })]);
  },
  dropped: (store: EventStore) => {
    append(store, [
      eventBuilders['order.decomposed']({ subOrders: [{ issue: 101, repo: 'acme/api' }] }),
      eventBuilders['sub_order.dropped']({ issue: 101, ...PERSON }),
    ]);
  },
  merged: (store: EventStore) => {
    append(store, [
      eventBuilders['order.decomposed']({ subOrders: [{ issue: 101, repo: 'acme/api' }] }),
      eventBuilders['sub_order.merged']({
        issue: 101,
        pullRequest: 'https://github.com/acme/api/pull/9',
        ...PERSON,
      }),
    ]);
  },
  windDown: (store: EventStore) => {
    append(store, [eventBuilders['wind_down.started'](PERSON)]);
  },
};

/** Every commit typed is a full sha, which resolves to itself. */
export const resolveRewindCommits: CliContext['resolveRewindCommits'] = async (commits) => ({
  commits: commits.map(([repo, commit]) => [repo, commit]),
});

/** `foedrum <args> --reason <reason>` from the Barkeeper. */
export const barkeeper = (
  store: EventStore,
  args: readonly string[],
  overrides: Partial<CliContext> = {},
): Promise<CliResult> =>
  runCli(
    [...args, '--reason', REASON],
    storeCliContext(store, recipes, {
      surface: BARKEEPER,
      resolveRewindCommits,
      firstParentLine: lineInClone,
      ...overrides,
    }),
  );

export const accepts = async (
  store: EventStore,
  args: readonly string[],
  overrides?: Partial<CliContext>,
): Promise<void> => {
  const result = await barkeeper(store, args, overrides);
  assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
};

/** The command is refused, naming who decided and what stands, and records nothing. */
export const refuses = async (
  store: EventStore,
  args: readonly string[],
  stands: RegExp,
  overrides?: Partial<CliContext>,
): Promise<void> => {
  const count = eventsOf(store).length;
  const result = await barkeeper(store, args, overrides);
  assert.notEqual(result.exitCode, 0, `${args.join(' ')} was accepted: ${result.stdout}`);
  assert.match(result.stderr, /\bbea\b/, args.join(' '));
  assert.match(result.stderr, stands, args.join(' '));
  assert.equal(eventsOf(store).length, count, args.join(' '));
};

export const rewindTo = (step: string, commit = TIP): string[] => [
  'rewind',
  '100',
  step,
  `acme/api=${commit}`,
];
