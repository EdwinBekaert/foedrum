// A driver (docs/design/engine/drivers.md): the Cellar or an interactive session. It takes its
// lock and starts on the store before any work, holds the lease of every batch it drives and
// renews it on every tick (the driver, never the brewer runner), starts the scheduled attempts of
// those batches on a brewer runner, finishes them as they end, runs the supervisor over its own
// batches and the free ones, and applies a batch's effects only while it holds the batch's lease.

import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { IsCommit } from '../formats/secrets.ts';
import { cannotReachGitHub, whyUnreachable } from '../github/unreachable.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import { CELLAR_OWNER } from '../schemas/commands.ts';
import {
  type CheckedPart,
  type CheckoutRef,
  ClaudeReport,
  type FailingPass,
  Receipt,
  type SessionRef,
} from '../schemas/events.ts';
import { DEFAULT_AGENT } from '../schemas/models.ts';
import { checkoutName, type Target } from '../workspace/attempt-worktrees.ts';
import type {
  AttemptWorktree,
  AttemptWorktrees,
  CleanReport,
} from '../workspace/attempt-worktrees-git.ts';
import { type AttemptRef, attemptKey } from './attempt-key.ts';
import {
  type BaseMerge,
  baseMergeKey,
  baseMergeTarget,
  cleanWorktree,
  mergeEnding,
  mergeRouteOf,
  nothingToBlend,
  startedWorktreePath,
  startMergeOf,
  startsWithMerge,
  unconcludedMerge,
} from './base-merge.ts';
import { defaultLeaseMs, holdBatch, releaseBatch } from './batch-leases.ts';
import {
  type AttemptEnd,
  type AttemptLimits,
  type BrewerRunner,
  leavesCode,
  type RunningAttempt,
} from './brewer-runner.ts';
import { type CheckSlots, checkSlots, isMergedTree, waitsForSlot } from './check-slots.ts';
import { createCommandLog, defaultReminderMs, defaultRoutingMs } from './command-log.ts';
import { type Ending, type EngineCommand, failingStep, type RecordedEvent } from './decide.ts';
import type { DocsSkip } from './docs-step.ts';
import type { DriverLock } from './driver-lock.ts';
import { type DriverStart, startDriver } from './driver-start.ts';
import { effectKey } from './effect-key.ts';
import { applyEffect, type EffectTarget, type Ledger, UnreadSources } from './effects.ts';
import { AwaitsEvaluation, EvaluationOver, isWaitKey } from './evaluate-effects.ts';
import type {
  BatchLease,
  EffectKey,
  EventStore,
  EventStoreTransaction,
  LoopPart,
} from './event-store.ts';
import { createFailingBatches } from './failing-batches.ts';
import { createFailureLines } from './failure-lines.ts';
import {
  attemptRecipeOf,
  type Batch,
  deadlineHeld,
  type Proof,
  pauseOf,
  proofOf,
  runningAttempt,
  type State,
  stuckOnFailing,
} from './fold.ts';
import type { BumpCheck } from './guest-tasting.ts';
import { waitsForOpenSlot } from './limits.ts';
import { lostLeaseOwner } from './lost-reason.ts';
import { createNetworkWaits } from './network-waits.ts';
import { heardUpTo, type OrderCheck } from './order-changes.ts';
import { checkedPartsOf, cleanedShown, type OrderSecretGate } from './order-secrets.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { stopsNow } from './pauses.ts';
import { knownCommits } from './pull-request.ts';
import { PULL_REQUEST_RECIPE, type PullRequestHeadCheck } from './pull-request-claims.ts';
import { fixRoundEnded } from './pull-request-fix.ts';
import { ranIn } from './ran-in.ts';
import {
  GATE_OUTPUT,
  ONLY_WHEN_SENT,
  type Recipe,
  type RecipeAction,
  type Recipes,
  STOCKTAKING_GROUP,
} from './recipes.ts';
import { ownRepoOf, repositoryOf } from './repository-of.ts';
import {
  afterAnswer,
  afterDriverStop,
  afterLimitStop,
  afterOverrun,
  commentsReadBefore,
  commentsReadBy,
  madeBy,
  type Resumption,
  resumeOf,
  retriedBy,
  unreached,
} from './session-resume.ts';
import type { StateBranch } from './state-branch-git.ts';
import { earlierStocktake, readStocktakeOrder, type StocktakeSource } from './stocktake.ts';
import { recordedKey, recordedStocktake, StocktakeRecorded } from './stocktake-record.ts';
import type { AttemptProgress } from './supervisor.ts';
import { createSupervisor, type FailurePass, type Notice } from './supervisor-loop.ts';
import { attemptStart, sameRepo } from './task-tree.ts';
import type { OutDocOf } from './worktree-claims.ts';
import { batchIsOver, createWorktreeCleanup, endedBatches } from './worktree-cleanup.ts';

/** The effects the driver applies, and where they land. */
export interface DriverEffects {
  /** The effects that the recorded events of `batchId` call for. */
  due(state: State, batchId: string): EffectKey[];
  target: EffectTarget;
  /**
   * How long one effect may take before the driver gives it up and aborts it: whole milliseconds
   * below `leaseMs`, half of it by default. The lease is renewed before each effect, not during
   * one, so a slower effect could let a second driver start it too.
   */
  deadlineMs?: number;
  /**
   * The events to record once every effect `due` gives for `batchId` is in the ledger, which the
   * driver records under the batch's lease after the pass; none by default.
   */
  recorded?(state: State, batchId: string): RecordedEvent[];
}

/**
 * The actions the engine runs itself, never a brewer: an attempt of an action step is
 * started by the driver, applies its effects through the ledger, and ends once none is left.
 */
export interface DriverActions {
  /** The effects the started action attempt `ref` calls for, in the order they apply. */
  due(state: State, ref: AttemptRef): EffectKey[];
  target: EffectTarget;
  /** How `ref` ends, once every effect it called for is in the ledger. */
  ending(state: State, ref: AttemptRef): Ending;
}

/**
 * The attempt worktrees of a repository the attempts write in, and the base a batch starts at
 * until its task tree moves. A manager without `recreate` resumes no session: its retries start
 * fresh.
 */
export interface RepositoryWorktrees {
  repo: string;
  base: string;
  /** Its alias, which names its checkout in a Brewery order's folder. */
  alias?: string;
  manager: Pick<AttemptWorktrees, 'root' | 'create' | 'clean' | 'tip'> &
    Partial<
      Pick<
        AttemptWorktrees,
        'fetch' | 'recreate' | 'checkout' | 'fromCommit' | 'baseTip' | 'resolveCommit'
      >
    >;
  /**
   * How an attempt of a step that merges the base merges it before it runs; without it, nothing
   * is merged.
   */
  merge?: BaseMerge;
}

/** What the driver reports instead of failing: it keeps driving. */
export type DriverNotice =
  | Notice
  /** Another driver holds a batch this driver held; it starts nothing more there. */
  | { kind: 'batch_lost'; batchId: string; holder: BatchLease }
  /** Applying an effect failed; the batch's other effects wait for the next pass. */
  | { kind: 'effect_failed'; key: EffectKey; error: unknown }
  /** The batch's order now waits for its evaluation issue to be closed; said once for a wait. */
  | { kind: 'waiting_for_evaluation'; batchId: string; issue: number }
  /**
   * A pass over a batch's effects threw, reading them or finishing what they call for, outside any
   * one effect: what the pass already recorded stays, the next pass goes on from there, and the
   * others go on.
   */
  | { kind: 'batch_effects_failed'; batchId: string; error: unknown }
  /** A pass that a batch failed in, said once, went over it clean. */
  | { kind: 'batch_recovered'; batchId: string; pass: FailurePass | 'effects' }
  /**
   * The runner's end of an attempt rejected: the attempt is blocked on its environment, and the
   * other runs go on.
   */
  | { kind: 'run_failed'; ref: AttemptRef; error: unknown }
  /**
   * `ref` is scheduled but waits until `waitsFor`, another attempt of its step, lets go of its live
   * lease, which expires at `expiresAt` unless renewed; said once per attempt.
   */
  | { kind: 'waiting_for_lease'; ref: AttemptRef; waitsFor: AttemptRef; expiresAt: Date }
  /** The batch waits `waitMs` before it tries a start again; `reason` says why. */
  | { kind: 'waiting_for_github'; batchId: string; waitMs: number; reason: string }
  /** What a cleanup of an ended batch's worktrees did. */
  | { kind: 'cleaned'; batchId: string; report: CleanReport };

/** What the driver spends time on that a person waits for: an effect it applies, a batch's cleanup. */
export type Doing = { kind: 'effect'; key: EffectKey } | { kind: 'clean'; batchId: string };

export interface DriverOptions {
  store: EventStore;
  runner: BrewerRunner;
  recipes: Recipes;
  clock: () => Date;
  /** Takes the driver's lock: `lockDriver` on the Brewery's work root. */
  lock: () => DriverLock;
  /**
   * Whether the driver takes a batch that no other driver holds: every one for the Cellar, the
   * batch it brews for an interactive session.
   */
  takes: (batchId: string) => boolean;
  stateBranch: Pick<StateBranch, 'flush'>;
  /** The limits of an attempt: its brewer's, from the recipe its batch brews. */
  limits: (attempt: AttemptRef) => AttemptLimits;
  /**
   * How many orders may be open at once: the Brewery's `openOrders`. A continued order that finds
   * them at the limit starts no attempt until a slot frees; no limit by default.
   */
  openOrders?: number;
  /**
   * The out doc of an attempt's brewer, in the recipe it was scheduled under, which the worktree
   * cleanup lets go.
   */
  outDoc?: OutDocOf;
  /** The attempt worktrees of each repository the attempts write in, and their base. */
  worktrees?: readonly RepositoryWorktrees[];
  /**
   * Whether an attempt runs a brewer, in a Claude Code session the driver chooses and records with
   * its worktree: every attempt with a worktree by default; `serve` leaves out its
   * check steps.
   */
  brews?: (attempt: AttemptRef) => boolean;
  /**
   * Whether the brewer of an attempt only reads (`access: "read"`): such an attempt of a Brewery
   * order in a Brewery of several repositories gets a checkout of each, and any other
   * attempt of such an order fails. None reads by default.
   */
  reads?: (attempt: AttemptRef) => boolean;
  /**
   * Whether the brewer of an attempt resumes the session of the attempt before it on a retry
   * after a failure (`retryMode: resume`); never by default. An answer resumes the session that
   * asked whatever it says. `foedrum serve` and `foedrum brew` ask the
   * brewer of the attempt's step.
   */
  resumes?: (attempt: AttemptRef) => boolean;
  /** The id of a new session; default `randomUUID`. */
  sessionId?: () => string;
  /**
   * The agent every brewer attempt runs on, as foedrum.jsonc names it, recorded on the session of
   * each attempt, one that resumes an older session included; default `claude_sub`.
   */
  agent?: string;
  /**
   * Which of the batches its owner held at its start it drives on: every one by default. An
   * interactive driver keeps none, so a batch it left earlier lapses within a lease instead of
   * being driven beside the one it brews; it holds that one through `takes`.
   */
  drivesOn?: (batchId: string) => boolean;
  /**
   * Whether it goes on with a batch it may hold: claims it, starts its attempts and applies its
   * effects. Every batch by default; `foedrum resume` of a running batch lets its batch be once
   * the attempt that continues the session has ended, for the driver that takes it next.
   */
  holds?: (batchId: string) => boolean;
  /**
   * How many check-step attempts may run at once across the Brewery: `checkConcurrency` in
   * foedrum.jsonc; no cap without it.
   */
  checkConcurrency?: number;
  /**
   * Whether an attempt that is not a check step takes a check slot too: a Brett step's, whose
   * mutants run the repository's tests. None by default.
   */
  takesCheckSlot?: (ref: AttemptRef) => boolean;
  /**
   * How many brewer test runs hold a check slot now, read anew at every pass; none by
   * default.
   */
  testRuns?: () => number;
  /**
   * Whether serve holds the Brewery now: a brew's check then queues behind the checks of merged
   * trees serve runs. Not asked of serve itself. Never by default.
   */
  serveRuns?: () => boolean;
  /**
   * Whether it opens an interactive step's session: `foedrum brew` on a terminal. A
   * driver that opens none, by default, parks such a step's attempt Stuck, waiting for a session.
   */
  sessions?: boolean;
  /** What else goes with an ended batch's worktrees: its attempt settings. */
  alsoCleans?: readonly Pick<AttemptWorktrees, 'root' | 'clean'>[];
  effects?: DriverEffects;
  /**
   * Where it reads a stocktake batch's order text from, to name the repository and the lenses its
   * attempts read and to record the commit they all read, at the batch's first attempt; none reads
   * nothing, and a stocktake batch then starts no attempt.
   */
  stocktake?: StocktakeSource;
  /**
   * The actions it runs itself. Without them, an attempt of an action step is blocked
   * on its environment at its start.
   */
  actions?: DriverActions;
  /**
   * What changed on a claimed order's issue since it was approved, read before each of its attempts
   * that reads the issue starts, a brewer's or an action's, never a check step's;
   * without it, nothing is read and no attempt asks.
   */
  orderCheck?: OrderCheck;
  /**
   * Whether the head of the pull request a batch claimed (`foedrum pr`) moved since a person
   * approved it, read before each of its attempts starts; a moved head stops the batch
   * and no attempt starts. A read that fails starts nothing and spends no attempt, and it is read
   * again at the next tick. Without it, nothing is read.
   */
  headCheck?: PullRequestHeadCheck;
  /**
   * Whether the pull request a batch claimed is a proven Dependabot bump, read before each of its
   * brewer attempts and its system run starts: a bump skips the Taster's attempt, any other pull
   * request the system run. A read that fails starts nothing and spends no attempt, as
   * `headCheck`'s. Without it, nothing is read or skipped.
   */
  bumpCheck?: BumpCheck;
  /**
   * Whether an attempt is the system run of a claimed pull request's guest tasting: the reverse of
   * `bumpCheck`, which skips it when the pull request is no proven Dependabot bump. Without it,
   * no attempt is skipped for that.
   */
  runsSystem?: (attempt: AttemptRef) => boolean;
  /**
   * How a scheduled attempt of the documentation step is skipped before its session, or undefined
   * when it starts. Without it, no attempt is skipped for that.
   */
  docsSkip?: (attempt: AttemptRef) => Promise<DocsSkip | undefined>;
  /**
   * Why a scheduled attempt of a Hop scout is skipped before its session, or undefined when it
   * starts. Without it, no attempt is skipped for that.
   */
  scoutSkip?: (attempt: AttemptRef) => string | undefined;
  /**
   * The secret scan and the sanitizer of a claimed order's issue, run before each attempt that reads
   * it starts, after `orderCheck`: a secret, text Foedrum cleaned and an edit GitHub refused stop
   * the batch on `sanitize`, and what passes is recorded; without it, nothing is checked.
   */
  orderSecrets?: OrderSecretGate;
  /** Runs the start's write of the expired leases, which serve retries while the store is busy; default once. */
  free?: <T>(run: () => Promise<T>) => Promise<T>;
  /** How long a batch's or an attempt's lease lasts between renewals; default 5 minutes. */
  leaseMs?: number;
  /** Default 2 days. */
  reminderMs?: number;
  /** Default 1 hour. */
  routingMs?: number;
  /** The Brewery's `lessonRepeats`, which marks a learning list by its proofs when it is asked. */
  lessonRepeats?: number;
  report?: (notice: DriverNotice) => void;
  /** Told what the driver is about to spend time on, before it starts, for a live line to name. */
  doing?: (what: Doing) => void;
  /** Told how long each drive of a batch took, in milliseconds on the driver's clock. */
  drove?: (batchId: string, ms: number) => void;
  /**
   * Told how long each part of a tick took that `drove` does not time: the state branch flush, a
   * batch's effects or cleanup, the ends a drive collects. A part is told once for each time it ran.
   */
  timed?: (part: LoopPart) => void;
}

