// A driver (docs/design/engine/drivers.md): the Cellar or an interactive session. It takes its
// lock and starts on the store before any work, holds the lease of every batch it drives and
// renews it on every tick (the driver, never the brewer runner), starts the scheduled attempts of
// those batches on a brewer runner, finishes them as they end, runs the supervisor over its own
// batches and the free ones, and applies a batch's effects only while it holds the batch's lease.

import { randomUUID } from 'node:crypto';
import type { IsCommit } from '../formats/secrets.ts';
import { cannotReachGitHub, whyUnreachable } from '../github/unreachable.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import { CELLAR_OWNER } from '../schemas/commands.ts';
import { type FailingPass, ProgramReport, Receipt } from '../schemas/events.ts';
import { DEFAULT_AGENT } from '../schemas/models.ts';
import type { AttemptWorktrees, CleanReport } from '../workspace/attempt-worktrees-git.ts';
import { type AttemptRef, attemptKey } from './attempt-key.ts';
import type { BaseMerge } from './base-merge.ts';
import { defaultLeaseMs, holdBatch, releaseBatch } from './batch-leases.ts';
import type { AttemptEnd, AttemptLimits, BrewerRunner, RunningAttempt } from './brewer-runner.ts';
import { type CheckSlots, checkSlots, isMergedTree, waitsForSlot } from './check-slots.ts';
import { createCommandLog, defaultReminderMs, defaultRoutingMs } from './command-log.ts';
import { type Ending, type EngineCommand, failingStep, type RecordedEvent } from './decide.ts';
import type { DocsSkip } from './docs-step.ts';
import { createDriverCleanup } from './driver-cleanup.ts';
import { createEffectsPass } from './driver-effects.ts';
import { createStartGates } from './driver-gates.ts';
import type { DriverLock } from './driver-lock.ts';
import { type DriverStart, startDriver } from './driver-start.ts';
import { createAttemptStarts } from './driver-starts.ts';
import type { EffectTarget } from './effects.ts';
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
  attemptsUnderWay,
  type Batch,
  pauseOf,
  proofOf,
  type State,
  stuckOnFailing,
} from './fold.ts';
import type { BumpCheck } from './guest-tasting.ts';
import { waitsForOpenSlot } from './limits.ts';
import { createNetworkWaits } from './network-waits.ts';
import type { OrderCheck } from './order-changes.ts';
import type { OrderSecretGate } from './order-secrets.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { stopsNow } from './pauses.ts';
import { knownCommits } from './pull-request.ts';
import type { PullRequestHeadCheck } from './pull-request-claims.ts';
import type { Recipes } from './recipes.ts';
import { lackedGitHub } from './session-resume.ts';
import { askedOf, type Repositories } from './shelf.ts';
import type { StateBranch } from './state-branch-git.ts';
import type { Committed } from './step-files.ts';
import type { StocktakeSource } from './stocktake.ts';
import type { AttemptProgress } from './supervisor.ts';
import { createSupervisor, type FailurePass, type Notice } from './supervisor-loop.ts';
import type { OutDocOf } from './worktree-claims.ts';
import { batchIsOver, createWorktreeCleanup } from './worktree-cleanup.ts';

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
  /** The Brewery's repositories, which its recipes are asked with; read at each use. */
  repositories?: Repositories | undefined;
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
   * The base of each other repository whose recipes an attempt in one repository's worktree will be
   * given, read at its start and recorded with it; none by default.
   */
  basesOf?: (attempt: AttemptRef) => Promise<readonly { repo: string; commit: string }[]>;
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
  /**
   * The id of a new session of the agent `agent`, none for one that picks its own; default
   * `randomUUID`.
   */
  sessionId?: (agent: string) => string | undefined;
  /** What the checkouts' commits hold of a brewer step's files; without it none has a commit. */
  committed?: Committed;
  /**
   * The recipes an attempt works with, which from this call on it keeps, so what its start records
   * is what it runs with; `recipes` by default.
   */
  recipesOf?: (attempt: AttemptRef) => Recipes;
  /**
   * The agent a brewer attempt whose step names none runs on, as foedrum.jsonc names it, recorded
   * on the session of each such attempt, one that resumes an older session included; default
   * `claude_sub`.
   */
  agent?: string;
  /** The agent the step of `attempt` names, if it names one: its session records that one. */
  stepAgent?: (attempt: AttemptRef) => string | undefined;
  /** The agents' backups; without it every attempt runs on the agent it asks for. */
  backups?: Backups;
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
   * The batches `holds` lets be that still say why they wait: `effects` are applied for each under
   * its lease, and nothing else of it is.
   */
  waiting?: { waits: (batchId: string) => boolean; effects: DriverEffects };
  /**
   * Reads what a batch's attempt works with that its state records only as the attempt is gated, a
   * stocktake's commit; asked before each start, after which `holds` may say the batch waits.
   * Nothing by default.
   */
  reading?: (batchId: string) => Promise<void>;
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
  /** The Brewery, `owner/name`, by which the end of an order is known by each name of its ticket. */
  brewery?: string;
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