export interface Driver {
  /** The driver's owner, its lock's: the name its leases carry. */
  readonly owner: string;
  /** What its start did: the leases of its earlier run that expired, and the worktree repair. */
  readonly started: DriverStart;
  /** The batches it holds, by id. */
  held(): string[];
  /** Starts the scheduled attempts of the batches it holds or takes, and finishes the ended ones. */
  drive(): Promise<void>;
  /**
   * Renews its leases, runs a supervisor tick, stops the attempts that Stuck abandoned or whose
   * batch ended, drives on, applies the effects due, and lets go of the batches that are done.
   */
  tick(): Promise<void>;
  /** Applies the effects due of the batches it holds or takes; one pass at a time. */
  applyEffects(): Promise<void>;
  /** The folded state of every committed event. */
  state(): State;
  /**
   * The Brewery's cap on check steps, a Brett step's attempt counted, and whether it would start
   * the scheduled attempt `ref`: what the check of a merged tree queues by.
   */
  readonly checkSlots: CheckSlots | undefined;
  /**
   * Gives the checks the cap `cap` from the next drive, none when undefined: a check that runs is
   * never stopped for it, and no due check starts while that many or more run.
   */
  setCheckConcurrency(cap: number | undefined): void;
  readonly starts: (ref: AttemptRef) => boolean;
  /** What the runner reports of the running attempt `ref`, for display. */
  progress(ref: AttemptRef): AttemptProgress | undefined;
  /** The evaluation issue the order of `batchId` waits for, for display. */
  evaluationAwaited(batchId: string): number | undefined;
  /**
   * Resolves once every cleanup of an ended batch's worktrees that a drive handed over, running
   * beside the tick, has settled: none runs or waits then. Never rejects: a cleanup that throws is
   * said as the batch's cleanup failing, and stays for a later drive. With `leaveRest` it waits
   * only for the batch under way: the others are left to the next start's repair, which cleans
   * every ended batch.
   */
  cleaning(leaveRest?: boolean): Promise<void>;
  /** Stops the runs it still has and lets its lock go; its batch leases expire on their own. */
  close(): void;
}

/** The commit the source of `proof` started in its worktree at; throws when it ran in none. */
const sourceStart = (state: State, { source }: Proof): string => {
  const step = state.batches.get(source.batch)?.steps.get(source.step);
  const attempt = step?.attempts.get(source.attempt);
  const ran = step === undefined || attempt === undefined ? undefined : ranIn(step, attempt);
  if (ran === undefined) {
    throw new Error(`${source.step}#${source.attempt} of batch ${source.batch} ran in no worktree`);
  }
  return ran.worktree.commit;
};

/** How much of a rejected run's message its summary keeps: the runner may quote what it read. */
const summaryLength = 120;

/** The message of whatever was thrown; empty when it cannot be read. */
const rejectionText = (error: unknown): string => {
  try {
    return messageOf(error);
  } catch {
    return '';
  }
};

/**
 * The summary of `error`: the first line of its message, read for a secret before it is cut, so a
 * secret the cut would break in two is not recorded in part. git's errors name full commit ids: one
 * `isCommit` knows stays, and any other word of that shape, which may be a key, is left out of the
 * line. It is `empty` when the message has nothing to show or cannot be read, since the event store
 * refuses an empty summary.
 */
const summaryOf = (error: unknown, empty: string, isCommit: IsCommit): string => {
  const line = firstLineOf(rejectionText(error)).trim();
  if (line === '') return empty;
  // Only an id standing alone is set apart: one joined to other characters is read with them.
  const alone = /(?<![\w+/=-])[0-9a-f]{40}(?![\w+/=-])/gi;
  const without = line.replace(alone, '[a 40-character id]');
  if (
    withoutSecrets(line, '', () => true) !== line ||
    withoutSecrets(without, '', () => false) !== without
  ) {
    return 'the failure reads like a secret, so its text is left out';
  }
  return line
    .replace(alone, (id) => (isCommit(id) ? id : '[a 40-character id]'))
    .slice(0, summaryLength);
};

/** The summary of a run whose end rejected with `error`. */
const rejectionSummary = (error: unknown, isCommit: IsCommit): string =>
  summaryOf(error, 'the brewer runner failed without a message', isCommit);

/** The summary of a batch's failure, which its status comment shows. */
const failingSummary = (error: unknown, isCommit: IsCommit): string =>
  summaryOf(error, 'the batch failed without a message', isCommit);

/**
 * The command that records how `ref` ended. The session id stays on its step.started; what claude
 * reported in its init goes on its step.finished, when the event can hold it: a blank version or
 * model is left out rather than refusing the ending with it.
 */
const finishOf = (
  ref: AttemptRef,
  end: AttemptEnd,
  paused: boolean,
  tip: string | undefined,
): EngineCommand => {
  const { session, receipt, ...rest } = end;
  const report = ClaudeReport.safeParse({
    version: session?.claudeVersion,
    model: session?.model,
  });
  // Read from a stream the runner does not trust: one the event cannot hold is left out.
  const took = Receipt.safeParse(receipt);
  return {
    kind: 'finish',
    ...ref,
    ...rest,
    ...(tip === undefined ? {} : { tip }),
    ...(report.success ? { claude: report.data } : {}),
    ...(took.success ? { receipt: took.data } : {}),
    // Stopped as its batch's pause reached its stopAt: no retry is spent on it.
    ...(paused && end.ending.kind === 'cancelled' ? { paused: true as const } : {}),
  };
};

/** A live lease of an attempt, whose it is, and when it expires unless it is renewed. */
interface AttemptLease {
  ref: AttemptRef;
  owner: string;
  expiresAt: Date;
}

/** The effects a pass found pending for a batch, and the state it read them from. */
interface PendingRead {
  state: State;
  found: readonly unknown[];
}

/** The attempt `ref` in `state`, if it was scheduled. */
export const attemptOf = (state: State, ref: AttemptRef) =>
  state.batches.get(ref.batchId)?.steps.get(ref.stepId)?.attempts.get(ref.attempt);

/** Whether the log shows `attempt` over: finished, or abandoned by Stuck. */
export const isOver = (attempt: ReturnType<typeof attemptOf>): boolean =>
  attempt?.phase === 'finished' || attempt?.abandoned === true;

/** The recipe of `ref`'s batch, when it has `ref`'s step. */
const recipeWith = (state: State, recipes: Recipes, ref: AttemptRef) => {
  const name = state.batches.get(ref.batchId)?.recipe?.name;
  const recipe = name === undefined ? undefined : recipes.find(name);
  return recipe?.has(ref.stepId) === true ? recipe : undefined;
};

/** Whether `ref` is an attempt of an interactive step, a person's session. */
const interactiveOf = (state: State, recipes: Recipes, ref: AttemptRef): boolean =>
  recipeWith(state, recipes, ref)?.interactive(ref.stepId) === true;

/** The action `ref`'s step is in its batch's recipe, or `undefined` for any other step. */
const actionOf = (state: State, recipes: Recipes, ref: AttemptRef) =>
  recipeWith(state, recipes, ref)?.action(ref.stepId);

/**
 * The action attempts of `batchId` that run: started, the latest of their step, not abandoned,
 * in a brewing batch.
 */
const runningActions = (state: State, recipes: Recipes, batchId: string): AttemptRef[] => {
  const batch = state.batches.get(batchId);
  if (batch?.lane.kind !== 'brewing') return [];
  return [...batch.steps.values()].flatMap((step) => {
    const latest = runningAttempt(step);
    if (latest?.phase !== 'started') return [];
    const ref = { batchId, stepId: step.id, attempt: latest.attempt };
    return actionOf(state, recipes, ref) === undefined ? [] : [ref];
  });
};

/**
 * Takes the driver's lock and starts it on the store (`startDriver`), then returns it. Rejects,
 * letting the lock go, when the start fails; nothing is driven before it.
 */
export const openDriver = async (options: DriverOptions): Promise<Driver> => {
  const {
    store,
    runner,
    recipes,
    clock,
    takes,
    stateBranch,
    limits,
    outDoc,
    worktrees = [],
    brews = () => true,
    resumes = () => false,
    reads = () => false,
    sessionId = randomUUID,
    drivesOn = () => true,
    holds = () => true,
    checkConcurrency,
    takesCheckSlot = () => false,
    testRuns = () => 0,
    serveRuns = () => false,
    sessions = false,
    alsoCleans = [],
    effects,
    stocktake,
    orderCheck,
    headCheck,
    bumpCheck,
    runsSystem,
    docsSkip,
    scoutSkip,
    orderSecrets,
    actions,
    free = (run) => run(),
    leaseMs = defaultLeaseMs,
    reminderMs = defaultReminderMs,
    routingMs = defaultRoutingMs,
    report: reportTo = () => {},
    doing: doingTo = () => {},
    drove = () => {},
    timed = () => {},
  } = options;
  // Read at each use: they follow foedrum.jsonc.
  const openOrders = (): number => options.openOrders ?? Number.POSITIVE_INFINITY;
  const agent = (): string => options.agent ?? DEFAULT_AGENT;
  // A report that throws must not stop the driver.
  const report = (notice: DriverNotice): void => {
    try {
      reportTo(notice);
    } catch {}
  };
  // Nor does what it tells a live line: it is for display.
  const doing = (what: Doing): void => {
    try {
      doingTo(what);
    } catch {}
  };
  /** Starts timing `part` on the driver's clock: the function it returns tells `timed` the time since. */
  const timing = (part: LoopPart['part'], batchId?: string): (() => void) => {
    const from = clock().getTime();
    return () =>
      timed({
        part,
        ...(batchId === undefined ? {} : { batchId }),
        ms: clock().getTime() - from,
      });
  };
  const deadlineMs = effects?.deadlineMs ?? Math.floor(leaseMs / 2);
  const lock = options.lock();
  const { owner } = lock;
  const log = createCommandLog({
    store,
    recipes,
    reminderMs,
    routingMs,
    get lessonRepeats() {
      return options.lessonRepeats;
    },
  });
  // What the worktree cleanup goes over: each repository's worktrees, and what goes with them.
  const cleaners = [...worktrees.map(({ manager }) => manager), ...alsoCleans];
  const cleanup = createWorktreeCleanup({
    worktrees: cleaners,
    state: log.state,
    leases: () => store.currentLeases(clock()),
    ...(outDoc === undefined ? {} : { outDoc }),
  });
  const openedAt = clock().getTime();
  let started: DriverStart;
  // The batches it holds: at its start, those its owner held before, which it drives on.
  let held: Set<string>;
  try {
    if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs >= leaseMs) {
      throw new RangeError(
        `The deadline of an effect must be a whole number of milliseconds below the lease of ${leaseMs} ms, got ${deadlineMs}`,
      );
    }
    started = await free(() => startDriver({ store, lock, now: clock(), cleanup }));
    held = new Set(
      store
        .batchLeases(clock())
        .filter((lease) => lease.owner === owner && drivesOn(lease.batchId))
        .map((lease) => lease.batchId),
    );
  } catch (error) {
    lock.release();
    throw error;
  }

  // What it said of the batches that threw, so a batch that keeps throwing is one line.
  const failureLines = createFailureLines();
  // Since when its passes fail on each batch, which marks a batch after an hour.
  const failing = createFailingBatches();
  // The batches that wait to try a start again, because GitHub could not be reached.
  const waits = createNetworkWaits();
  // The waits for an evaluation issue it has said, each by its effect's key. Kept while that key is
  // due, so a pass that could not read the issue does not say the wait again.
  const evaluationWaits = new Map<string, { key: string; issue: number }>();
  // Read only for a text that names an id, and a failure is still noted when the log cannot be read.
  const commitsOf =
    (batchId: string): IsCommit =>
    (id) => {
      try {
        return knownCommits(log.state(), batchId)(id);
      } catch {
        return false;
      }
    };
  const noteFailing = (
    batchId: string,
    pass: FailingPass,
    error: unknown,
    reading: boolean,
  ): void =>
    failing.failed(batchId, pass, failingSummary(error, commitsOf(batchId)), reading, clock());
  /** Says a batch's failure, unless it said that one last in that pass. */
  const sayFailure = (
    notice: Extract<DriverNotice, { kind: 'batch_failed' | 'batch_effects_failed' }>,
  ): void => {
    const pass = notice.kind === 'batch_failed' ? notice.pass : 'effects';
    noteFailing(notice.batchId, pass, notice.error, true);
    if (failureLines.failed(pass, notice.batchId, rejectionText(notice.error))) report(notice);
  };
  /** After `pass` went over the batches to its end: says which recovered, of those `own` has. */
  const passDone = (pass: FailurePass | 'effects', own: (batchId: string) => boolean): void => {
    for (const batchId of failureLines.passed(pass)) {
      if (own(batchId)) report({ kind: 'batch_recovered', batchId, pass });
    }
  };

  /** A supervisor's command that threw counts for its batch, and is said once. */
  const sayCommandFailure = (notice: Extract<DriverNotice, { kind: 'command_failed' }>): void => {
    const { command, error } = notice;
    const batchId = 'batchId' in command ? command.batchId : undefined;
    if (batchId !== undefined) noteFailing(batchId, 'supervisor', error, true);
    const key = `${command.kind} ${batchId ?? ''}`;
    if (failureLines.failed('command', key, rejectionText(error))) report(notice);
  };

  // The batches other drivers hold, as of the start of the current tick.
  let others = new Set<string>();
  // Serve's lock and the brewers' test runs are looked at once for a tick, by the first check that
  // asks, since the looks touch the file system; outside a tick, each ask looks.
  let ticking = false;
  let serveHeld: boolean | undefined;
  let testRunsHeld: number | undefined;
  const serveHolds = (): boolean => {
    if (!ticking) return serveRuns();
    serveHeld ??= serveRuns();
    return serveHeld;
  };
  const testRunsNow = (): number => {
    if (!ticking) return testRuns();
    testRunsHeld ??= testRuns();
    return testRunsHeld;
  };
  // The Brewery's cap on check steps that run at once, if it sets one, and a Brett step's
  // mutant runs and the brewers' test runs under it; the record of a merged tree's check lapses at
  // its deadline.
  const slotsOf = (cap: number | undefined): CheckSlots | undefined => {
    const made = checkSlots(recipes, cap, openOrders(), takesCheckSlot, clock);
    return made === undefined
      ? undefined
      : {
          ...made,
          get openOrders() {
            return openOrders();
          },
          get testRuns() {
            return testRunsNow();
          },
        };
  };
  let slots = slotsOf(checkConcurrency);
  // The checks this driver gave their slot and their deadline from it: once per attempt, so a
  // start the guard keeps refusing still runs out the deadline it got.
  const slotted = new Set<string>();
  // Whether a driver would start the scheduled attempt: it holds the batch with a live lease, or
  // it is serve, or serve holds the Brewery, and the attempt is a merged tree's check; never while
  // the batch waits for GitHub, so its check takes no other's slot.
  const starts = (ref: AttemptRef): boolean =>
    waits.delayMs(ref.batchId, clock()) === 0 &&
    ((isMergedTree(ref) && (owner === CELLAR_OWNER || serveHolds())) ||
      store.batchLeases(clock()).some((lease) => lease.batchId === ref.batchId));
  // The attempts this process started, by key: it stops their runs itself, so a retry of one it
  // stopped at a limit resumes in its worktree only once they have ended. A run of another driver,
  // or of an earlier process, may still go on there when its lease lapsed.
  const startedHere = new Set<string>();
  const supervisor = createSupervisor({
    store,
    stateBranch: {
      flush: async () => {
        const stop = timing('state branch flush');
        try {
          return await stateBranch.flush();
        } finally {
          stop();
        }
      },
    },
    recipes,
    // Read at every tick: the cap follows foedrum.jsonc (`setCheckConcurrency`).
    get checkSlots() {
      return slots;
    },
    slotGiven: (ref: AttemptRef) => slotted.has(attemptKey.encode(ref)),
    starts,
    progress: runner,
    clock,
    reminderMs,
    routingMs,
    report: (notice) => {
      if (notice.kind === 'batch_failed') sayFailure(notice);
      else if (notice.kind === 'command_failed') sayCommandFailure(notice);
      else report(notice);
    },
    acts: (batchId) => !others.has(batchId) && !untaken.has(batchId),
    get openOrders() {
      return openOrders();
    },
    // A run this process started under a new lease of that key is not one its start expired.
    expiredAtStart: (lease) =>
      lease.owner === owner &&
      started.expired.includes(lease.attemptKey) &&
      !startedHere.has(lease.attemptKey),
  });

  const runs = new Map<string, { ref: AttemptRef; run: RunningAttempt }>();
  // The runs it stopped as their batch's pause reached its stopAt, by key, until they end.
  const stoppedByPause = new Set<string>();
  // The runs that ended, with the error of each whose end rejected.
  const ended: { ref: AttemptRef; end: AttemptEnd; rejected?: { error: unknown } }[] = [];
  // Ended batches whose worktrees the cleanup run cleans next: one at a time, beside the tick. A
  // batch stays here until its cleanup succeeded; a restart finds the rest through the start's
  // repair, which cleans every ended batch.
  const toClean = new Set<string>();
  // The batches whose cleanup threw since the drive began, which the run leaves for the next one.
  const cleanFailed = new Set<string>();
  let cleaningRun: Promise<void> | undefined;
  let cleaningNow: string | undefined;
  // Set by a stop or a close: the run ends after the batch under way.
  let stopCleaning = false;
  // Ended batches cleaned while an attempt of theirs held a live lease, which kept its worktree:
  // cleaned again once no lease of theirs is alive. A run that ends lets its lease go, but one
  // whose process died with the runner never ends, and its lease only expires.
  const cleanedLeased = new Set<string>();
  const leasedBatches = (): Set<string> =>
    new Set(
      store
        .currentLeases(clock())
        .flatMap((lease) => attemptKey.decode(lease.attemptKey)?.batchId ?? []),
    );

  const nextToClean = (): string | undefined =>
    [...toClean].find((batchId) => !cleanFailed.has(batchId));

  /** Cleans the batches of `toClean` one after another; a failed one stays for the next drive. */
  const cleanBatches = async (): Promise<void> => {
    for (;;) {
      const batchId = nextToClean();
      if (batchId === undefined) {
        passDone('cleanup', itsOwn);
        return;
      }
      if (stopCleaning) return;
      cleaningNow = batchId;
      // Taken out before the cleanup, so a batch that ends again while it runs is queued again.
      toClean.delete(batchId);
      const cleanDone = timing('cleanup', batchId);
      try {
        // Asked before the cleanup reads its claims: a lease it keeps a worktree for may expire
        // while its git steps run. The drive starts no attempt of the batch under cleanup, so
        // asking early misses no lease.
        if (leasedBatches().has(batchId)) cleanedLeased.add(batchId);
        doing({ kind: 'clean', batchId });
        report({ kind: 'cleaned', batchId, report: await cleanup.batchEnded(batchId) });
      } catch (error) {
        toClean.add(batchId);
        cleanFailed.add(batchId);
        if (itsOwn(batchId)) sayFailure({ kind: 'batch_failed', batchId, pass: 'cleanup', error });
      } finally {
        cleaningNow = undefined;
        cleanDone();
      }
    }
  };

  /** Starts the cleanup run unless one is under way: the drive goes on beside it. */
  const startCleaning = (): void => {
    if (cleaningRun !== undefined || nextToClean() === undefined) return;
    cleaningRun = cleanBatches().finally(() => {
      cleaningRun = undefined;
    });
  };

  const lose = (batchId: string, holder: BatchLease): void => {
    if (held.delete(batchId)) report({ kind: 'batch_lost', batchId, holder });
  };

  /** Whether `batchId` may be this driver's: `holds` lets it, and it holds it or takes it. */
  const mayHold = (batchId: string): boolean =>
    holds(batchId) && (held.has(batchId) || takes(batchId));

  /**
   * Whether a throw while it visited `batchId` is this driver's to say: never of a batch it does not
   * take or another driver holds. What cannot be said, a store's fault among it, counts
   * as its own, so the fault is said.
   */
  const itsOwn = (batchId: string): boolean => {
    try {
      if (!mayHold(batchId)) return false;
      const holder = store.batchLeases(clock()).find((lease) => lease.batchId === batchId);
      return holder === undefined || holder.owner === owner;
    } catch {
      return true;
    }
  };

  /** Whether the driver holds `batchId` now: it renews the lease it holds, or takes a free one. */
  const claim = (batchId: string): boolean => {
    if (!mayHold(batchId)) return false;
    const hold = store.withTransaction((tx) =>
      holdBatch(tx, { batchId, owner, now: clock(), leaseMs }),
    );
    if (hold.kind === 'other') {
      lose(batchId, hold.lease);
      return false;
    }
    held.add(batchId);
    return true;
  };

  /** Issues `command` with `also`'s writes; false, reported, when it is refused. */
  const issue = (command: EngineCommand, also?: (tx: EventStoreTransaction) => void): boolean => {
    const decision = log.issue(command, clock(), also);
    if (decision.kind === 'refused') {
      report({ kind: 'refused', command, reason: decision.reason });
      return false;
    }
    return true;
  };

  // The events drive() has looked at for batches that ended, its own and other writers' (a
  // terminal `cancel`): their worktrees are cleaned once. The start repaired the rest.
  let seenId = store.lastEventId();
  const noteEnded = (): void => {
    const stored = store.eventsAfter(seenId);
    seenId = stored.at(-1)?.id ?? seenId;
    if (cleaners.length === 0) return;
    for (const batchId of endedBatches(stored.map(({ event }) => event))) toClean.add(batchId);
  };

  /**
   * The heartbeat: renews the lease of every batch it holds, and of every attempt its runner still
   * runs. At every tick, and before each effect, so a long tick lets none of them expire. Not of an
   * attempt the log shows finished or abandoned: another driver lost it, or Stuck abandoned it, and
   * so its lease lapses and the next attempt of its step can start (I2).
   */
  const heartbeat = (): void => {
    const now = clock();
    store.withTransaction((tx) => {
      // Read under the write lock: another writer may have lost one of its attempts just before.
      const current = log.state();
      for (const batchId of [...held]) {
        const hold = holdBatch(tx, { batchId, owner, now, leaseMs });
        if (hold.kind === 'other') lose(batchId, hold.lease);
      }
      for (const [key, { ref }] of runs) {
        if (!isOver(attemptOf(current, ref)) && runner.progress(ref) !== undefined) {
          leaseAttempt(tx, key);
        }
      }
    });
  };

  /**
   * Issues `command` with `also`'s writes in the transaction that renews `batchId`'s lease, so a
   * driver that lost the batch, as to a takeover since it last claimed it, does nothing more
   * there: the batch is lost instead. False when it is not recorded.
   */
  const issueHolding = (
    batchId: string,
    command: EngineCommand,
    also?: (tx: EventStoreTransaction) => void,
  ): boolean => {
    let holder: BatchLease | undefined;
    const decision = log.issue(
      (tx) => {
        const hold = holdBatch(tx, { batchId, owner, now: clock(), leaseMs });
        if (hold.kind === 'held') return command;
        holder = hold.lease;
        return { refused: `batch ${batchId} is driven by ${hold.lease.owner}` };
      },
      clock(),
      also,
    );
    if (holder !== undefined) {
      lose(batchId, holder);
      return false;
    }
    if (decision.kind === 'refused') {
      report({ kind: 'refused', command, reason: decision.reason });
      return false;
    }
    return true;
  };

  /** Records the start `event` under the batch's lease, with `also`'s writes. */
  const recordStart = (
    event: Extract<RecordedEvent, { type: 'step.started' }>,
    also?: (tx: EventStoreTransaction) => void,
  ): boolean => issueHolding(event.batchId, { kind: 'record', event }, also);

  const leaseAttempt = (tx: EventStoreTransaction, key: string): void =>
    tx.putLease({ attemptKey: key, owner, expiresAt: new Date(clock().getTime() + leaseMs) });
  /** The owner of the live lease of attempt `key`, if any. */
  const leaseOwner = (key: string): string | undefined =>
    store.currentLeases(clock()).find((lease) => lease.attemptKey === key)?.owner;
  /** Lets the lease of attempt `key` go unless another driver's live lease holds it. */
  const releaseAttempt = (key: string): void =>
    store.withTransaction((tx) => {
      const holder = leaseOwner(key);
      if (holder === undefined || holder === owner) tx.releaseLease(key);
    });
  /** Records the bare start `started` of attempt `ref`, then its `ending`, and lets its lease go. */
  const endUnrun = (
    ref: AttemptRef,
    key: string,
    started: Extract<RecordedEvent, { type: 'step.started' }>,
    ending: Ending,
  ): false => {
    if (recordStart(started)) issue({ kind: 'finish', ...ref, ending });
    releaseAttempt(key);
    return false;
  };

  /**
   * The end of an attempt that `reason` kept from starting: one that could not reach GitHub spends
   * no retry.
   */
  const unstarted = (reason: string, unreachable = cannotReachGitHub(reason)): Ending => ({
    kind: 'failed',
    retryable: true,
    reason,
    ...(unreachable ? { unreachable } : {}),
  });

  /** Holds the next start of `batchId` back, and its step's deadline with it: GitHub was not reached. */
  const waitForGitHub = (batchId: string, reason: string): void => {
    const waitMs = waits.failed(batchId, reason, clock());
    if (waitMs !== undefined) {
      report({ kind: 'waiting_for_github', batchId, waitMs, reason: whyUnreachable(reason) });
    }
    issueHolding(batchId, { kind: 'take', batchId, delayMs: waits.delayMs(batchId, clock()) });
  };

  /**
   * Once attempt `ref` ended: one that could not reach GitHub makes its batch wait; any other end
   * of a try since then ends the wait.
   */
  const noteReach = (ref: AttemptRef): void => {
    const attempt = attemptOf(log.state(), ref);
    if (attempt?.phase !== 'finished') return;
    const { batchId } = ref;
    const { outcome } = attempt;
    if (outcome.kind === 'failed' && unreached(attempt)) waitForGitHub(batchId, outcome.reason);
    else if (outcome.kind !== 'cancelled' && waits.isTry(batchId, attemptKey.encode(ref))) {
      waits.over(batchId);
    }
  };

  /** A batch that waits for GitHub is failing all the while, until a try works or it stops. */
  const noteWaits = (): void => {
    const state = log.state();
    for (const [batchId, wait] of waits.all()) {
      const batch = state.batches.get(batchId);
      // claude runs, or the repository's setup before it: the brewer was prepared. A person's
      // session shows neither, and has progress only once its brewer was.
      const prepared = [...wait.tries].some((key) => {
        const run = runs.get(key);
        const progress = run && runner.progress(run.ref);
        if (run === undefined || progress === undefined) return false;
        return (
          progress.turn !== undefined ||
          progress.settingUp === true ||
          interactiveOf(state, recipes, run.ref)
        );
      });
      if (
        prepared ||
        // Another driver's now: what it waits for is that driver's to find out.
        !held.has(batchId) ||
        batch?.lane.kind !== 'brewing' ||
        pauseOf(state, batch) !== undefined
      ) {
        waits.over(batchId);
      } else noteFailing(batchId, 'drive', whyUnreachable(wait.reason), false);
    }
  };

  /**
   * Whether attempt `ref` of `batch` merges the base at its start, keeping a conflict:
   * `startsWithMerge`, with the merging steps of the recipe the attempt was scheduled
   * under.
   */
  const routedStart = (batch: Batch, ref: AttemptRef): boolean => {
    const name = attemptRecipeOf(log.state(), ref);
    return startsWithMerge(
      mergeRouteOf(batch, ref),
      (stepId) => name !== undefined && recipes.find(name)?.mergesBase(stepId) === true,
    );
  };

  /**
   * Records the start of an attempt under its lease, with the worktree it was given and, for a
   * brewer's, the session it runs in, before claude can write anything under it; false when it
   * cannot start. An attempt whose worktree cannot be made fails retryably: whatever is in the way
   * stays, and the next attempt has names of its own.
   */
  const startAttempt = async (ref: AttemptRef, key: string): Promise<boolean> => {
    // An interactive step's session opens now: a person's wait, which the status shows.
    const at = clock().toISOString();
    const since = interactiveOf(log.state(), recipes, ref) ? { interactiveSince: at } : {};
    const started = { type: 'step.started', ...ref, at, ...since } as const;
    if (worktrees.length === 0) {
      return recordStart(started, (tx) => leaseAttempt(tx, key));
    }
    // The lease first: only the holder of an attempt's lease may make its worktree. Read in the
    // transaction that writes it: another driver that lost the batch to a takeover may have
    // leased the attempt since the pass read its leases, and the start waits for it.
    const leased = store.withTransaction((tx) => {
      const holder = leaseOwner(key);
      if (holder !== undefined && holder !== owner) return false;
      leaseAttempt(tx, key);
      return true;
    });
    if (!leased) return false;
    // A prove attempt of a Brewery order runs in its source's repository, never in checkouts.
    const proof = proofOf(log.state(), ref);
    if (proof === undefined && inCheckouts(log.state(), ref.batchId)) {
      return startInCheckouts(ref, key, started);
    }
    let repository: RepositoryWorktrees;
    let made: AttemptWorktree;
    let fallback: string | undefined;
    try {
      const state = log.state();
      repository = repositoryOf(
        state,
        proof === undefined ? ref.batchId : proof.source.batch,
        worktrees,
      );
      const batch = state.batches.get(ref.batchId);
      if (batch === undefined) throw new Error(`no batch ${ref.batchId}`);
      const { recreate } = repository.manager;
      const resumed = await resumption(batch, ref, (found) =>
        recreate === undefined || !('worktree' in found)
          ? undefined
          : async () => {
              const { commit } = found.worktree;
              return { path: (await recreate(found.from, commit)).path, start: commit };
            },
      );
      if (resumed.kind === 'resumed') {
        // In the worktree of the session it continues, with none of its own.
        const event = { ...started, session: resumed.session };
        if (!recordStart(event)) {
          releaseAttempt(key);
          return false;
        }
        // A routed fix's merge, kept in that worktree or made again in one recreated without it.
        if (!routedStart(batch, ref) || resumed.start === undefined) return true;
        const { worktree: path } = resumed.session;
        return mergeBase(ref, key, repository, { path, commit: resumed.start }, false);
      }
      fallback = resumed.fallback;
      // A fresh start would run out of the same budget: the retry ends here.
      if (afterOverrun(batch, ref)) {
        const why = fallback ?? `${ref.stepId}#${ref.attempt - 1} has no session to resume`;
        const reason = `the turn budget ran out, and its session cannot be resumed: ${why}`;
        return endUnrun(ref, key, started, { kind: 'failed', retryable: false, reason });
      }
      // At the commits of the steps before it, or for the step a red proof proves, at the latest
      // code, a blocked round's tip included. The recipe the attempt was scheduled
      // under decides.
      // A prove attempt starts where its source did, a stocktake's where its batch recorded, and
      // a claimed pull request's at the head a person approved, which the base never stands in
      // for: each ends unrun when no clone or remote has that commit.
      const sha =
        proof === undefined
          ? (recordedStocktake(state, ref.batchId)?.commit ?? batch.claimedPullRequest?.head)
          : sourceStart(state, proof);
      if (sha === undefined) {
        const name = attemptRecipeOf(state, ref);
        const proven = name !== undefined && recipes.find(name)?.proven(ref.stepId) === true;
        made = await repository.manager.create(
          ref,
          attemptStart(batch, ref.stepId, repository, proven),
        );
      } else {
        const at = (await repository.manager.fromCommit?.(ref, sha)) ?? { kind: 'gone' };
        if (at.kind === 'gone') {
          const reason = `the commit it starts at, ${sha}, is in no clone and not on the remote`;
          return endUnrun(ref, key, started, { kind: 'failed', retryable: false, reason });
        }
        made = at.worktree;
      }
    } catch (error) {
      const reason = `the attempt could not get its worktree: ${messageOf(error)}`;
      return endUnrun(ref, key, started, unstarted(reason));
    }
    const worktree = { repo: repository.repo, ...made };
    const session = brews(ref)
      ? {
          session: {
            id: sessionId(),
            agent: agent(),
            worktree: made.path,
            ...(fallback === undefined ? {} : { fallback }),
          },
        }
      : {};
    if (!recordStart({ ...started, ...session, worktree })) {
      releaseAttempt(key);
      return false;
    }
    // Only `create` fetched: a prove attempt's `fromCommit` fetches by sha, not the base.
    return mergeBase(ref, key, repository, made, proof === undefined);
  };

  /**
   * Whether an attempt of `batchId` runs in checkouts of every repository instead of a worktree: a
   * Brewery order, with no repository of its own, in a Brewery of several.
   */
  const inCheckouts = (state: State, batchId: string): boolean =>
    worktrees.length > 1 && ownRepoOf(state, batchId) === undefined;

  /**
   * Makes a checkout of every repository for attempt `ref`, each at what `at` gives it, in one
   * folder: that folder and what to record of each.
   */
  const checkOut = async (
    ref: AttemptRef,
    at: (repository: RepositoryWorktrees) => Target,
  ): Promise<{ folder: string; checkouts: CheckoutRef[] }> => {
    const checkouts: CheckoutRef[] = [];
    for (const repository of worktrees) {
      const { repo, alias, manager } = repository;
      if (manager.checkout === undefined) throw new Error(`${repo} cannot be checked out here`);
      const made = await manager.checkout(ref, checkoutName(repo, alias), at(repository));
      checkouts.push({ repo, path: made.path, commit: made.commit });
    }
    const [first] = checkouts;
    if (first === undefined) throw new Error('the Brewery lists no repository');
    return { folder: dirname(first.path), checkouts };
  };

  /**
   * Starts an attempt of a Brewery order in a Brewery of several repositories: a
   * read-only one in a folder with a checkout of each at its base, or in the folder of the session
   * it continues, made again at the recorded commits. Any other attempt fails for good: such an
   * order only plans.
   */
  const startInCheckouts = async (
    ref: AttemptRef,
    key: string,
    started: Extract<RecordedEvent, { type: 'step.started' }>,
  ): Promise<boolean> => {
    const fail = (ending: Ending): false => endUnrun(ref, key, started, ending);
    if (!reads(ref)) {
      const reason = `step ${ref.stepId} writes, and a Brewery order in a Brewery of ${worktrees.length} repositories only plans: label it recipe:mash, or file it in its repository with the intake label`;
      return fail({ kind: 'failed', retryable: false, reason });
    }
    let fallback: string | undefined;
    let made: { folder: string; checkouts: CheckoutRef[] };
    try {
      const batch = log.state().batches.get(ref.batchId);
      if (batch === undefined) throw new Error(`no batch ${ref.batchId}`);
      const resumed = await resumption(batch, ref, (found) =>
        'checkouts' in found
          ? async () => {
              const back = await checkOut(found.from, ({ repo }) => {
                const recorded = found.checkouts.find((each) => sameRepo(each.repo, repo));
                if (recorded === undefined) throw new Error(`no checkout of ${repo} was recorded`);
                return { kind: 'resume', commit: recorded.commit };
              });
              return { path: back.folder };
            }
          : undefined,
      );
      if (resumed.kind === 'resumed') {
        if (recordStart({ ...started, session: resumed.session })) return true;
        releaseAttempt(key);
        return false;
      }
      fallback = resumed.fallback;
      // A fresh start would run out of the same budget: the retry ends here.
      if (afterOverrun(batch, ref)) {
        const why = fallback ?? `${ref.stepId}#${ref.attempt - 1} has no session to resume`;
        const reason = `the turn budget ran out, and its session cannot be resumed: ${why}`;
        return fail({ kind: 'failed', retryable: false, reason });
      }
      made = await checkOut(ref, ({ base }) => ({ kind: 'new', base }));
    } catch (error) {
      const reason = `the attempt could not get its checkouts: ${messageOf(error)}`;
      return fail(unstarted(reason));
    }
    const session = {
      id: sessionId(),
      agent: agent(),
      worktree: made.folder,
      ...(fallback === undefined ? {} : { fallback }),
    };
    if (recordStart({ ...started, session, checkouts: made.checkouts })) return true;
    releaseAttempt(key);
    return false;
  };

  /**
   * Merges the base into the worktree of `ref` before it runs, when its step is the recipe's last
   * check before the pull request, or a pull request's failing check on its merged tree or its
   * conflict sent it back, or a conflict at a check's base merge did, or a failed check of a step
   * that merges the base itself, or a brewer's findings that need the base did
   * (docs/design/recipes/open-pull-request.md): through the ledger, under an effect's deadline, so
   * a kill on either side of it never merges twice. True when the attempt runs; otherwise it is finished, blocked on the files
   * a merge conflicts in (the batch goes back along the step's `onFail` route while its pass has a
   * round left, and is Stuck otherwise) or failed retryably, and lets its lease go.
   */
  const mergeBase = async (
    ref: AttemptRef,
    key: string,
    { merge, manager, base }: RepositoryWorktrees,
    made: Pick<AttemptWorktree, 'path' | 'commit'>,
    fetched: boolean,
  ): Promise<boolean> => {
    if (merge === undefined) return true;
    const batch = log.state().batches.get(ref.batchId);
    const name = batch?.recipe?.name;
    if (batch === undefined || name === undefined) return true;
    // Also at the start of a fix its pull request sent back, or a check's conflict did, or green's
    // failed check, or findings with `needsBase`, its conflict kept for the brewer: what the round
    // answers is only there.
    const keep = routedStart(batch, ref);
    const merges = recipes.find(name)?.mergesBase(ref.stepId) === true || keep;
    if (!merges) return true;
    let ending: Ending | undefined;
    // The signal of the fetch of the base under way: a deadline that aborts it found GitHub hung,
    // where one that ends the merge itself says nothing of GitHub.
    let fetching: AbortSignal | undefined;
    // Renewed before it, as before every effect: none is renewed during one.
    heartbeat();
    try {
      const tree = { path: made.path, start: made.commit };
      // The fetch of `create` left the base's tip in the clone: read once, before the ledger looks
      // at the worktree, and merged as it is, so the push fetches nothing a second time.
      const tip = fetched ? await manager.baseTip?.(base) : undefined;
      const fetchTip: BaseMerge['push']['baseTip'] = async (name, signal) => {
        fetching = signal;
        const found = await merge.push.baseTip(name, signal);
        fetching = undefined;
        return found;
      };
      const baseTip = tip === undefined ? fetchTip : async () => tip;
      const own = { ...merge, push: { ...merge.push, baseTip } };
      const target = baseMergeTarget(own, tree, ref.stepId, keep);
      const merging = baseMergeKey(ref);
      const { result } = await withinDeadline(merging, (signal) =>
        applyEffect(ledger, merging, target, signal),
      );
      ending = mergeEnding(result, merge.base);
    } catch (error) {
      const reason = `the base could not be merged: ${messageOf(error)}`;
      ending = unstarted(reason, fetching?.aborted === true || cannotReachGitHub(reason));
    }
    if (ending === undefined) return true;
    if (!issue({ kind: 'finish', ...ref, ending }, (tx) => tx.releaseLease(key))) {
      releaseAttempt(key);
    }
    return false;
  };

  /** The folder the started attempt `ref` runs in. */
  const worktreeOf = (state: State, ref: AttemptRef): string | undefined =>
    startedWorktreePath(attemptOf(state, ref));

  /**
   * How `ref` ended, with a `done` failed retryably while the conflict its start merge kept is
   * unconcluded in its worktree, and a blend's `unchanged` made a success when its merge was
   * concluded before it ran. Never throws: git that cannot answer fails it the same.
   */
  const concluded = async (ref: AttemptRef, end: AttemptEnd): Promise<AttemptEnd> => {
    const { ending } = end;
    const unchanged = ending.kind === 'blocked' && ending.blockerKind === 'unchanged';
    if ((ending.kind !== 'succeeded' && !unchanged) || worktrees.length === 0) return end;
    try {
      const state = log.state();
      const result = startMergeOf(state, ref);
      if (ending.kind === 'blocked') {
        const batch = state.batches.get(ref.batchId);
        const name = attemptRecipeOf(state, ref);
        const sentOnly =
          batch !== undefined &&
          name !== undefined &&
          recipes.find(name)?.skip(batch, ref.stepId) === ONLY_WHEN_SENT;
        // Nothing in progress and no change but the step's own out doc, which its brewer wrote there.
        const clean = async (): Promise<boolean> => {
          const { merge } = repositoryOf(state, ref.batchId, worktrees);
          return cleanWorktree(merge, worktreeOf(state, ref), limits(ref).outDoc.file);
        };
        // Git that cannot answer leaves the end as the brewer gave it, never a retry of the blend.
        const nothing = await nothingToBlend({ sentOnly, start: result, clean }).catch(() => false);
        if (!nothing) return end;
        const output = { status: 'done', summary: ending.summary, assumptions: [] };
        return { ...end, ending: { kind: 'succeeded', output } };
      }
      if (result?.kept === undefined) return end;
      const { merge } = repositoryOf(state, ref.batchId, worktrees);
      const path = worktreeOf(state, ref);
      if (merge === undefined || path === undefined) return end;
      const reason = await unconcludedMerge(merge, path, result);
      return reason === undefined
        ? end
        : { ...end, ending: { kind: 'failed', retryable: true, reason } };
    } catch (error) {
      const reason = `the merge of the base could not be read: ${messageOf(error)}`;
      return { ...end, ending: { kind: 'failed', retryable: true, reason } };
    }
  };

  /**
   * The tip of the branch a brewer's attempt `ref` succeeded or ended blocked on findings on, read
   * before the cleanup removes the branch, so its step's commits end there once it is gone,
   * and the Gauger's round routed back starts there: the branch of the
   * attempt whose worktree a resumed one ran in. No tip for any other end, and for an attempt
   * in a folder of checkouts, which has no worktree record. A branch git cannot read twice (a lock,
   * a scanner holding the file) fails the end retryably with git's words, so the work is not spent
   * on a lost attempt.
   */
  const tipOf = async (
    ref: AttemptRef,
    end: AttemptEnd,
  ): Promise<{ end: AttemptEnd; tip?: string }> => {
    if (!leavesCode(end.ending) || !brews(ref) || worktrees.length === 0) return { end };
    const state = log.state();
    if (inCheckouts(state, ref.batchId)) return { end };
    const { manager } = repositoryOf(state, ref.batchId, worktrees);
    let unread: unknown;
    for (let read = 0; read < 2; read++) {
      try {
        return { end, tip: await manager.tip(madeBy(state.batches.get(ref.batchId), ref)) };
      } catch (error) {
        unread = error;
      }
    }
    const reason = `the tip of the branch could not be read: ${messageOf(unread)}`;
    return { end: { ...end, ending: { kind: 'failed', retryable: true, reason } } };
  };

  /**
   * The session a retry of `ref` continues, in the worktree of the attempt that started it, given
   * back; else a fresh start, with why when its brewer would have resumed one. A start waits for
   * the lease of the attempt before it anyway.
   */
  const resumption = async (
    batch: Batch,
    ref: AttemptRef,
    back: (
      found: Extract<Resumption, { kind: 'resume' }>,
    ) => (() => Promise<{ path: string; start?: string }>) | undefined,
  ): Promise<
    { kind: 'resumed'; session: SessionRef; start?: string } | { kind: 'fresh'; fallback?: string }
  > => {
    // After a turn overrun, a deadline, a hung process or a stopped driver whatever the brewer's
    // retryMode: a fresh start would meet the same budget or throw the work done away.
    // So after an answer: the run that asked paused with its work in its worktree, but
    // an interactive step's session opens anew.
    const found =
      brews(ref) &&
      (resumes(ref) ||
        (afterAnswer(batch, ref) && !interactiveOf(log.state(), recipes, ref)) ||
        afterOverrun(batch, ref) ||
        afterLimitStop(batch, ref) ||
        afterDriverStop(batch, ref))
        ? resumeOf(batch, ref)
        : undefined;
    if (found === undefined) return { kind: 'fresh' };
    if (found.kind === 'fresh') return { kind: 'fresh', fallback: found.why };
    // A limit stop resumes only when this process ran the stopped attempt and stopped it: the run
    // of another driver, or of an earlier process, may still go on in its worktree, and so may a
    // run of this one that no tick stopped yet.
    const stopped = retriedBy(batch.steps.get(ref.stepId), ref.attempt);
    const keyOf = (attempt: { attempt: number }) =>
      attemptKey.encode({ ...ref, attempt: attempt.attempt });
    // A lost attempt resumes only where its lease was this owner's and its run died with an earlier
    // process of it: this driver's start expired the lease, or an earlier start did and recorded
    // the loss before this one began. Or where a person took the batch over to resume this step,
    // which waits for its run to end. Another lease that ran out is of a driver that may stall, its
    // run going on in the worktree, a hung one of this driver too. A loss this process
    // recorded stays fresh unless its start expired the lease: a run of it that has not ended may
    // still go on.
    const takenToResume = batch.takeover?.to === owner && batch.takeover.resumes === ref.stepId;
    const expiredHere =
      stopped?.phase === 'finished' &&
      stopped.outcome.kind === 'failed' &&
      lostLeaseOwner(stopped.outcome.reason) === owner &&
      (started.expired.includes(keyOf(stopped)) || Date.parse(stopped.finishedAt) <= openedAt) &&
      !runs.has(keyOf(stopped));
    if (afterDriverStop(batch, ref) && !takenToResume && !expiredHere) {
      return {
        kind: 'fresh',
        fallback: `${ref.stepId}#${stopped?.attempt} was lost under a driver that may still run`,
      };
    }
    if (afterLimitStop(batch, ref)) {
      if (stopped === undefined || !startedHere.has(keyOf(stopped))) {
        return {
          kind: 'fresh',
          fallback: `${ref.stepId}#${stopped?.attempt} ran under another process`,
        };
      }
      if (runs.has(keyOf(stopped))) {
        return {
          kind: 'fresh',
          fallback: `${ref.stepId}#${stopped?.attempt} has not stopped running yet`,
        };
      }
    }
    const { from, session } = found;
    const name = `${from.stepId}#${from.attempt}`;
    const giveBack = back(found);
    if (giveBack === undefined) {
      return { kind: 'fresh', fallback: `the worktree of ${name} cannot be recreated here` };
    }
    try {
      const { path, start } = await giveBack();
      const resumedIn = { id: session, agent: agent(), resumes: session, worktree: path };
      return { kind: 'resumed', session: resumedIn, ...(start === undefined ? {} : { start }) };
    } catch (error) {
      const why = `the worktree of ${name} could not be recreated: ${messageOf(error)}`;
      // The session waits for GitHub with the attempt: a fresh start would throw its work away.
      if (cannotReachGitHub(why)) throw new Error(why);
      return { kind: 'fresh', fallback: why };
    }
  };

  /**
   * The limits `ref` runs with, and whether the driver could resume its session: a claude step
   * whose worktree manager recreates worktrees, so a turn overrun is retryable.
   */
  const limitsOf = (ref: AttemptRef): AttemptLimits => {
    const given = limits(ref);
    if (!brews(ref) || worktrees.length === 0) return given;
    // A Brewery order's checkouts are made again by every repository's manager.
    if (inCheckouts(log.state(), ref.batchId)) {
      const all = worktrees.every(({ manager }) => manager.checkout !== undefined);
      return all ? { ...given, resumable: true } : given;
    }
    const { manager } = repositoryOf(log.state(), ref.batchId, worktrees);
    return manager.recreate === undefined ? given : { ...given, resumable: true };
  };

  /**
   * Records the start of an action attempt, which the driver runs itself through its effects: no
   * lease, since no process runs it and the holder of the batch's lease applies the effects, and
   * no worktree, since the push reads the task tree in the clone. Without
   * actions to run it, the attempt is blocked on its environment at once.
   */
  const startAction = (ref: AttemptRef, action: RecipeAction): boolean => {
    if (!recordStart({ type: 'step.started', ...ref, at: clock().toISOString() })) return false;
    // A gate does nothing but let the batch wait for a person's approve.
    if (action === 'gate') {
      issue({ kind: 'finish', ...ref, ending: { kind: 'succeeded', output: { ...GATE_OUTPUT } } });
      return true;
    }
    if (actions === undefined) {
      const summary = `the driver has no code host to run the ${action} action of step ${ref.stepId} on`;
      issue({
        kind: 'finish',
        ...ref,
        ending: { kind: 'blocked', blockerKind: 'environment', summary },
      });
    }
    return true;
  };

  /**
   * What a stocktake batch's first attempt records: the repository its order names, the
   * tip of that repository's base, the Stocktaker steps it runs and the last stocktake of the
   * repository to recheck, so every attempt reads one commit and rechecks the same findings; or the
   * one line that stops the batch. Never reads the order or the last stocktake again once recorded.
   */
  const stockOf = async (
    ref: AttemptRef,
    source: StocktakeSource,
    { name, steps }: NonNullable<Recipe['stocktakes']>,
  ): Promise<StocktakeRecorded | { reason: string }> => {
    const recorded = recordedStocktake(log.state(), ref.batchId, name);
    if (recorded !== undefined) return recorded;
    const order = readStocktakeOrder(
      await source.orderText(ref.batchId),
      worktrees.map(({ repo }) => repo),
      steps.map(({ step }) => step),
    );
    if (order.kind === 'refused') return { reason: order.reason };
    const own = worktrees.filter(({ repo }) => repo === order.repo);
    const tips = await Promise.all(
      own.map(async ({ manager, base }) => {
        await manager.fetch?.();
        return manager.baseTip?.(base);
      }),
    );
    // After the fetch, so the clone holds the commit the last stocktake read.
    let ran: readonly string[] = [];
    const earlier = await earlierStocktake(
      source,
      order.repo,
      async (prefix) => own[0]?.manager.resolveCommit?.(prefix),
      name,
      (last) => {
        ran = last;
      },
    );
    const stock = StocktakeRecorded.parse({
      repo: order.repo,
      commit: tips[0],
      steps: steps
        .filter(({ step }) => order.lenses.includes(step))
        .map((each) => (ran.includes(each.step) ? each : { ...each, inFull: true })),
      earlier,
    });
    ledger.record(recordedKey(ref.batchId, name), stock);
    return stock;
  };

  /**
   * Whether the attempt `ref` ended before it started: a stocktake batch's order cannot be taken,
   * which fails it for good with one line, or a child of a parallel group is left out, which skips
   * it: a Stocktaker step the order leaves out, or one whose `when` is false.
   */
  const endsUnrun = async (batch: Batch, ref: AttemptRef, key: string): Promise<boolean> => {
    const recipe = recipeWith(log.state(), recipes, ref);
    const bare = () => ({ type: 'step.started', ...ref, at: clock().toISOString() }) as const;
    const grouped = recipe?.group(ref.stepId);
    let when: string | undefined;
    if (recipe?.stocktakes !== undefined) {
      if (stocktake === undefined) {
        throw new Error(
          `the driver has no source for the order of the stocktake batch ${ref.batchId}`,
        );
      }
      const stock = await stockOf(ref, stocktake, recipe.stocktakes);
      if ('reason' in stock) {
        endUnrun(ref, key, bare(), { kind: 'failed', retryable: false, reason: stock.reason });
        return true;
      }
      const left = !stock.steps.some(({ step }) => step === ref.stepId);
      if (grouped === STOCKTAKING_GROUP && left) when = 'lenses';
    }
    if (grouped !== undefined) when ??= recipe?.skip(batch, ref.stepId);
    if (when === undefined) return false;
    const { batchId, stepId } = ref;
    issue({ kind: 'record', event: { type: 'step.skipped', batchId, stepId, when } });
    const summary =
      when === 'lenses'
        ? 'the order leaves this lens out'
        : 'the threat model reaches no attack class of this hunter';
    const output = { status: 'done', summary, assumptions: [], findings: [] };
    endUnrun(ref, key, bare(), { kind: 'succeeded', output });
    return true;
  };

  /**
   * Whether attempt `ref` of a claimed pull request ended before it started, as the pull request's
   * proof says: a proven Dependabot bump skips the guest recipe's Taster, which no Taster reads,
   * and any other pull request skips its system run. A skipped step ends with nothing to say. A
   * person may brew a claimed batch with another recipe, whose steps still run. A read that fails
   * throws, as the head check's does.
   */
  const bumpSkips = async (batch: Batch, ref: AttemptRef, key: string): Promise<boolean> => {
    const system = runsSystem?.(ref) === true;
    if (bumpCheck === undefined || !(system || brews(ref))) return false;
    if (attemptRecipeOf(log.state(), ref) !== PULL_REQUEST_RECIPE) return false;
    let bump: boolean;
    try {
      bump = await bumpCheck(batch);
    } catch (error) {
      throw new Error(
        `the pull request could not be checked for a Dependabot bump: ${messageOf(error)}`,
      );
    }
    if (bump === system) return false;
    const { batchId, stepId } = ref;
    const when = system ? 'not a Dependabot bump' : 'dependabot';
    issue({ kind: 'record', event: { type: 'step.skipped', batchId, stepId, when } });
    const bare = { type: 'step.started', ...ref, at: clock().toISOString() } as const;
    const output = system
      ? null
      : {
          status: 'done',
          summary: 'a Dependabot bump, which no Taster reads',
          assumptions: [],
          verdict: 'approve',
          findings: [],
        };
    endUnrun(ref, key, bare, { kind: 'succeeded', output });
    return true;
  };

  /**
   * Ends attempt `ref` before it starts: its step is recorded as skipped, and it succeeds with a
   * done out doc that says `summary`. Returns true, for the check that skips it.
   */
  const endSkipped = (
    ref: AttemptRef,
    key: string,
    skipped: { when: string; note: string },
    summary: string,
  ): true => {
    const { batchId, stepId } = ref;
    issue({ kind: 'record', event: { type: 'step.skipped', batchId, stepId, ...skipped } });
    const bare = { type: 'step.started', ...ref, at: clock().toISOString() } as const;
    const output = { status: 'done', summary, assumptions: [] };
    endUnrun(ref, key, bare, { kind: 'succeeded', output });
    return true;
  };

  /**
   * Whether attempt `ref` of the documentation step ended before it started: nothing it documents
   * changed, or the repository has no docs part. A read that fails throws, as `bumpSkips`' does.
   */
  const docsSkips = async (ref: AttemptRef, key: string): Promise<boolean> => {
    const skip = await docsSkip?.(ref);
    if (skip === undefined) return false;
    const { when } = skip;
    const note = skip.note === undefined ? when : `${when}, ${skip.note}`;
    return endSkipped(ref, key, { when, note }, `the documentation step was skipped: ${when}`);
  };

  /** Whether attempt `ref` of a Hop scout ended before it started, so no session looks anything up. */
  const scoutSkips = (ref: AttemptRef, key: string): boolean => {
    const why = scoutSkip?.(ref);
    if (why === undefined) return false;
    return endSkipped(ref, key, { when: why, note: why }, `nothing was looked up: ${why}`);
  };

  /**
   * The live one of `leases` that another attempt of `ref`'s step holds, if any: one Stuck abandoned,
   * whose stopped run has not ended. `ref` starts once that lease is released or expired, which
   * the heartbeat no longer renews, and never beside it (I2). The wait lasts one lease at
   * most, and `ref`'s deadline runs through it: a step whose deadline is shorter than what is left
   * of that lease goes Stuck with its deadline passed before `ref` started. That is intended: the
   * step could not start in time. A deadline that passed while no driver ran is no such case: the
   * driver moves it on when it first takes the batch.
   */
  const stepLease = (leases: readonly AttemptLease[], ref: AttemptRef): AttemptLease | undefined =>
    leases.find(
      ({ ref: other, owner: holder }) =>
        other.batchId === ref.batchId &&
        other.stepId === ref.stepId &&
        // Or `ref` itself, which a driver that lost the batch to a takeover is starting.
        (other.attempt !== ref.attempt || holder !== owner),
    );
  // The attempts it said wait for a lease, by key: each is said once, not on every pass.
  // A key goes when its attempt starts; one whose batch went Stuck or ended first stays, one key
  // per retried attempt that never started, for the driver's life.
  const saidWaiting = new Set<string>();

  /** The end of an attempt whose runner broke, not the attempt: blocked on its environment. */
  const brokenEnd = (ref: AttemptRef, error: unknown) => {
    const summary = rejectionSummary(error, commitsOf(ref.batchId));
    const ending = { kind: 'blocked', blockerKind: 'environment', summary } as const;
    return { ref, end: { ending }, rejected: { error } };
  };

  /**
   * Whether the attempt `ref` reads the text of a claimed issue: a brewer reads it, an action its
   * title, a check step nothing, and a Brewery order has no claimed issue.
   */
  const readsIssue = (batch: Batch, ref: AttemptRef): boolean =>
    batch.repo !== undefined && (brews(ref) || actionOf(log.state(), recipes, ref) !== undefined);

  /**
   * Whether the attempt `ref` of a claimed order waits for the engineer instead of starting: its
   * issue changed since its approval, so it goes Stuck with the question. A read that
   * fails throws, so the batch is set aside for the drive and checked again at the next tick, with
   * no attempt spent, and marked after an hour.
   */
  const changedOrder = async (batch: Batch, ref: AttemptRef): Promise<boolean> => {
    if (orderCheck === undefined || !readsIssue(batch, ref)) return false;
    let changes: Awaited<ReturnType<OrderCheck>>;
    try {
      changes = await orderCheck(batch);
    } catch (error) {
      throw new Error(
        `the order could not be checked for changes since its approval: ${messageOf(error)}`,
      );
    }
    if (changes === undefined) return false;
    issueHolding(batch.id, { kind: 'order_changed', ...ref, ...changes });
    return true;
  };

  /**
   * Whether the attempt `ref` of a batch that claimed a pull request waits for a person instead of
   * starting: the head moved since it was approved, so the batch goes Stuck and no attempt reads
   * it. A read that fails throws, as the order check's does: no attempt is spent, and the head is
   * read again at the next tick.
   */
  const movedHead = async (batch: Batch, ref: AttemptRef): Promise<boolean> => {
    if (headCheck === undefined) return false;
    let moved: Awaited<ReturnType<PullRequestHeadCheck>>;
    try {
      moved = await headCheck(batch);
    } catch (error) {
      throw new Error(
        `the head of the pull request could not be checked since its approval: ${messageOf(error)}`,
      );
    }
    if (moved === undefined) return false;
    issueHolding(batch.id, { kind: 'head_moved', ...ref, ...moved });
    return true;
  };

  /**
   * Whether the attempt `ref` of a claimed order waits for the engineer instead of starting: the
   * scan of the parts of its issue not yet checked at their last change found what looks like a
   * secret, or the sanitizer changed text aimed at an AI agent and Foedrum edited it (or GitHub
   * refused), so it goes Stuck on `sanitize`; what passes is recorded, as `continue` records what
   * Foedrum edited. A scan that fails throws, as the order check does, so no attempt is
   * spent and the scan runs again at the next tick.
   */
  const secretInOrder = async (batch: Batch, ref: AttemptRef): Promise<boolean> => {
    const { repo, issue } = batch;
    if (orderSecrets === undefined || repo === undefined || !readsIssue(batch, ref)) return false;
    let scan: Awaited<ReturnType<OrderSecretGate>>;
    // The parts that need no edit: they pass at the stop whatever GitHub does with the others.
    let passed: CheckedPart[] = [];
    // The sanitizer may run for minutes, longer than a lease: the leases are renewed as often as an
    // effect's deadline while the gate runs, and the gate is aborted when they cannot be renewed
    // or this driver lost the batch.
    const gating = new AbortController();
    heartbeat();
    const beating = setInterval(() => {
      try {
        heartbeat();
      } catch (error) {
        gating.abort(error);
      }
      if (!held.has(batch.id)) gating.abort();
    }, deadlineMs);
    try {
      scan = await orderSecrets(
        batch,
        checkedPartsOf(log.state(), repo, issue),
        gating.signal,
        // The stop first, with what the text was: a driver that ends before the edits are done
        // still shows it, and `continue` then checks the edited parts again.
        (cleaned, more, unedited) => {
          passed = unedited;
          const cleaning = { parts: cleaned.map(cleanedShown), more, checked: unedited };
          if (!issueHolding(batch.id, { kind: 'sanitize', ...ref, found: [], more: 0, cleaning })) {
            throw new Error('the stop on the text about to be edited could not be recorded');
          }
        },
      );
    } catch (error) {
      throw new Error(`the order could not be scanned for secrets: ${messageOf(error)}`);
    } finally {
      clearInterval(beating);
    }
    if (scan.kind === 'found') {
      issueHolding(batch.id, { kind: 'sanitize', ...ref, found: scan.found, more: scan.more });
      return true;
    }
    if (scan.kind === 'cleaned' || scan.kind === 'refused') {
      const cleaning =
        scan.kind === 'cleaned'
          ? { parts: scan.cleaned.map(cleanedShown), more: scan.more, checked: scan.checked }
          : { parts: scan.refused.map(cleanedShown), more: scan.more, checked: passed };
      issueHolding(batch.id, { kind: 'sanitize', ...ref, found: [], more: 0, cleaning });
      return true;
    }
    if (scan.checked.length > 0) {
      const event = { type: 'order.checked', batchId: batch.id, parts: scan.checked } as const;
      issueHolding(batch.id, { kind: 'record', event });
    }
    return false;
  };

  /**
   * Whether the prove attempt `ref` waits for the engineer instead of starting: the issue of its
   * source, a claimed order's, changed since the later of the source's approval and the proof's own.
   * It reads the title, the body and the comments its source heard, as a brewer would.
   * A Brewery source is never checked. A read that fails throws, as `changedOrder`'s does.
   */
  const changedProof = async (batch: Batch, ref: AttemptRef): Promise<boolean> => {
    const state = log.state();
    const attempt = attemptOf(state, ref);
    const proof = attempt?.proof;
    if (orderCheck === undefined || proof === undefined) return false;
    const source = state.batches.get(proof.source.batch);
    if (source?.repo === undefined) return false;
    const from = {
      batchId: source.id,
      stepId: proof.source.step,
      attempt: proof.source.attempt,
    };
    const reads = {
      heardUpTo: heardUpTo(commentsReadBy(source, from), source.repo, source.issue),
      heardBefore: commentsReadBefore(source, from),
      approvedUpTo: attempt?.proofApproved?.upTo,
    };
    let changes: Awaited<ReturnType<OrderCheck>>;
    try {
      changes = await orderCheck(source, undefined, reads);
    } catch (error) {
      throw new Error(
        `the source of a proof could not be checked for changes since its approval: ${messageOf(error)}`,
      );
    }
    if (changes === undefined) return false;
    issueHolding(batch.id, {
      kind: 'proof_changed',
      ...ref,
      repo: source.repo,
      issue: source.issue,
      ...changes,
    });
    return true;
  };

  // The batches it took with an attempt scheduled and not started: it moved that deadline on, or
  // started the attempt.
  const taken = new Set<string>();
  // The batches whose take threw in the current tick: they keep their old deadline, so neither the
  // supervisor expires them nor the drive starts them before the next take.
  let untaken = new Set<string>();
  // The batches whose order waited for a slot when the drive last read them, taken again when it
  // does not.
  const slotWaited = new Set<string>();

  /** Moves the deadline of `batch`'s scheduled attempt on, when it has one and this driver takes it. */
  const take = (batch: Batch): void => {
    const scheduled = [...batch.steps.values()].some(
      (step) => runningAttempt(step)?.phase === 'scheduled',
    );
    if (!scheduled || !claim(batch.id)) return;
    issue({ kind: 'take', batchId: batch.id, delayMs: waits.delayMs(batch.id, clock()) });
    taken.add(batch.id);
  };

  /** Starts the scheduled attempts of `batch` that may start; whether any step of it moved. */
  const driveBatch = async (
    batch: Batch,
    leases: readonly AttemptLease[],
    refused: Set<string>,
  ): Promise<boolean> => {
    let moved = false;
    // A paused batch starts nothing until it continues.
    if (batch.lane.kind !== 'brewing' || pauseOf(log.state(), batch) !== undefined) return moved;
    // A continued order that finds the open orders at the limit starts nothing until a slot frees;
    // the tick that finds its slot free takes it again first, for a new deadline.
    if (waitsForOpenSlot(log.state(), batch, openOrders())) {
      slotWaited.add(batch.id);
      return moved;
    }
    // A slot that came in the middle of this drive: it takes the batch again before it starts, as
    // the tick does, so the attempt does not start with the deadline it had before it waited.
    if (slotWaited.has(batch.id)) {
      take(batch);
      slotWaited.delete(batch.id);
    }
    if (untaken.has(batch.id)) return moved;
    // A cleanup reads its claims once and then acts: a new attempt's branch and folder in its scope
    // would be removed as stale. The drive after the cleanup starts it.
    if (batch.id === cleaningNow) return moved;
    for (const [stepId, step] of batch.steps) {
      const latest = runningAttempt(step);
      if (latest?.phase !== 'scheduled') continue;
      // Another driver's batch, or one this driver does not take, is not its to start.
      if (!claim(batch.id)) continue;
      taken.add(batch.id);
      const ref = { batchId: batch.id, stepId, attempt: latest.attempt };
      const key = attemptKey.encode(ref);
      if (refused.has(key)) continue;
      // Not before its wait for GitHub is over, and nothing is read for it until then.
      if (waits.delayMs(batch.id, clock()) > 0) continue;
      // Under the Brewery's cap, a check waits while the slots are full or taken by the checks
      // that wait before it; a brewer step or an action never waits for it.
      const capped = slots?.isCheck(batch, stepId) === true ? slots : undefined;
      if (capped !== undefined && waitsForSlot(log.state(), capped, ref, starts)) continue;
      const lease = stepLease(leases, ref);
      if (lease !== undefined) {
        if (!saidWaiting.has(key)) {
          saidWaiting.add(key);
          const { expiresAt } = lease;
          report({ kind: 'waiting_for_lease', ref, waitsFor: lease.ref, expiresAt });
        }
        continue;
      }
      saidWaiting.delete(key);
      moved = true;
      // The fix round's pull request ended while this attempt waited: it never starts, and decide
      // sends the batch on to the action.
      if (fixRoundEnded(batch) && actionOf(log.state(), recipes, ref) !== 'openPullRequest') {
        const started = { type: 'step.started', ...ref, at: clock().toISOString() } as const;
        if (
          !recordStart(started) ||
          !issue({ kind: 'finish', ...ref, ending: { kind: 'cancelled' } })
        ) {
          refused.add(key);
        }
        continue;
      }
      // No attempt of a claimed order reads its issue once it changed since its approval.
      // Nor does an attempt read it while it holds what looks like a secret. Nor does any attempt
      // of a claimed pull request start once its head moved.
      if (
        (await movedHead(batch, ref)) ||
        (await changedOrder(batch, ref)) ||
        (await changedProof(batch, ref)) ||
        (await secretInOrder(batch, ref))
      ) {
        // Stuck now: the rest of its steps wait for the answer, and read nothing more.
        if (log.state().batches.get(batch.id)?.lane.kind !== 'brewing') break;
        refused.add(key);
        continue;
      }
      // A stocktake's order is read at its first attempt, and a Stocktaker it leaves out, or one
      // whose `when` is false, never runs.
      if (await endsUnrun(batch, ref, key)) {
        if (log.state().batches.get(batch.id)?.lane.kind !== 'brewing') break;
        continue;
      }
      // A proven Dependabot bump's Tasters never run.
      if (await bumpSkips(batch, ref, key)) {
        if (log.state().batches.get(batch.id)?.lane.kind !== 'brewing') break;
        continue;
      }
      // A documentation step with nothing to document never runs, nor a Hop scout with nothing to
      // look up or no web to look it up on.
      if ((await docsSkips(ref, key)) || scoutSkips(ref, key)) {
        if (log.state().batches.get(batch.id)?.lane.kind !== 'brewing') break;
        continue;
      }
      // A person runs an interactive step's session, in a driver that opens one.
      if (!sessions && interactiveOf(log.state(), recipes, ref)) {
        // A refusal (the attempt moved on meanwhile) is not asked again this drive.
        if (!issue({ kind: 'await_session', ...ref })) refused.add(key);
        continue;
      }
      const action = actionOf(log.state(), recipes, ref);
      if (action !== undefined) {
        if (!startAction(ref, action)) refused.add(key);
        continue;
      }
      // Its deadline counts from its start, not from when it was scheduled.
      if (capped !== undefined && !slotted.has(key)) {
        if (!issue({ kind: 'check_slot', ...ref })) {
          refused.add(key);
          continue;
        }
        slotted.add(key);
      }
      let run: RunningAttempt;
      try {
        if (!(await startAttempt(ref, key))) {
          refused.add(key);
          noteReach(ref);
          continue;
        }
        // A brewer's preparation reads GitHub too; any other step has all it needs of it now.
        if (brews(ref)) waits.tried(batch.id, key);
        else waits.over(batch.id);
        run = runner.start({ ref, limits: limitsOf(ref) });
      } catch (error) {
        // One that has not started is the batch's failure, tried again next drive.
        if (attemptOf(log.state(), ref)?.phase !== 'started') throw error;
        // Recorded as started, with no run: it ends at the step boundary as a run that rejects
        // does, rather than waiting a lease to be lost and retried the same way.
        ended.push(brokenEnd(ref, error));
        continue;
      }
      runs.set(key, { ref, run });
      startedHere.add(key);
      run.ended
        .then((end) => concluded(ref, end))
        .then(
          (end) => ended.push({ ref, end }),
          // Its process, which may still run, is stopped before its lease goes.
          // Neither can throw, so the end always reaches the step boundary and nothing is left floating.
          (error: unknown) => {
            ended.push(brokenEnd(ref, error));
            try {
              run.stop();
            } catch {}
          },
        );
    }
    return moved;
  };

  const driveNow = async (): Promise<void> => {
    // A start the guard refuses is tried once per drive: the attempt's deadline covers it.
    const refused = new Set<string>();
    // A batch that threw is left for the rest of this drive and never counts as moved, so a drive
    // ends, and says it once; the next tick's tries it again.
    const setAside = new Set<string>();
    const failed = (batchId: string, error: unknown): void => {
      setAside.add(batchId);
      if (!itsOwn(batchId)) return;
      // A batch that waits for GitHub and cannot read it before its next start waits again: no
      // failed reading, which would make it Stuck.
      const reason = messageOf(error);
      if (waits.has(batchId) && cannotReachGitHub(reason)) waitForGitHub(batchId, reason);
      else sayFailure({ kind: 'batch_failed', batchId, pass: 'drive', error });
    };
    // A cleanup that threw is tried again at the next drive, never twice in one.
    cleanFailed.clear();
    for (;;) {
      let moved = false;
      // Once per pass: a run that ended in the pass before let its lease go.
      const leases = store.currentLeases(clock()).flatMap(({ attemptKey: key, ...lease }) => {
        const ref = attemptKey.decode(key);
        return ref === undefined ? [] : [{ ref, ...lease }];
      });
      for (const batch of log.state().batches.values()) {
        if (setAside.has(batch.id)) continue;
        const began = clock().getTime();
        try {
          if (await driveBatch(batch, leases, refused)) moved = true;
        } catch (error) {
          failed(batch.id, error);
        }
        drove(batch.id, clock().getTime() - began);
      }
      // Let the runs that ended settle their promises.
      await new Promise((resolve) => setImmediate(resolve));
      const endsDone = timing('drive ends');
      // One end at a time off the queue, so none is dropped when the handling of another throws.
      for (let next = ended.shift(); next !== undefined; next = ended.shift()) {
        const { ref, end, rejected } = next;
        const key = attemptKey.encode(ref);
        runs.delete(key);
        // The step boundary: an attempt that ended is recorded, also in a batch another driver
        // took meanwhile, and lets its lease go, also when Stuck abandoned it and its finish is
        // refused (I2). An end whose reading or record throws keeps its lease until it expires, and
        // the supervisor loses the attempt; a throw from the read after it is reported the same way.
        // Either way the other ends of the pass go on.
        const paused = stoppedByPause.delete(key);
        let command: EngineCommand | undefined;
        try {
          const read = await tipOf(ref, end);
          command = finishOf(ref, read.end, paused, read.tip);
          if (!issue(command, (tx) => tx.releaseLease(key))) releaseAttempt(key);
          noteReach(ref);
          // An attempt of an ended batch held its worktree until now.
          if (cleaners.length > 0 && batchIsOver(log.state(), ref.batchId)) {
            toClean.add(ref.batchId);
          }
        } catch (error) {
          // Said each time, unlike a pass's: each end is its own, and comes once.
          report(
            command === undefined
              ? { kind: 'batch_failed', batchId: ref.batchId, pass: 'drive', error }
              : { kind: 'command_failed', command, error },
          );
        }
        if (rejected !== undefined) report({ kind: 'run_failed', ref, error: rejected.error });
        moved = true;
      }
      endsDone();
      noteEnded();
      if (cleanedLeased.size > 0) {
        const leased = leasedBatches();
        for (const batchId of [...cleanedLeased]) {
          // Not while its cleanup runs: the run would end it with its own.
          if (leased.has(batchId) || batchId === cleaningNow) continue;
          cleanedLeased.delete(batchId);
          toClean.add(batchId);
        }
      }
      startCleaning();
      if (!moved) {
        // A batch the drive no longer reads has not recovered: its line goes unsaid.
        passDone('drive', (batchId) => {
          const state = log.state();
          const batch = state.batches.get(batchId);
          return (
            batch?.lane.kind === 'brewing' && pauseOf(state, batch) === undefined && itsOwn(batchId)
          );
        });
        return;
      }
    }
  };

  // One drive at a time, whoever starts it (a tick or a direct call): two would make an attempt's
  // worktree twice and share the runs and ends they keep.
  let driving: Promise<unknown> = Promise.resolve();
  const drive = (): Promise<void> => {
    const next = driving.then(driveNow);
    driving = next.catch(() => {});
    return next;
  };

  /** The effects of `batchId` due and not in the ledger, its actions' after the others, with their target. */
  const pending = (
    state: State,
    batchId: string,
    // Takes a source that could not be read, whose others' effects are then due.
    unread?: (error: UnreadSources) => void,
  ): { key: EffectKey; target: EffectTarget }[] => {
    const read = (source: DriverEffects): readonly EffectKey[] => {
      try {
        return source.due(state, batchId);
      } catch (error) {
        if (unread === undefined || !(error instanceof UnreadSources)) throw error;
        unread(error);
        return error.readable;
      }
    };
    const due = [
      ...(effects === undefined
        ? []
        : read(effects).map((key) => ({ key, target: effects.target }))),
      ...(actions === undefined
        ? []
        : runningActions(state, recipes, batchId).flatMap((ref) =>
            actions.due(state, ref).map((key) => ({ key, target: actions.target })),
          )),
    ];
    return due.filter(({ key }) => store.findEffect(key) === undefined);
  };

  /**
   * Ends the running action attempts of `batchId` whose effects are all in the ledger: the step
   * boundary, under the batch's lease. A driver killed after the last effect and before the end
   * leaves it to the next pass of whichever driver holds the batch.
   */
  const finishActions = (batchId: string): void => {
    if (actions === undefined) return;
    const state = log.state();
    for (const ref of runningActions(state, recipes, batchId)) {
      if (actions.due(state, ref).some((key) => store.findEffect(key) === undefined)) continue;
      if (!claim(batchId)) return;
      issue({ kind: 'finish', ...ref, ending: actions.ending(state, ref) });
    }
  };

  /**
   * Records what the effects of `batchId` call for once every one is in the ledger, under the
   * batch's lease. A driver killed before it leaves them to the next pass.
   */
  const recordAfter = (batchId: string, read?: PendingRead): void => {
    const state = log.state();
    if (effects?.recorded === undefined) return;
    // What the pass found pending in this state, unless ending its actions recorded more.
    const due = read?.state === state ? read.found : pending(state, batchId);
    if (due.length > 0) return;
    const events = effects.recorded(state, batchId);
    if (events.length === 0 || !claim(batchId)) return;
    for (const event of events) issue({ kind: 'record', event });
  };

  const ledger: Ledger = {
    find: (key) => store.findEffect(key),
    record: (key, result) => {
      const event = { type: 'effect.applied', key: effectKey.encode(key), result } as const;
      const decision = log.issue({ kind: 'record', event }, clock());
      if (decision.kind === 'refused') {
        throw new Error(`The ledger refused ${event.key}: ${decision.reason}`);
      }
    },
  };

  /** Runs `work` until `deadlineMs`, then aborts its signal and rejects, whether it stops or not. */
  const withinDeadline = async <T>(
    key: EffectKey,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(
          `The effect ${effectKey.encode(key)} took longer than its deadline of ${deadlineMs} ms`,
        );
        controller.abort(error);
        reject(error);
      }, deadlineMs);
    });
    const working = work(controller.signal);
    // What it does after the deadline is no longer awaited: never an unhandled rejection.
    working.catch(() => {});
    try {
      return await Promise.race([working, late]);
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Whether `batchId` was taken over from a driver whose lease has not run out: an effect it began
   * under that lease may still be applied, and ends before it does.
   */
  const awaitsTakeover = (batchId: string): boolean => {
    const until = log.state().batches.get(batchId)?.takeover?.until;
    return until !== undefined && Date.parse(until) > clock().getTime();
  };

  /**
   * Holds the deadline of each running action attempt of `batchId` that does not have it held as
   * `waiting` says, or gives it back.
   */
  const holdDeadlines = (batchId: string, waiting: boolean): void => {
    const state = log.state();
    for (const ref of runningActions(state, recipes, batchId)) {
      if (deadlineHeld(attemptOf(state, ref)) !== waiting && claim(batchId)) {
        issue({ kind: 'evaluation_wait', ...ref, waiting });
      }
    }
  };

  // Each effect under its batch's lease, renewed before it: two drivers never apply one at once,
  // and passes of this driver run one after another. False when an effect failed.
  const applyBatch = async (batchId: string): Promise<boolean> => {
    // The next effect due from the state as the one before it left it: an effect may change
    // what follows, as an empty push leaves no pull request to open. A key is tried once a pass.
    const tried = new Set<string>();
    // A source that could not be read: the others' effects are applied, and the pass fails at its
    // end, before anything reads "nothing pending" as all done.
    const latest: { unread?: UnreadSources; read?: PendingRead } = {};
    for (;;) {
      delete latest.unread;
      const state = log.state();
      const found = pending(state, batchId, (error) => {
        latest.unread = error;
      });
      latest.read = { state, found };
      const wait = evaluationWaits.get(batchId);
      if (wait !== undefined && !found.some(({ key }) => effectKey.encode(key) === wait.key)) {
        evaluationWaits.delete(batchId);
      }
      // Read from the ledger, so a driver killed after the wait's effect gives the time back too.
      if (!found.some(({ key }) => isWaitKey(key))) holdDeadlines(batchId, false);
      const next = found.find(({ key }) => !tried.has(effectKey.encode(key)));
      if (next === undefined) break;
      const { key, target } = next;
      tried.add(effectKey.encode(key));
      heartbeat();
      if (!claim(batchId) || awaitsTakeover(batchId)) return true;
      doing({ kind: 'effect', key });
      try {
        await withinDeadline(key, (signal) => applyEffect(ledger, key, target, signal));
      } catch (error) {
        if (error instanceof AwaitsEvaluation) {
          holdDeadlines(batchId, true);
          const waited = effectKey.encode(key);
          if (evaluationWaits.get(batchId)?.key !== waited) {
            evaluationWaits.set(batchId, { key: waited, issue: error.issue });
            report({ kind: 'waiting_for_evaluation', batchId, issue: error.issue });
          }
        } else {
          if (error instanceof EvaluationOver) {
            evaluationWaits.delete(batchId);
            holdDeadlines(batchId, false);
          }
          noteFailing(batchId, 'effects', error, false);
          if (failureLines.failed('effect', effectKey.encode(key), rejectionText(error))) {
            report({ kind: 'effect_failed', key, error });
          }
        }
        if (latest.unread !== undefined) throw latest.unread;
        return false;
      }
    }
    if (latest.unread !== undefined) throw latest.unread;
    finishActions(batchId);
    recordAfter(batchId, latest.read);
    return true;
  };

  /**
   * The passes of one tick: the batches whose effects failed in its first pass, before
   * the drive, which wait for the next tick rather than its second pass, and whether this pass is
   * the first, after which no batch is said to have recovered.
   */
  interface TickPasses {
    setAside: Set<string>;
    first: boolean;
  }
  const applyPass = async (passes?: TickPasses): Promise<void> => {
    if (effects === undefined && actions === undefined) return;
    const state = log.state();
    for (const batch of state.batches.values()) {
      if (passes?.setAside.has(batch.id)) continue;
      const effectsDone = timing('effects', batch.id);
      // Whatever the pass over one batch throws is reported and left: the others go on.
      try {
        if (!(await applyBatch(batch.id))) passes?.setAside.add(batch.id);
      } catch (error) {
        passes?.setAside.add(batch.id);
        if (itsOwn(batch.id)) {
          sayFailure({ kind: 'batch_effects_failed', batchId: batch.id, error });
        }
      } finally {
        effectsDone();
      }
    }
    if (passes?.first === true) return;
    passDone('effects', itsOwn);
    failureLines.passed('effect');
  };
  let pass: Promise<unknown> = Promise.resolve();
  const applyEffects = (passes?: TickPasses): Promise<void> => {
    const next = pass.then(() => applyPass(passes));
    pass = next.catch(() => {});
    return next;
  };

  /**
   * Whether `ref`'s batch was taken from this driver to resume `ref`'s step, by an owner that holds
   * it still: the fold keeps the latest takeover after that owner let the batch go.
   */
  const resumedElsewhere = (state: State, ref: AttemptRef): boolean => {
    const takeover = state.batches.get(ref.batchId)?.takeover;
    if (held.has(ref.batchId) || takeover?.from !== owner || takeover.resumes !== ref.stepId) {
      return false;
    }
    const holder = store.batchLeases(clock()).find((lease) => lease.batchId === ref.batchId);
    return holder?.owner === takeover.to;
  };

  /**
   * Whether `batchId` has no effect due. One that cannot be read has not finished, so it stays held
   * and the others are let go; the pass over its effects says why.
   */
  const noneDue = (state: State, batchId: string): boolean => {
    try {
      return pending(state, batchId).length === 0;
    } catch {
      return false;
    }
  };

  /**
   * Writes a mark under the batch's lease, so one driver writes it; a throw stops no other. It does
   * not hold the batch: a free one's lease lapses, so a mark never changes who may drive it.
   */
  const writeMark = (batchId: string, command: EngineCommand): boolean => {
    try {
      return mayHold(batchId) && issueHolding(batchId, command);
    } catch (error) {
      if (failureLines.failed('mark', batchId, rejectionText(error))) {
        report({ kind: 'command_failed', command, error });
      }
      return false;
    }
  };

  /**
   * The end of a tick's passes: a batch that has failed for an hour is marked, Stuck when it brews
   * and its reading failed, and one that carries a mark and went clean recovers. Stuck
   * on failing keeps its mark until a person moves it: Stuck reads too little to call that clean.
   */
  const settleFailing = (): void => {
    const state = log.state();
    const over = failing.settle(
      (batchId) => state.batches.get(batchId)?.failing !== undefined,
      clock(),
    );
    for (const { batchId, pass, summary, since, reading } of over) {
      const batch = state.batches.get(batchId);
      if (batch?.failing !== undefined && (!reading || failingStep(batch) === undefined)) continue;
      const command = { kind: 'mark_failing', batchId, pass, summary, since, reading } as const;
      if (writeMark(batchId, command)) failing.marked(batchId);
    }
    for (const { id: batchId, lane, failing: mark } of state.batches.values()) {
      if (mark === undefined || failing.has(batchId)) continue;
      // A takeover's wait tried none of its effects, so it says nothing of them.
      if (stuckOnFailing(lane) || awaitsTakeover(batchId)) continue;
      writeMark(batchId, { kind: 'record', event: { type: 'batch.recovered', batchId } });
    }
    failureLines.passed('mark');
  };

  /**
   * The first time it takes a batch with an attempt scheduled and not started, moves that attempt's
   * deadline on, as if just scheduled: it was set when the attempt was scheduled, and may have run
   * out while no driver ran, so the supervisor would make the batch Stuck for a step that never had
   * the chance to start. A batch it does not take, and another driver's, keep theirs. A
   * throw for one batch is reported as the supervisor's pass reports it, and the other batches go
   * on; that batch is tried again at the next take, as it is taken only once its command
   * is recorded, and neither expires nor starts in this tick, as its deadline is still the old one.
   */
  const takeBatches = (): void => {
    untaken = new Set();
    for (const batch of log.state().batches.values()) {
      if (batch.lane.kind !== 'brewing') continue;
      // A batch whose order waited for a slot is taken again once the slot comes, before the
      // supervisor, which holds its deadline only while it waits.
      const freed = slotWaited.has(batch.id) && !waitsForOpenSlot(log.state(), batch, openOrders());
      if (freed) slotWaited.delete(batch.id);
      else if (taken.has(batch.id)) continue;
      try {
        take(batch);
      } catch (error) {
        untaken.add(batch.id);
        sayFailure({ kind: 'batch_failed', batchId: batch.id, pass: 'supervisor', error });
      }
    }
  };

  const tick = async (): Promise<void> => {
    ticking = true;
    serveHeld = undefined;
    testRunsHeld = undefined;
    try {
      await tickOnce();
    } finally {
      ticking = false;
    }
  };

  const tickOnce = async (): Promise<void> => {
    const now = clock();
    heartbeat();
    others = new Set(
      store
        .batchLeases(now)
        .filter((lease) => lease.owner !== owner)
        .map((lease) => lease.batchId),
    );
    // Before the supervisor, which expires the deadline a step could not start under.
    takeBatches();
    await supervisor.tick();
    passDone('supervisor', (batchId) => !others.has(batchId));
    failureLines.passed('command');
    // Stops the processes of attempts that Stuck abandoned, whose batch ended, or that the log
    // shows finished while this runner still runs them: another driver lost them. Also the run of
    // a step whose batch was taken from this driver to resume that step's session: it ends at the
    // step boundary, and the new holder continues the session.
    const current = log.state();
    for (const { ref, run } of runs.values()) {
      // A run this driver runs is its own to say, whoever holds its batch now. The next tick stops
      // one whose stop threw again, and the others go on.
      try {
        const attempt = attemptOf(current, ref);
        if (attempt === undefined) continue;
        if (
          isOver(attempt) ||
          batchIsOver(current, ref.batchId) ||
          resumedElsewhere(current, ref)
        ) {
          run.stop();
          continue;
        }
        // What still runs of a paused batch at its pause's stopAt.
        const batch = current.batches.get(ref.batchId);
        const key = attemptKey.encode(ref);
        if (batch !== undefined && !stoppedByPause.has(key) && stopsNow(current, batch, now)) {
          run.stop();
          stoppedByPause.add(key);
        }
      } catch (error) {
        sayFailure({ kind: 'batch_failed', batchId: ref.batchId, pass: 'runs', error });
      }
    }
    passDone('runs', () => true);
    // Before the drive as well, which awaits each start's worktree and the ends that come at once:
    // what a person's command changed shows on the issue before a step starts.
    const setAside = new Set<string>();
    await applyEffects({ setAside, first: true });
    // A batch the supervisor scheduled in this tick.
    takeBatches();
    await drive();
    await applyEffects({ setAside, first: false });
    noteWaits();
    settleFailing();
    // A batch that ended, with no attempt running and no effect due, is let go.
    const state = log.state();
    const running = new Set([...runs.values()].map(({ ref }) => ref.batchId));
    const done = [...held].filter(
      (batchId) => batchIsOver(state, batchId) && !running.has(batchId) && noneDue(state, batchId),
    );
    if (done.length > 0) {
      store.withTransaction((tx) => {
        for (const batchId of done) releaseBatch(tx, batchId, owner);
      });
      for (const batchId of done) held.delete(batchId);
    }
  };

  return {
    owner,
    started,
    held: () => [...held].sort(),
    drive,
    tick,
    applyEffects: () => applyEffects(),
    state: log.state,
    get checkSlots() {
      return slots;
    },
    setCheckConcurrency: (cap) => {
      slots = slotsOf(cap);
    },
    starts,
    progress: (ref) => runner.progress(ref),
    evaluationAwaited: (batchId) => evaluationWaits.get(batchId)?.issue,
    cleaning: async (leaveRest = false) => {
      if (leaveRest) stopCleaning = true;
      while (cleaningRun !== undefined) await cleaningRun;
    },
    close: () => {
      stopCleaning = true;
      // Their ends are not recorded: the next start of this owner loses them.
      for (const { run } of runs.values()) {
        try {
          run.stop();
        } catch {}
      }
      lock.release();
    },
  };
};