/** What the driver asks of the agents' backup chains. */
export interface Backups {
  /** Whether `agent` names a backup. */
  backed: (agent: string) => boolean;
  /**
   * The agent attempt `ref`, which asks for `agent`, starts on: that one or a backup of it, or why
   * none of them can serve.
   */
  pick: (ref: AttemptRef, agent: string) => Promise<{ agent: string } | { none: string }>;
  /** The kind of `agent`: a session of one kind is not one another kind can resume. */
  kindOf: (agent: string) => string | undefined;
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
  /**
   * For a driver that is stopping: stops its lauter run, which leaves an open session to the person
   * and keeps one not yet open from opening.
   */
  stopLauter(): void;
  /**
   * For a driver about to close: `stopLauter`, then waits until `deadline` for that session's end
   * and records it, starting nothing after it. `deadline` is asked for only with a session to wait
   * for.
   */
  endLauter(deadline: () => Promise<void>): Promise<void>;
  /** Stops the runs it still has and lets its lock go; its batch leases expire on their own. */
  close(): void;
}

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
 * The command that records how `ref` ended. The session id stays on its step.started; what the
 * agent's program reported as its session started goes on its step.finished, when the event can
 * hold it: a blank version or model is left out rather than refusing the ending with it.
 */
const finishOf = (
  ref: AttemptRef,
  end: AttemptEnd,
  paused: boolean,
  tip: string | undefined,
  movesOn: boolean,
): EngineCommand => {
  const { session, receipt, ...rest } = end;
  const report = ProgramReport.safeParse({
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
    ...(movesOn ? { movesOn } : {}),
  };
};

/** A live lease of an attempt, whose it is, and when it expires unless it is renewed. */
interface AttemptLease {
  ref: AttemptRef;
  owner: string;
  expiresAt: Date;
}

/** The attempt `ref` in `state`, if it was scheduled. */
export const attemptOf = (state: State, ref: AttemptRef) =>
  state.batches.get(ref.batchId)?.steps.get(ref.stepId)?.attempts.get(ref.attempt);

/** Whether the log shows `attempt` over: finished, or abandoned by Stuck. */
export const isOver = (attempt: ReturnType<typeof attemptOf>): boolean =>
  attempt?.phase === 'finished' || attempt?.abandoned === true;

/** The recipe of `ref`'s batch, when it has `ref`'s step. */
const recipeWith = (
  state: State,
  recipes: Recipes,
  ref: AttemptRef,
  repositories: Repositories | undefined,
) => {
  const name = state.batches.get(ref.batchId)?.recipe?.name;
  const asked = askedOf(state, ref.batchId, repositories);
  const recipe = name === undefined ? undefined : recipes.find(name, asked);
  return recipe?.has(ref.stepId) === true ? recipe : undefined;
};

/** Whether `ref` is an attempt of an interactive step, a person's session. */
const interactiveOf = (
  state: State,
  recipes: Recipes,
  ref: AttemptRef,
  repositories: Repositories | undefined,
): boolean => recipeWith(state, recipes, ref, repositories)?.interactive(ref.stepId) === true;

/** The action `ref`'s step is in its batch's recipe, or `undefined` for any other step. */
const actionOf = (
  state: State,
  recipes: Recipes,
  ref: AttemptRef,
  repositories: Repositories | undefined,
) => recipeWith(state, recipes, ref, repositories)?.action(ref.stepId);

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
    sessionId = () => randomUUID(),
    drivesOn = () => true,
    holds = () => true,
    waiting,
    reading,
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
  const agent = (ref: AttemptRef): string =>
    options.stepAgent?.(ref) ?? options.agent ?? DEFAULT_AGENT;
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
    get repositories() {
      return options.repositories;
    },
    get lessonRepeats() {
      return options.lessonRepeats;
    },
    brewery: options.brewery,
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
    // The cleanup and the stops of runs go over a waiting batch too. Every other pass leaves out
    // the work of it that threw, so it has not recovered there.
    const wholeWhileWaiting = pass === 'cleanup' || pass === 'runs';
    for (const batchId of failureLines.passed(pass)) {
      if (own(batchId) && (wholeWhileWaiting || waiting?.waits(batchId) !== true)) {
        report({ kind: 'batch_recovered', batchId, pass });
      }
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
    const { repositories } = options;
    const made = checkSlots(recipes, cap, openOrders(), takesCheckSlot, clock, repositories);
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
    brewery: options.brewery,
    get repositories() {
      return options.repositories;
    },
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
    // A batch it lets be keeps its lease and its deadline, which the supervisor reads when the
    // batch is its own again: a lost attempt refused for want of a recipe would lose its lease.
    acts: (batchId) => !others.has(batchId) && !untaken.has(batchId) && holds(batchId),
    get openOrders() {
      return openOrders();
    },
    // A run this process started under a new lease of that key is not one its start expired.
    expiredAtStart: (lease) =>
      lease.owner === owner &&
      started.expired.includes(lease.attemptKey) &&
      !startedHere.has(lease.attemptKey),
  });

  // `settled` resolves once the run's end is in `ended`.
  const runs = new Map<
    string,
    { ref: AttemptRef; run: RunningAttempt; settled: Promise<unknown> }
  >();
  // The runs it stopped as their batch's pause reached its stopAt, by key, until they end.
  const stoppedByPause = new Set<string>();
  // The runs `stopLauter` stopped, by key.
  const stoppedToClose = new Set<string>();
  // The runs that ended, with the error of each whose end rejected.
  const ended: { ref: AttemptRef; end: AttemptEnd; rejected?: { error: unknown } }[] = [];
  const lose = (batchId: string, holder: BatchLease): void => {
    if (held.delete(batchId)) report({ kind: 'batch_lost', batchId, holder });
  };

  const holdsOrTakes = (batchId: string): boolean => held.has(batchId) || takes(batchId);

  /** Whether `batchId` may be this driver's: `holds` lets it, and it holds it or takes it. */
  const mayHold = (batchId: string): boolean => holds(batchId) && holdsOrTakes(batchId);

  /**
   * Whether a throw while it visited `batchId` is this driver's to say: never of a batch it does not
   * take or another driver holds. One `holds` lets be counts while it waits, as its comment is still
   * this driver's to post. What cannot be said, a store's fault among it, counts as its own, so the
   * fault is said.
   */
  const itsOwn = (batchId: string): boolean => {
    try {
      const visits = holds(batchId) || waiting?.waits(batchId) === true;
      if (!visits || !holdsOrTakes(batchId)) return false;
      const holder = store.batchLeases(clock()).find((lease) => lease.batchId === batchId);
      return holder === undefined || holder.owner === owner;
    } catch {
      return true;
    }
  };

  /** Renews or takes the lease of `batchId`; false when another driver has it. */
  const leaseBatch = (batchId: string): boolean => {
    const hold = store.withTransaction((tx) =>
      holdBatch(tx, { batchId, owner, now: clock(), leaseMs }),
    );
    if (hold.kind === 'other') {
      lose(batchId, hold.lease);
      return false;
    }
    return true;
  };

  /** Whether the driver holds `batchId` now: it renews the lease it holds, or takes a free one. */
  const claim = (batchId: string): boolean => {
    if (!mayHold(batchId) || !leaseBatch(batchId)) return false;
    held.add(batchId);
    return true;
  };

  /** The lease to say why `batchId` waits under, which does not hold it: a free one's lapses. */
  const claimWaiting = (batchId: string): boolean => holdsOrTakes(batchId) && leaseBatch(batchId);

  /** Issues `command` with `also`'s writes; false, reported, when it is refused. */
  const issue = (command: EngineCommand, also?: (tx: EventStoreTransaction) => void): boolean => {
    const decision = log.issue(command, clock(), also);
    if (decision.kind === 'refused') {
      report({ kind: 'refused', command, reason: decision.reason });
      return false;
    }
    return true;
  };

  /** Records the id an agent that picks its own gave for the session of `ref`. */
  const recordSession =
    (ref: AttemptRef) =>
    (sessionId: string): void => {
      const at = clock().toISOString();
      issue({ kind: 'record', event: { type: 'attempt.session', ...ref, at, sessionId } });
    };

  const cleaning = createDriverCleanup({
    store,
    state: log.state,
    clock,
    cleanup,
    cleans: cleaners.length > 0,
    itsOwn,
    doing,
    report,
    sayFailure,
    passDone,
    timing,
  });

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
    if (outcome.kind === 'failed' && lackedGitHub(attempt)) waitForGitHub(batchId, outcome.reason);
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
          interactiveOf(state, recipes, run.ref, options.repositories)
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

  /** Whether `a` and `b`, attempts of one step, prove two rules. */
  const provesAnother = (a: AttemptRef, b: AttemptRef): boolean => {
    const [one, two] = [a, b].map((ref) => proofOf(log.state(), ref)?.proposal);
    return one !== undefined && two !== undefined && one !== two;
  };

  /**
   * The live one of `leases` that another attempt of `ref`'s step holds, if any: one Stuck abandoned,
   * whose stopped run has not ended. `ref` starts once that lease is released or expired, which
   * the heartbeat no longer renews, and never beside it (I2). The wait lasts one lease at
   * most, and `ref`'s deadline runs through it: a step whose deadline is shorter than what is left
   * of that lease goes Stuck with its deadline passed before `ref` started. That is intended: the
   * step could not start in time. A deadline that passed while no driver ran is no such case: the
   * driver moves it on when it first takes the batch. The prove attempts of a step run side by
   * side, so one waits only for the lease of an attempt that proves the same rule.
   */
  const stepLease = (leases: readonly AttemptLease[], ref: AttemptRef): AttemptLease | undefined =>
    leases.find(
      ({ ref: other, owner: holder }) =>
        other.batchId === ref.batchId &&
        other.stepId === ref.stepId &&
        // Or `ref` itself, which a driver that lost the batch to a takeover is starting.
        (other.attempt !== ref.attempt ? !provesAnother(other, ref) : holder !== owner),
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

  // The batches it took with an attempt scheduled and not started: it moved that deadline on, or
  // started the attempt.
  const taken = new Set<string>();
  // The batches whose take threw in the current tick: they keep their old deadline, so neither the
  // supervisor expires them nor the drive starts them before the next take.
  let untaken = new Set<string>();
  // The batches whose order waited for a slot when the driver last read them, taken again when it
  // does not.
  const slotWaited = new Set<string>();

  /** Moves the deadline of `batch`'s scheduled attempt on, when it has one and this driver takes it. */
  const take = (batch: Batch): void => {
    const scheduled = [...batch.steps.values()].some((step) =>
      attemptsUnderWay(step).some(({ phase }) => phase === 'scheduled'),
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
    if (cleaning.isCleaning(batch.id)) return moved;
    const scheduled = [...batch.steps].flatMap(([stepId, step]) =>
      attemptsUnderWay(step)
        .filter(({ phase }) => phase === 'scheduled')
        .map(({ attempt }) => ({ batchId: batch.id, stepId, attempt })),
    );
    for (const ref of scheduled) {
      // Another driver's batch, or one this driver does not take, is not its to start.
      if (!claim(batch.id)) continue;
      taken.add(batch.id);
      const key = attemptKey.encode(ref);
      if (refused.has(key)) continue;
      // Not before its wait for GitHub is over, and nothing is read for it until then.
      if (waits.delayMs(batch.id, clock()) > 0) continue;
      // Under the Brewery's cap, a check waits while the slots are full or taken by the checks
      // that wait before it; a brewer step or an action never waits for it.
      const capped =
        slots?.isCheck(batch, ref.stepId, ref.attempt, log.state()) === true ? slots : undefined;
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
      const before = await gates.beforeStart(batch, ref, key);
      if (before !== 'start') {
        // Stuck or ended now: the rest of its steps wait, and read nothing more.
        if (
          (before === 'unrun' || before === 'held') &&
          log.state().batches.get(batch.id)?.lane.kind !== 'brewing'
        ) {
          break;
        }
        if (before === 'refused' || before === 'held') refused.add(key);
        continue;
      }
      // The gates may have recorded what the files are read at: a batch whose files cannot be read
      // starts nothing, and the next drive reads them again.
      await reading?.(batch.id);
      if (!holds(batch.id)) {
        refused.add(key);
        continue;
      }
      // A person runs an interactive step's session, in a driver that opens one.
      if (!sessions && interactiveOf(log.state(), recipes, ref, options.repositories)) {
        // A refusal (the attempt moved on meanwhile) is not asked again this drive.
        if (!issue({ kind: 'await_session', ...ref })) refused.add(key);
        continue;
      }
      const action = actionOf(log.state(), recipes, ref, options.repositories);
      if (action !== undefined) {
        if (!attempts.startAction(ref, action)) refused.add(key);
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
        if (!(await attempts.startAttempt(ref, key))) {
          refused.add(key);
          noteReach(ref);
          continue;
        }
        // A brewer's preparation reads GitHub too; any other step has all it needs of it now.
        if (brews(ref)) waits.tried(batch.id, key);
        else waits.over(batch.id);
        const limits = attempts.limitsOf(ref);
        run = runner.start({ ref, limits, recordSession: recordSession(ref) });
      } catch (error) {
        // One that has not started is the batch's failure, tried again next drive.
        if (attemptOf(log.state(), ref)?.phase !== 'started') throw error;
        // Recorded as started, with no run: it ends at the step boundary as a run that rejects
        // does, rather than waiting a lease to be lost and retried the same way.
        ended.push(brokenEnd(ref, error));
        continue;
      }
      startedHere.add(key);
      const settled = run.ended
        .then((end) => attempts.concluded(ref, end))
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
      runs.set(key, { ref, run, settled });
    }
    return moved;
  };

  /** Whether the agent attempt `ref` asked for names a backup. */
  const movesOn = (ref: AttemptRef): boolean => {
    const attempt = attemptOf(log.state(), ref);
    return (
      attempt?.phase !== 'scheduled' &&
      attempt?.session !== undefined &&
      options.backups?.backed(attempt.session.asked ?? attempt.session.agent) === true
    );
  };

  /**
   * The step boundary: an attempt that ended is recorded, also in a batch another driver took
   * meanwhile, and lets its lease go, also when Stuck abandoned it and its finish is refused (I2).
   * An end whose reading or record throws keeps its lease until it expires, and the supervisor
   * loses the attempt; a throw from the read after it is reported the same way.
   */
  const recordEnd = async ({ ref, end, rejected }: (typeof ended)[number]): Promise<void> => {
    const key = attemptKey.encode(ref);
    // Cancelled before its session opened: left unrecorded, as every run a closing driver stops,
    // since a recorded cancel spends a retry.
    if (stoppedToClose.has(key) && end.ending.kind === 'cancelled') return;
    runs.delete(key);
    const paused = stoppedByPause.delete(key);
    let command: EngineCommand | undefined;
    try {
      const read = await attempts.tipOf(ref, end);
      command = finishOf(ref, read.end, paused, read.tip, movesOn(ref));
      if (!issue(command, (tx) => tx.releaseLease(key))) releaseAttempt(key);
      noteReach(ref);
      cleaning.attemptEnded(ref.batchId);
    } catch (error) {
      // Said each time, unlike a pass's: each end is its own, and comes once.
      report(
        command === undefined
          ? { kind: 'batch_failed', batchId: ref.batchId, pass: 'drive', error }
          : { kind: 'command_failed', command, error },
      );
    }
    if (rejected !== undefined) report({ kind: 'run_failed', ref, error: rejected.error });
  };

  const lauterRuns = () => {
    const state = log.state();
    return [...runs.values()].filter(
      ({ ref }) =>
        recipeWith(state, recipes, ref, options.repositories)?.chosen('lauter') === ref.stepId,
    );
  };
  const stopLauter = (): void => {
    for (const { ref, run } of lauterRuns()) {
      stoppedToClose.add(attemptKey.encode(ref));
      run.stop();
    }
  };

  const endLauter = async (deadline: () => Promise<void>): Promise<void> => {
    // Again: a tick under way at the stop may have started the run since.
    stopLauter();
    for (const { ref, settled } of lauterRuns()) {
      await Promise.race([settled, deadline()]);
      const came = ended.find((each) => each.ref === ref);
      // Still open at the deadline: not recorded.
      if (came !== undefined) await recordEnd(came);
    }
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
    cleaning.newDrive();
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
        await recordEnd(next);
        moved = true;
      }
      endsDone();
      cleaning.cleanEnded();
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

  /**
   * Whether `batchId` was taken over from a driver whose lease has not run out: an effect it began
   * under that lease may still be applied, and ends before it does.
   */
  const awaitsTakeover = (batchId: string): boolean => {
    const until = log.state().batches.get(batchId)?.takeover?.until;
    return until !== undefined && Date.parse(until) > clock().getTime();
  };

  const effectsPass = createEffectsPass({
    log,
    store,
    clock,
    effects,
    actions,
    deadlineMs,
    attemptOf,
    actionOf: (state, ref) => actionOf(state, recipes, ref, options.repositories),
    claim,
    ...(waiting === undefined ? {} : { waiting: { ...waiting, claim: claimWaiting } }),
    heartbeat,
    itsOwn,
    awaitsTakeover,
    issue,
    doing,
    report,
    noteFailing,
    failureLines,
    sayFailure,
    passDone,
    timing,
    rejectionText,
  });
  const { ledger, withinDeadline } = effectsPass;

  const gates = createStartGates({
    state: log.state,
    clock,
    worktrees,
    brews,
    stocktake,
    orderCheck,
    headCheck,
    bumpCheck,
    runsSystem,
    docsSkip,
    scoutSkip,
    orderSecrets,
    attemptOf,
    recipes,
    get repositories() {
      return options.repositories;
    },
    recipeOf: (ref) => recipeWith(log.state(), recipes, ref, options.repositories),
    actionOf: (ref) => actionOf(log.state(), recipes, ref, options.repositories),
    held,
    heartbeat,
    deadlineMs,
    ledger,
    issue,
    issueHolding,
    recordStart,
    endUnrun,
  });

  const attempts = createAttemptStarts({
    state: log.state,
    store,
    clock,
    owner,
    openedAt,
    expired: started.expired,
    recipes,
    get repositories() {
      return options.repositories;
    },
    worktrees,
    basesOf: options.basesOf,
    recipesOf: options.recipesOf,
    committed: options.committed,
    brews,
    reads,
    resumes,
    limits,
    sessionId,
    agent,
    pick: options.backups?.pick,
    kindOf: options.backups?.kindOf,
    actions,
    attemptOf,
    interactive: (ref) => interactiveOf(log.state(), recipes, ref, options.repositories),
    runs,
    startedHere,
    recordStart,
    endUnrun,
    issue,
    heartbeat,
    leaseOwner,
    leaseAttempt,
    releaseAttempt,
    ledger,
    withinDeadline,
  });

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
      // supervisor, which holds its deadline only while it waits. The wait is noted here too: the
      // supervisor may free a slot by making its holder Stuck, and the drive then takes the batch.
      const waits = waitsForOpenSlot(log.state(), batch, openOrders());
      const freed = !waits && slotWaited.delete(batch.id);
      if (waits) slotWaited.add(batch.id);
      if (!freed && taken.has(batch.id)) continue;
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
    await effectsPass.apply({ setAside, first: true });
    // A batch the supervisor scheduled in this tick.
    takeBatches();
    await drive();
    await effectsPass.apply({ setAside, first: false });
    noteWaits();
    settleFailing();
    // A batch that ended, with no attempt running and no effect due, is let go.
    const state = log.state();
    const running = new Set([...runs.values()].map(({ ref }) => ref.batchId));
    const done = [...held].filter(
      (batchId) =>
        batchIsOver(state, batchId) && !running.has(batchId) && effectsPass.noneDue(state, batchId),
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
    applyEffects: () => effectsPass.apply(),
    state: log.state,
    get checkSlots() {
      return slots;
    },
    setCheckConcurrency: (cap) => {
      slots = slotsOf(cap);
    },
    starts,
    progress: (ref) => runner.progress(ref),
    evaluationAwaited: effectsPass.evaluationAwaited,
    cleaning: async (leaveRest = false) => {
      if (leaveRest) cleaning.stop();
      await cleaning.settled();
    },
    stopLauter,
    endLauter,
    close: () => {
      cleaning.stop();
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
