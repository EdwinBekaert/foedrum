// `foedrum serve`, the Cellar: the driver on the wiring it shares with `foedrum brew`
// (driver-wiring.ts), ticked until Ctrl+C or a finished wind-down, with the intake polling beside
// the ticks. The machine comes in through `ServeShell`; serve-main.ts gives it the real one. The
// rules are docs/design/engine/drivers.md's.

import { dirname } from 'node:path';
import type { AttemptPlan } from '../brewers/agent.ts';
import type { TextMeasure } from '../checks/check-runner.ts';
import type { BaseCheckRepository } from '../engine/base-check.ts';
import type { WorktreeMerge } from '../engine/base-merge.ts';
import type { AttemptStart, BrewerRunner } from '../engine/brewer-runner.ts';
import { createCommandLog } from '../engine/command-log.ts';
import type { EngineCommand, HumanCommand } from '../engine/decide.ts';
import type { DriverNotice } from '../engine/driver.ts';
import type { DriverLock, DriverLockOptions } from '../engine/driver-lock.ts';
import { effectKey } from '../engine/effect-key.ts';
import type { EventStore, LoopPart } from '../engine/event-store.ts';
import { DEFAULT_FIX_LINES } from '../engine/fix-change.ts';
import { createFixRuns } from '../engine/fix-runs.ts';
import type { FixSession } from '../engine/fix-session.ts';
import { type Batch, fold, foldedBatch, type State } from '../engine/fold.ts';
import type { HourlyPoller } from '../engine/hourly-poller.ts';
import { createIntake, type IntakeNotice } from '../engine/intake.ts';
import type { BaseFiles } from '../engine/learning-changes.ts';
import type { LearningDestination } from '../engine/learning-pull-requests.ts';
import { limitsOf } from '../engine/limits.ts';
import { latestBrief } from '../engine/merge-brief.ts';
import { createMergedChecks, type MergedChecks, mergedCheckStep } from '../engine/merged-checks.ts';
import type { OrderSanitizer } from '../engine/order-secrets.ts';
import type { BranchPush, PullRequestRepository } from '../engine/pull-request-actions.ts';
import type { PullRequestDrafts } from '../engine/ready-for-review.ts';
import { createReviewRuns } from '../engine/review-runs.ts';
import type { ReviewSession } from '../engine/review-session.ts';
import { reviewedIssue } from '../engine/reviewed-issue.ts';
import { createSchedules, learningAsked } from '../engine/schedules.ts';
import { askedFor, askedOf } from '../engine/shelf.ts';
import { archivedIds, type StateBranch } from '../engine/state-branch-git.ts';
import type { Committed } from '../engine/step-files.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { brewingCount, windDownLine } from '../engine/wind-down.ts';
import { githubCheckReader } from '../github/checks.ts';
import { GitHubRateLimited } from '../github/client.ts';
import { githubIssueComments } from '../github/order-activity.ts';
import { githubOrderText } from '../github/order-text.ts';
import { githubBumpOrderReads, githubPullRequestDrafts } from '../github/pull-requests.ts';
import { githubReleaseReader } from '../github/releases.ts';
import { githubReviewInputs } from '../github/review-inputs.ts';
import { githubMissReader } from '../github/review-misses.ts';
import { githubReviewReader } from '../github/reviews.ts';
import { githubScheduleIssues } from '../github/schedule-issues.ts';
import { githubTargetTracker } from '../github/tracker.ts';
import { isSqliteBusy, messageOf } from '../platform/errors.ts';
import type { AwakeHold } from '../platform/keep-awake.ts';
import type { ExecProcess } from '../platform/processes.ts';
import { CELLAR_OWNER } from '../schemas/commands.ts';
import type { AttemptWorktrees } from '../workspace/attempt-worktrees-git.ts';
import type { Git } from '../workspace/git.ts';
import type { CommitTree, MergedTree } from '../workspace/merge-tree-git.ts';
import { closeOpened, type Opened, tick, wireDriver } from './driver-wiring.ts';
import { liveLead } from './live-lead.ts';
import {
  createLiveLines,
  doingBatch,
  doingWords,
  type LiveBatch,
  runningAttempts,
} from './live-line.ts';
import { liveSettings } from './live-settings.ts';
import { mergedCheckRun } from './merged-check-run.ts';
import { createNotifier, waitingIn } from './notify.ts';
import { printable } from './printable.ts';
import { waitSayer } from './project-loader.ts';
import {
  defaultRefusal,
  repositoryIn,
  type ServeInputs,
  type ServeRepository,
  type ServeSetup,
} from './serve-config.ts';
import {
  announcedIn,
  batchLine,
  cleanedLine,
  commandServeLines,
  cutOffLine,
  heldIssues,
  lastingBatchLines,
  lineText,
  outsideSandboxLines,
  readFailureLine,
  type ServeLine,
  stopsIn,
  waitingLine,
  waitWords,
} from './serve-lines.ts';
import { HEARTBEAT_MS } from './serve-seen.ts';
import { slowLoopLine, slowLoopOf } from './serve-slow-loop.ts';

/** The files a learning clone holds at its base, by their path from its root. */
export type BaseFilesRead = (signal?: AbortSignal) => Promise<BaseFiles>;

/** The terminal `foedrum brew` keeps its live line on. */
export interface LiveTerminal {
  /** The frames of the moving mark this terminal shows properly; a braille one may take two columns. */
  marks: readonly string[];
  /** The terminal's width in characters, when it is known. */
  columns: () => number | undefined;
  /** Calls `handler` when the terminal is resized; the returned function stops it. */
  onResize: (handler: () => void) => () => void;
  /** Clears the current line and leaves the cursor at its start. */
  clear: () => void;
  /** Clears the current line and writes `text` on it, without a line feed. */
  rewrite: (text: string) => void;
}

/** The terminal `foedrum serve` keeps its live lines on: one line for each batch it drives. */
export interface LiveLinesTerminal extends Omit<LiveTerminal, 'clear' | 'rewrite'> {
  /** The terminal's height in lines, when it is known. */
  rows: () => number | undefined;
  /** Takes every line it drew off the screen and leaves the cursor at the start of the first. */
  clear: () => void;
  /** Draws `lines` in place over the lines it drew before, or as new lines the first time. */
  redraw: (lines: readonly string[]) => void;
}

/** What serve needs from the machine. */
export interface ServeShell {
  /** Prints one line; `logged`, when it differs from the printed line, is what the serve log keeps. */
  out: (line: string, logged?: string) => void;
  /** Aborts on Ctrl+C: serve stops after the tick underway. */
  signal: AbortSignal;
  clock: () => Date;
  /** Waits `ms`, or less once `signal` aborts. */
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Waits `ms`, or less once `signal` aborts, for the timers that run beside a tick; absent, none runs. */
  timer?: (ms: number, signal: AbortSignal) => Promise<void>;
  lock: (workRoot: string, options: DriverLockOptions) => DriverLock;
  /**
   * The Brewery's files serve follows while it runs: `read` gives their text as a start reads them,
   * and `watch` calls `changed` at each change the operating system reports, until the returned
   * function stops it. Serve looks at them at its ticks and measures time on `clock`. Absent, serve
   * keeps what it started with.
   */
  settings?: {
    read: () => ServeInputs['files'];
    watch: (changed: () => void) => () => void;
  };
  /** Opens the event store at `path`, making it when missing. */
  openStore: (path: string) => EventStore;
  /**
   * The state branch; one without the archive's moves runs no rack action. `say`, when given,
   * prints the branch's own lines in place of `out`.
   */
  stateBranch: (
    store: EventStore,
    say?: (line: string) => void,
  ) => Pick<StateBranch, 'start' | 'flush'> &
    Partial<Pick<StateBranch, 'shelve' | 'dates' | 'drop'>>;
  /**
   * The attempt worktrees of a repository, making its managed clone first; `recreate` gives a
   * resumed attempt the worktree its session ran in back, and `tip` reads the commit its branch is
   * at.
   */
  worktrees: (
    repository: ServeRepository,
  ) => Promise<
    Pick<
      AttemptWorktrees,
      'root' | 'create' | 'recreate' | 'fromCommit' | 'tip' | 'checkout' | 'clean' | 'fetch'
    >
  >;
  /**
   * The pushes of the openPullRequest action, from the clone the repository's
   * worktrees are added to: the user's, or the managed one.
   */
  push: (repository: ServeRepository) => BranchPush;
  /**
   * The clones the writeLearnings action writes to, each with its worktrees and the push that
   * carries git's credentials: the Brewery's own, and each target repository's. Absent, no
   * writeLearnings step runs. `files` reads what the clone holds at its base, which the changes of
   * an answered list are planned over; for a clone without it they are planned as unread.
   */
  learning?: {
    brewery: () => Pick<LearningDestination, 'base' | 'worktree' | 'push'> & {
      files?: BaseFilesRead;
    };
    repository: (
      repository: ServeRepository,
    ) => Pick<LearningDestination, 'worktree' | 'push'> & { files?: BaseFilesRead };
  };
  /**
   * The merge of the base into the worktree of a batch's last check, in the clone the
   * repository's worktrees are added to.
   */
  merge: (repository: ServeRepository) => WorktreeMerge;
  /**
   * The merge-tree of an open pull request's head and its base's tip, in the clone the
   * repository's worktrees are added to; absent, no open pull request is checked.
   */
  mergeTree?: (repository: ServeRepository) => BaseCheckRepository['mergeTree'];
  /**
   * A worktree of an open pull request's merged tree, for the checks on it, in a git
   * directory of Foedrum's own with the clone's objects; absent, no checks run on one.
   */
  mergedTree?: (repository: ServeRepository) => MergedTree;
  /**
   * A scratch worktree of a commit, where a Brett attempt's mutants run, in a git
   * directory of Foedrum's own with the clone's objects; absent, no mutant runs.
   */
  commitTree?: (repository: ServeRepository) => CommitTree;
  /** The brewer runner: `brewerRunner` with claude's object, `claude` and the plans. */
  runner: (claude: string, plan: (start: AttemptStart) => Promise<AttemptPlan>) => BrewerRunner;
  /**
   * The sanitizer that runs over the parts of a claimed issue the secret scan passed;
   * absent, the sanitizer brewer runs on `runner`.
   */
  sanitize?: OrderSanitizer;
  /** One review of a pull request's head, asked for by a person; absent, no review runs. */
  reviewSession?: ReviewSession;
  /** One small fix of a pull request's head; absent, no fix runs. */
  fixSession?: FixSession;
  /** The process runner the check steps' commands run through. */
  exec: ExecProcess;
  /** What claude's version and login are asked through, which no sandbox may hold; default `exec`. */
  asks?: ExecProcess;
  /** The process runner a repository's setup runs through: the check sandbox, network kept. */
  setup: ExecProcess;
  /** The process runner gh runs through, for GitHub. */
  gh: ExecProcess;
  /** git, for the commits red proofs and the testsUnchanged guard read. */
  git: Git;
  /** What the commits of the Brewery's checkout and of Foedrum's own hold of a step's files. */
  committed?: Committed;
  /**
   * One attempt of a measuring step on the tasting comparison of the checkout Foedrum's code runs
   * from; absent, such a step is blocked on its environment.
   */
  textMeasure?: TextMeasure;
  /** How long an intake pass may take; default half the batch lease. */
  intakeDeadlineMs?: number;
  /** How long between ticks; default `INTERVAL_MS`. */
  intervalMs?: number;
  /** Holds the machine awake while an attempt runs; absent, nothing does. */
  awake?: AwakeHold;
  /** The process runner the setup's notify command runs through; no sandbox holds it. */
  notify?: ExecProcess;
  /** Present only where `brew` keeps a live line. */
  terminal?: LiveTerminal;
  /** Present only where `serve` keeps its live lines, one for each batch. */
  liveLines?: LiveLinesTerminal;
  /**
   * The line that says how far Foedrum's own code is behind main, or why that could not be asked;
   * nothing when it is not behind. A checkout fetches origin's main; an installed package asks
   * GitHub and records the count in `store`. Present only where `serve` runs; absent, serve says
   * nothing of it. What it starts stops with `signal`.
   */
  behind?: (signal?: AbortSignal, store?: EventStore) => Promise<string | undefined>;
}

/** The interval between the ticks of the commands that run the driver, serve's own. */
export const INTERVAL_MS = 5000;

/** How long `foedrum serve` is quiet before it says it still runs. */
const ALIVE_MS = 60_000;

/** How many reviews run at once when `reviewConcurrency` sets no other number. */
const DEFAULT_REVIEWS = 2;

/** How often serve reads the commands a person typed, beside its loop: a few seconds at most. */
const COMMAND_LINES_MS = 2000;

/** How long a busy database goes on before serve says again that it waits. */
const BUSY_REMINDER_MS = 5 * 60_000;

/** A command as a notice names it: its kind, and its batch when it has one. */
const commandName = (command: EngineCommand | HumanCommand): string => {
  const batchId =
    'batchId' in command
      ? command.batchId
      : 'event' in command && 'batchId' in command.event
        ? command.event.batchId
        : undefined;
  return batchId === undefined ? command.kind : `${command.kind} of batch ${batchId}`;
};

/** A driver's notice as one line. */
export const formatNotice = (notice: DriverNotice): string => {
  switch (notice.kind) {
    case 'refused':
      return `${commandName(notice.command)} was refused: ${notice.reason}`;
    case 'command_failed':
      return `${commandName(notice.command)} failed: ${messageOf(notice.error)}`;
    case 'flush_failed':
      return `the state branch was not pushed: ${notice.reason}`;
    case 'flush_overdue':
      return `the state branch has not been pushed since ${notice.since.toISOString()}`;
    case 'tick_failed':
      return `a tick failed: ${messageOf(notice.error)}`;
    case 'batch_lost':
      return `batch ${notice.batchId} is driven by ${notice.holder.owner} now`;
    case 'effect_failed':
      return `the effect ${effectKey.encode(notice.key)} failed: ${messageOf(notice.error)}`;
    case 'waiting_for_evaluation':
      return `batch ${notice.batchId} ${waitWords(notice.issue)}`;
    case 'batch_failed': {
      const what = {
        supervisor: `batch ${notice.batchId} could not be read by the supervisor`,
        runs: `a run of batch ${notice.batchId} could not be read or stopped`,
        drive: `batch ${notice.batchId} could not be driven`,
        cleanup: `the worktrees of batch ${notice.batchId} could not be cleaned`,
      }[notice.pass];
      return `${what}, and the other batches go on: ${messageOf(notice.error)}`;
    }
    case 'batch_recovered':
      return {
        supervisor: `the supervisor reads batch ${notice.batchId} again`,
        runs: `the runs of batch ${notice.batchId} read and stop again`,
        drive: `batch ${notice.batchId} is driven again`,
        cleanup: `the worktrees of batch ${notice.batchId} are cleaned again`,
        effects: `the effects of batch ${notice.batchId} read and finish again`,
      }[notice.pass];
    case 'batch_effects_failed':
      return `the effects of batch ${notice.batchId} could not be read or finished, and the other batches go on: ${messageOf(notice.error)}`;
    case 'run_failed': {
      const { batchId, stepId, attempt } = notice.ref;
      return `the run of step ${stepId}#${attempt} of batch ${batchId} failed, so it is blocked on its environment: ${messageOf(notice.error)}`;
    }
    case 'waiting_for_lease': {
      const { batchId, stepId, attempt } = notice.ref;
      return `step ${stepId}#${attempt} of batch ${batchId} waits until the lease of ${stepId}#${notice.waitsFor.attempt} is released; it expires at ${notice.expiresAt.toISOString()} unless it is renewed`;
    }
    case 'waiting_for_github':
      return `batch ${notice.batchId} tries again in ${notice.waitMs / 1000} s: ${notice.reason}`;
    case 'cleaned': {
      const { done, kept, failed } = notice.report;
      // An attempt's worktree and branch, counted: the batch's path names each.
      const worktree = (line: string): boolean => line.startsWith('removed worktree ');
      const branch = (line: string): boolean => line.startsWith('deleted branch ');
      const worktrees = done.filter(worktree).length;
      const branches = done.filter(branch).length;
      const counted = [
        ...(worktrees === 0 ? [] : [`removed ${worktrees} worktree${worktrees === 1 ? '' : 's'}`]),
        ...(branches === 0 ? [] : [`deleted ${branches} branch${branches === 1 ? '' : 'es'}`]),
      ];
      const rest = done.filter((line) => !worktree(line) && !branch(line));
      const lines = [...counted, ...rest, ...kept, ...failed];
      return `cleaned batch ${notice.batchId}: ${lines.length === 0 ? 'nothing to remove' : lines.join('; ')}`;
    }
    default: {
      const unknown: never = notice;
      throw new Error(`Unknown notice ${JSON.stringify(unknown)}`);
    }
  }
};

/** An intake's notice as one line; a routed batch's line leads with its cells, so it is made apart. */
export const formatIntakeNotice = (notice: Exclude<IntakeNotice, { kind: 'routed' }>): string => {
  switch (notice.kind) {
    case 'ordered':
      return `ordered ${notice.repo}#${notice.issue} as batch ${notice.batchId}`;
    case 'unrouted':
      return `batch ${notice.batchId} is not routed: ${notice.reason}`;
    case 'held':
      return `${notice.repo}#${notice.issue} waits: ${notice.reason}`;
    case 'unapproved':
      return `${notice.repo}#${notice.issue} is not taken: ${notice.reason}`;
    case 'released':
      return `recorded the release ${notice.version} of ${notice.repo}`;
    case 'taken':
      return `${notice.repo}#${notice.issue} is claimed by ${notice.by ?? 'a ref whose record cannot be read'}`;
    case 'refused':
      return `${commandName(notice.command)} was refused: ${notice.reason}`;
    case 'failed':
      return `the intake failed ${notice.what}: ${messageOf(notice.error)}`;
    default: {
      const unknown: never = notice;
      throw new Error(`Unknown notice ${JSON.stringify(unknown)}`);
    }
  }
};

/**
 * The repositories whose open pull requests each intake pass checks against their base: every one
 * when the shell can merge-tree, which every git Foedrum runs on can; else none.
 */
const baseChecks = (
  setup: Pick<ServeSetup, 'recipes' | 'checks' | 'repositories'>,
  shell: ServeShell,
  pushes: readonly PullRequestRepository[],
  merged: MergedChecks | undefined,
  isDraft: PullRequestDrafts['isDraft'],
  state: () => State,
): BaseCheckRepository[] => {
  const { mergeTree } = shell;
  if (mergeTree === undefined) return [];
  return pushes.flatMap(({ repo, base, push }) => {
    const repository = setup.repositories.find((each) => each.repo === repo);
    return repository === undefined
      ? []
      : [
          {
            repo,
            base,
            tip: (name, signal) => push.baseTip(name, signal),
            mergeTree: mergeTree(repository),
            branchTip: (branch, signal) => push.remoteTip(branch, signal),
            // The checks on the merged tree, of a batch whose recipe has them.
            ...(merged === undefined
              ? {}
              : {
                  checks: {
                    wants: (batch: Batch) => {
                      const asked = askedOf(state(), batch.id, setup.repositories);
                      return (
                        mergedCheckStep(setup.recipes, setup.checks, batch, asked) !== undefined
                      );
                    },
                    due: merged.due,
                    isDraft,
                  },
                }),
          },
        ];
  });
};

/** Runs the Cellar until `shell.signal` aborts; the exit code: 0 stopped, 1 failed. */
export const runServe = async (setup: ServeSetup, shell: ServeShell): Promise<number> => {
  const { out, signal, clock, wait, intervalMs = INTERVAL_MS, liveLines } = shell;
  const startedAt = clock().getTime();
  // The live lines, on a terminal: one line for each batch the driver drives.
  let driving: () => LiveBatch[] = () => [];
  // What the lines say first while the Brewery winds down.
  let leading: () => string | undefined = () => undefined;
  const drawing = createLiveLines({
    terminal: liveLines,
    signal,
    clock,
    wait,
    batches: () => driving(),
    lead: () => leading(),
  });
  // Notices may carry text a model wrote: never a control character on the terminal. A lasting
  // line goes over the live line. Only a terminal's screen drops the prefix and blanks the lead of
  // a group; the log and a stream that is no terminal keep the whole line (docs/design/humans/commands.md).
  let saidAt = startedAt;
  // The batch and recipe of the line printed just before, and the width of its group's lead.
  let group: { of: string; width: number } | undefined;
  const prefixed = (text: string): string => `foedrum serve: ${text}`;
  const say = (line: ServeLine, logged = lineText(line)): void => {
    saidAt = clock().getTime();
    const kept = prefixed(logged);
    let shown = kept;
    if (liveLines) {
      shown = lineText(line);
      if (typeof line === 'string') {
        group = undefined;
      } else {
        const of = JSON.stringify([line.batch.id, line.batch.recipe?.name]);
        // The first line's width, so the group stays aligned when the columns widen under it.
        if (group?.of === of) shown = `${' '.repeat(group.width)}${line.text}`;
        else group = { of, width: line.lead.length };
      }
    }
    drawing.over(() => out(printable(shown), printable(kept)));
  };
  // The driver's state, once it is wired: a cleanup notice names its batch's pull request from it.
  let stateOf: () => State;
  // A command holds the store's write lock for a moment: a write of serve's own that finds it taken
  // says so once, waits a pass and goes again, never ends serve; a spell that lasts says
  // so again every BUSY_REMINDER_MS. False when a stop ended the retry: the write is lost, and the
  // next serve finds it undone.
  const retried = async <T>(write: () => T | Promise<T>): Promise<{ done: T } | undefined> => {
    let busySince: number | undefined;
    let reminded = 0;
    for (;;) {
      try {
        return { done: await write() };
      } catch (error) {
        if (!isSqliteBusy(error)) throw error;
        const now = clock().getTime();
        if (busySince === undefined) {
          busySince = now;
          say('the database is busy, another command holds its write lock; trying again');
        } else {
          const due = Math.floor((now - busySince) / BUSY_REMINDER_MS);
          if (due > reminded) {
            reminded = due;
            say(
              `the database is busy for ${(reminded * BUSY_REMINDER_MS) / 60_000} minutes, another command holds its write lock; still trying`,
            );
          }
        }
        await wait(intervalMs, signal);
        if (signal.aborted) return undefined;
      }
    }
  };
  const whenFree = async (write: () => void): Promise<boolean> =>
    (await retried(write)) !== undefined;
  // The start's own writes, before the loop: a stop that ends the retry is the stop of the start.
  const startWhenFree = async <T>(run: () => Promise<T>): Promise<T> => {
    const result = await retried(run);
    if (result === undefined) throw signal.reason;
    return result.done;
  };
  // The cleanup lines of a tick wait for the tick's lasting lines, so a cleanup follows the work it
  // cleans: the driver cleans a batch that ended inside the tick.
  const cleanups: string[] = [];
  const report = (notice: DriverNotice): void => {
    if (notice.kind === 'cleaned') cleanups.push(cleanedLine(notice, stateOf()));
    else if (notice.kind === 'waiting_for_evaluation') say(waitingLine(notice, stateOf()));
    else say(formatNotice(notice));
  };
  // The lock first: a second Cellar is refused before it touches the store or the state branch.
  let lock: DriverLock;
  // The settings it starts with, which the Brewery's files may change at any tick.
  const live = liveSettings(setup, shell.settings, clock);
  const started = live.counts();
  try {
    // The counts it runs with go in the holder file, for `foedrum status`.
    lock = shell.lock(setup.workRoot, { brewery: setup.brewery, owner: CELLAR_OWNER, ...started });
  } catch (error) {
    say(messageOf(error));
    return 1;
  }
  const opened: Opened = { lock };
  let polling: Promise<void> | undefined;
  // The read of the issues of foedrum.jsonc's schedules, every hour.
  let scheduling: HourlyPoller | undefined;
  // The passes that wait for the next tick to apply the effects of what they ordered.
  const waitingForTick: (() => void)[] = [];
  const settle = (passes: readonly (() => void)[]): void => {
    for (const each of passes) each();
  };
  // What a pass does at its wait for a tick. Once serve stops, no tick comes: a pass that reaches
  // its wait after that goes on at once.
  let awaitTick = (go: () => void): void => void waitingForTick.push(go);
  const ticksStopped = (): void => {
    awaitTick = (go) => go();
    settle(waitingForTick.splice(0));
  };
  let stopRuns: AbortController | undefined;
  let merged: MergedChecks | undefined;
  let reviewing: ReturnType<typeof createReviewRuns> | undefined;
  let fixing: ReturnType<typeof createFixRuns> | undefined;
  let beating: Promise<void> | undefined;
  let typing: Promise<void> | undefined;
  // How long the driver spent in each part of the tick underway, added up over the times it ran.
  const spent = new Map<string, LoopPart>();
  // The cleanups that ended since they were last said: one ends in a loop or in the pause between
  // two, so none is part of a loop.
  const cleaned: LoopPart[] = [];
  const spend = (told: LoopPart): void => {
    if (told.part === 'cleanup') {
      cleaned.push(told);
      return;
    }
    const { part, batchId, ms } = told;
    const key = JSON.stringify([part, batchId]);
    spent.set(key, {
      part,
      ...(batchId === undefined ? {} : { batchId }),
      ms: ms + (spent.get(key)?.ms ?? 0),
    });
  };
  try {
    drawing.start();
    // Before the setup that takes long, so no change made meanwhile goes unreported.
    live.watch();
    const {
      store,
      driver,
      reads,
      client,
      claims,
      claimant,
      baseOf,
      projects,
      pushes,
      checkTree,
      orderCheck,
      recipes,
    } = await wireDriver(
      setup,
      // The state branch's own lines go through `say` too: each ends the group before it.
      { ...shell, stateBranch: (store) => shell.stateBranch(store, say) },
      opened,
      {
        // The Cellar takes every free batch.
        takes: () => true,
        free: startWhenFree,
        // A wind-down a serve that ended another way left over, in the store or on the state branch,
        // is ended once the store is caught up, before the setup that takes long: this serve takes
        // orders as usual. One typed after the store opened is this serve's, since serve holds its
        // lock by then: its event is after the store's last at open and, after a restore, after the
        // events the restore brought in.
        starting: (store) => {
          const { recipes, repositories } = setup;
          const first = createCommandLog({ store, recipes, repositories });
          const opened = store.lastEventId();
          return async ({ decision }) => {
            const from =
              decision === 'restore'
                ? Math.max(opened, store.pushedThrough()?.eventId ?? 0)
                : opened;
            const typed = store.eventsAfter(from).some((e) => e.event.type === 'wind_down.started');
            if (first.state().windDown !== undefined && !typed) {
              await whenFree(() => void first.issue({ kind: 'end-wind-down' }, clock()));
            }
          };
        },
        say,
        report,
        doing: (what) => drawing.doing(doingWords(what), doingBatch(what)),
        drove: (batchId, ms) => spend({ part: 'drive', batchId, ms }),
        timed: spend,
        live: live.setup,
      },
    );
    // The commands a person types are the events after this one: no line for the history. Taken
    // before the fetch of origin's main, which can take long: a command typed meanwhile is said.
    let typedThrough = store.lastEventId();
    // Read by the timer beside the loop and at the end of each pass, one cursor for both: each
    // command is said once, in the order it was typed.
    const sayTyped = (): void => {
      // Read before the state: the state holds every batch these events name.
      const typed = store.eventsAfter(typedThrough);
      const lines = commandServeLines(
        driver.state(),
        typed.map(({ event }) => event),
      );
      // Moved once the state is read: a read that throws leaves these events to the next one.
      typedThrough = typed.at(-1)?.id ?? typedThrough;
      for (const line of lines) say(line);
    };
    stateOf = () => driver.state();
    // The batches it drives are those it holds that brew; each is led by its Brewery number, its
    // issue, its pull request and its batch total.
    const names = {
      brewery: setup.brewery,
      aliases: new Map(
        setup.repositories.flatMap(({ repo, alias }) =>
          alias === undefined ? [] : [[repo.toLowerCase(), alias] as const],
        ),
      ),
    };
    driving = () =>
      driver.held().flatMap((id) => {
        const state = driver.state();
        const batch = foldedBatch(state, id);
        if (batch.lane.kind !== 'brewing') return [];
        return [
          {
            id,
            lead: (at) => liveLead(state, batch, new Date(at), names),
            waitsFor: driver.evaluationAwaited(id),
            running: runningAttempts(batch),
            progressOf: (ref) => driver.progress(ref),
          },
        ];
      });
    // A second writer on the store, as a terminal command is.
    const log = createCommandLog({
      store,
      recipes,
      brewery: setup.brewery,
      get repositories() {
        return live.setup().repositories;
      },
    });
    leading = () => windDownLine(driver.state(), live.setup().intake.openOrders);
    // One run at a time in the Cellar, beside the ticks and the pass, stopped on every
    // way out of serve.
    stopRuns = new AbortController();
    const runs = stopRuns.signal;
    signal.addEventListener('abort', () => stopRuns?.abort(), { once: true });
    // Beside the loop, which writes the heartbeat once for each tick: a tick that outlasts what a
    // heartbeat counts for would read as no serve. A write that fails, a busy database too, is lost
    // for the next pause to write again: it never retries, so it neither outlasts `runs` nor says the
    // busy line the loop's own writes say.
    const timer = shell.timer;
    const beside = (ms: number, work: () => void): Promise<void> | undefined =>
      timer === undefined
        ? undefined
        : (async () => {
            while (!runs.aborted) {
              await timer(ms, runs);
              if (runs.aborted) continue;
              try {
                work();
              } catch {}
            }
          })();
    beating = beside(HEARTBEAT_MS, () => store.withTransaction((tx) => tx.putServeSeen(clock())));
    // Also beside the loop: a command typed while a poll or a tick runs is said within a few
    // seconds, not at the end of the pass. A read that fails leaves the cursor where it was: the
    // next read, this one's or the pass's, says what it missed.
    typing = beside(COMMAND_LINES_MS, sayTyped);
    // What a check of an open pull request reads, as the settings are now.
    const checked: Pick<ServeSetup, 'recipes' | 'checks' | 'repositories'> = {
      get recipes() {
        return live.setup().recipes;
      },
      get checks() {
        return live.setup().checks;
      },
      get repositories() {
        return live.setup().repositories;
      },
    };
    merged =
      shell.mergedTree === undefined
        ? undefined
        : createMergedChecks({
            log,
            clock,
            failed: (what, error) => say(formatIntakeNotice({ kind: 'failed', what, error })),
            run: mergedCheckRun({
              setup: checked,
              log,
              tree: shell.mergedTree,
              checkTree,
              clock,
            }),
            // Under the Brewery's cap on check steps, a run waits for a check slot.
            get slots() {
              return driver.checkSlots;
            },
            starts: driver.starts,
          });
    const issueOf = reviewedIssue({
      orderText: githubOrderText(reads, setup.brewery),
      orderCheck,
    });
    const reviewInputs = githubReviewInputs(reads);
    // Reviews and small fixes share one limit.
    const atOnce = (): number => live.setup().reviewConcurrency ?? DEFAULT_REVIEWS;
    reviewing =
      shell.reviewSession === undefined
        ? undefined
        : createReviewRuns({
            state: () => log.state(),
            record: (event) => whenFree(() => void log.issue({ kind: 'record', event }, clock())),
            clock,
            session: shell.reviewSession,
            inputs: async (batch, url, stopped) => {
              const brief = latestBrief(log.state(), batch.id).latest?.comment;
              return reviewInputs(url, await issueOf(batch, stopped), brief, stopped);
            },
            rules: (repo) => ({
              files: live.setup().houseYeast ?? [],
              keptIn: repositoryIn(live.setup(), repo)?.houseYeast ?? 'repo',
            }),
            settings: () => live.setup(),
            limit: () => atOnce() - (fixing?.sessions() ?? 0),
            signal: runs,
            failed: (what, error) => say(formatIntakeNotice({ kind: 'failed', what, error })),
          });
    fixing =
      shell.fixSession === undefined
        ? undefined
        : createFixRuns({
            state: () => log.state(),
            record: (key, result) => {
              const event = { type: 'effect.applied', key: effectKey.encode(key), result } as const;
              return whenFree(() => void log.issue({ kind: 'record', event }, clock()));
            },
            session: shell.fixSession,
            repository: (repo) => {
              const pushing = pushes.find((each) => sameRepo(each.repo, repo));
              const own = repositoryIn(live.setup(), repo);
              return pushing === undefined ? undefined : { ...pushing, testMap: own?.testMap };
            },
            settings: () => live.setup(),
            lines: () => live.setup().fixLines ?? DEFAULT_FIX_LINES,
            limit: () => atOnce() - (reviewing?.sessions() ?? 0),
            signal: runs,
            failed: (what, error) => say(formatIntakeNotice({ kind: 'failed', what, error })),
          });
    const drafts = githubPullRequestDrafts({ client, reads });
    const bases = baseChecks(checked, shell, pushes, merged, drafts.isDraft, () => log.state());
    // GitHub's rate limit holds requests until then: no pass starts before it.
    let pausedUntil = 0;
    const pausedBy = (error: unknown): void => {
      if (error instanceof GitHubRateLimited) {
        pausedUntil = Math.max(pausedUntil, error.until.getTime());
      }
    };
    const holding = heldIssues();
    const intakeWith = (settings: ServeSetup) => {
      const { defaultRecipe, intake, recipes, repositories } = settings;
      return createIntake({
        log,
        archived: () => archivedIds(setup.stateWorktree),
        brewery: setup.brewery,
        tracker: githubTargetTracker(reads),
        claims,
        claimant,
        authors: intake.users,
        repositories: intake.repositories,
        capacity: intake.capacity,
        limits: limitsOf(intake.openOrders, recipes, repositories),
        breweryRepositories: repositories,
        // Why it cannot brew a claimed order with no recipe label, which then waits.
        defaultRecipe: {
          name: defaultRecipe,
          refusal: (asked) => defaultRefusal(settings, asked),
        },
        pullRequestRecipe: settings.pullRequestRecipe,
        clock,
        report: (notice) => {
          if (notice.kind === 'failed') pausedBy(notice.error);
          // The issues a pass holds are said together at its end, one line for each reason.
          if (notice.kind === 'held') return holding.hold(notice);
          if (notice.kind === 'ordered') holding.release(notice);
          if (notice.kind === 'routed') {
            const state = log.state();
            return say(batchLine(state, foldedBatch(state, notice.batchId), 'routed'));
          }
          if (notice.kind === 'failed') {
            say(readFailureLine(notice, liveLines !== undefined), readFailureLine(notice, false));
          } else {
            say(formatIntakeNotice(notice));
          }
        },
        queued: holding.keep,
        bumps: {
          reads: githubBumpOrderReads(reads),
          repositories: intake.repositories.filter(
            ({ repo }) =>
              repositories.find((each) => each.repo === repo)?.orderDependabot !== false,
          ),
          guest: recipes.find(settings.pullRequestRecipe, askedFor(repositories)),
        },
        ...(shell.intakeDeadlineMs === undefined ? {} : { deadlineMs: shell.intakeDeadlineMs }),
        bases,
        baseOf,
        checks: githubCheckReader(reads, client),
        checkTestStep: (repo) => repositories.find((each) => each.repo === repo)?.ciTestStep,
        followsHandPushes: settings.barkeeperDecidesReady,
        reviews: githubReviewReader(reads),
        misses: {
          reader: githubMissReader(reads),
          repos: [setup.brewery, ...repositories.map(({ repo }) => repo)],
        },
        replies: githubIssueComments(reads),
        drafts,
        recipes,
        releases: githubReleaseReader(reads, client),
        // The next tick applies the effects of what the pass ordered, so an issue shows its Ordered
        // lane before the pass routes its batch: never beside a drive.
        ordered: () => new Promise<void>((resolve) => awaitTick(resolve)),
      });
    };
    let intakeFor = setup;
    let intake = intakeWith(intakeFor);
    // Beside the ticks as the pass is.
    scheduling = createSchedules({
      get schedules() {
        return live.setup().schedules;
      },
      issues: githubScheduleIssues(reads, client, setup.brewery),
      clock,
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      signal,
      asked: (issue, recipe) => learningAsked(log.state(), issue, recipe),
      opened: ({ recipe }, issue) => say(`opened the ${recipe} issue ${setup.brewery}#${issue}`),
      failed: (error) => {
        pausedBy(error);
        say(`the schedule check failed: ${messageOf(error)}`);
      },
    });
    // The pass underway, never awaited by a tick: a slow GitHub holds off no heartbeat.
    let nextPoll = Number.NEGATIVE_INFINITY;
    const poll = (): void => {
      const at = clock().getTime();
      if (polling !== undefined || at < nextPoll || at < pausedUntil) return;
      // Made anew for new settings, between passes: a pass keeps the ones it began with.
      if (intakeFor !== live.setup()) {
        intakeFor = live.setup();
        intake = intakeWith(intakeFor);
      }
      nextPoll = at + intakeFor.intake.pollEveryMs;
      polling = intake
        .poll()
        .catch((error: unknown) =>
          say(formatIntakeNotice({ kind: 'failed', what: 'a pass', error })),
        )
        .finally(() => {
          for (const line of holding.lines()) say(line);
          polling = undefined;
        });
    };
    say(`brewing for ${setup.brewery} in ${setup.workRoot}; Ctrl+C stops it`);
    for (const { what, fix } of setup.unscheduled) say(`${what}: ${fix}`);
    // Said, never refused: code behind main, or a main that could not be asked, does not stop serve.
    const behind = await shell.behind?.(signal, store);
    if (behind !== undefined) say(behind);
    // The first tick loses these attempts, and schedules each again without a person.
    const cutOff = cutOffLine(driver.state(), driver.started.expired);
    if (cutOff !== undefined) say(cutOff);
    // At the start, then what new settings add: a line said already is not said again.
    let outside: readonly string[] = [];
    const sayOutside = (): void => {
      const lines = outsideSandboxLines(live.setup());
      for (const line of lines) if (!outside.includes(line)) say(line);
      outside = lines;
    };
    sayOutside();
    // What a person must know is what changed between two ticks.
    let seen = driver.state();
    const history = store.eventsAfter(0);
    const past = history.map(({ event }) => event);
    const announced = announcedIn(past);
    // What each pass says a batch got Stuck for comes from the events stored since the pass before,
    // not from the lane at its end, which a command that resumed the batch meanwhile has changed.
    // Its own fold and cursor, from the same events: the state of `driver` may hold more.
    let stopped = fold(past);
    let stoppedThrough = history.at(-1)?.id ?? 0;
    // Tells the engineer what waits on them, while this machine names a command for it. One notifier
    // for all of serve: what it holds outlives a change of the command or the quiet hours.
    let notify: NonNullable<ServeSetup['notify']>;
    let notifier: ReturnType<typeof createNotifier> | undefined;
    const tellWaiting = async (state: State, last = false): Promise<void> => {
      const named = live.setup().notify;
      if (named === undefined || shell.notify === undefined) return;
      notify = named;
      notifier ??= createNotifier({
        get command() {
          return notify.command;
        },
        get quietHours() {
          return notify.quietHours;
        },
        // The Brewery's root, two folders above its store.
        cwd: dirname(dirname(setup.store)),
        exec: shell.notify,
        clock,
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        say,
      });
      const waits = waitingIn(state, {
        brewery: setup.brewery,
        hostname: setup.github.hostname,
        recipes,
        repositories: live.setup().repositories,
      }).filter(({ key }) => !state.effects.has(key));
      for (const each of waits) notifier.add(each);
      const keys = new Set(waits.map(({ key }) => key));
      // Recorded once its message goes, so what is still held when serve stops is told by the next.
      for (const { key } of notifier.pass((each) => keys.has(each.key), last)) {
        const event = { type: 'effect.applied', key, result: null } as const;
        await whenFree(() => void log.issue({ kind: 'record', event }, clock()));
      }
    };
    // Whether serve stopped because the wind-down it was asked for is over.
    let windDownOver = false;
    // The polls return before their work ends: what they take is the time they hold the loop.
    const polled = (part: LoopPart['part'], parts: LoopPart[], run: () => void): void => {
      const from = clock().getTime();
      run();
      parts.push({ part, ms: clock().getTime() - from });
    };
    // A cleanup of more than 60 s is a slow loop of its own, said and recorded where it ended.
    const sayLongCleanups = async (): Promise<void> => {
      for (const part of cleaned.splice(0)) {
        const slow = slowLoopOf({ at: clock(), ms: part.ms, parts: [part] });
        if (slow === undefined) continue;
        say(slowLoopLine(slow));
        await whenFree(() => store.withTransaction((tx) => tx.putSlowLoop(slow)));
      }
    };
    // Reads the files each batch works with, before the tick decides anything for one: a batch
    // whose files cannot be read waits, said once for each reason, and the next tick reads again.
    const sayWaits = waitSayer(say);
    const readProjects = async (): Promise<void> => {
      const state = driver.state();
      await projects.readFor(state, signal);
      for (const id of state.batches.keys()) {
        sayWaits(id, `batch ${id}`, projects.unread(state, id));
      }
    };
    // The counts in force, as the driver has them.
    let applied = started;
    // What the holder file records, apart from `applied`: a write that failed is made again.
    let recorded = started;
    let failure: string | undefined;
    while (!signal.aborted) {
      const loopFrom = clock().getTime();
      const parts: LoopPart[] = [];
      spent.clear();
      for (const line of live.look()) say(line);
      sayOutside();
      const wanted = live.counts();
      if (wanted.checkConcurrency !== applied.checkConcurrency) {
        driver.setCheckConcurrency(wanted.checkConcurrency);
      }
      applied = wanted;
      if (wanted !== recorded) {
        // The holder file only tells `foedrum status`: a write that fails stops no run, and is
        // tried again at the next tick, saying nothing more while it fails the same way.
        try {
          lock.record(wanted);
          recorded = wanted;
          failure = undefined;
        } catch (error) {
          const line = `the holder file could not record the counts: ${messageOf(error)}`;
          if (line !== failure) say(line);
          failure = line;
        }
      }
      polled('intake poll', parts, poll);
      // The schedules' read keeps the part's name, which stored slow loops hold.
      polled('rack poll', parts, () => {
        if (clock().getTime() < pausedUntil) return;
        scheduling?.poll();
      });
      polled('merged checks poll', parts, () => merged?.poll(runs));
      // Starts them and no more, so it takes the loop no time worth naming.
      reviewing?.poll();
      fixing?.poll();
      // Only a pass that waited before the tick began: its effects run after this tick's drive.
      const waited = waitingForTick.splice(0);
      // What `foedrum status` reads to tell a serve that runs from none, also while it only waits.
      const alive = await whenFree(() => store.withTransaction((tx) => tx.putServeSeen(clock())));
      if (!alive) {
        settle(waited);
        break;
      }
      await readProjects();
      const tickFrom = clock().getTime();
      try {
        await drawing.lively(undefined, () => tick(driver, report));
      } finally {
        settle(waited);
        parts.push({ part: 'tick', ms: clock().getTime() - tickFrom });
      }
      sayTyped();
      const now = driver.state();
      const stored = store.eventsAfter(stoppedThrough);
      const told = stopsIn(
        stopped,
        stored.map(({ event }) => event),
      );
      stopped = told.state;
      stoppedThrough = stored.at(-1)?.id ?? stoppedThrough;
      // A cleanup's line is a plain one: it ends its batch's group.
      const lines = [...lastingBatchLines(seen, now, announced, told.stops), ...cleanups.splice(0)];
      for (const line of lines) say(line);
      await sayLongCleanups();
      seen = now;
      await tellWaiting(now);
      // The pause below is no part of the loop.
      parts.push(...spent.values());
      const slow = slowLoopOf({ at: clock(), ms: clock().getTime() - loopFrom, parts });
      if (slow !== undefined) {
        say(slowLoopLine(slow));
        await whenFree(() => store.withTransaction((tx) => tx.putSlowLoop(slow)));
      }
      if (signal.aborted) break;
      // A wind-down ends with serve's stop, once no batch brews.
      if (now.windDown !== undefined && brewingCount(now, live.setup().intake.openOrders) === 0) {
        // No serve may follow for a long time: what is held goes now.
        await tellWaiting(now, true);
        await notifier?.settled();
        windDownOver = true;
        break;
      }
      // A quiet Cellar says it is alive now and then, never at each tick; where a live line moves,
      // it needs no such line.
      if (liveLines === undefined && clock().getTime() - saidAt >= ALIVE_MS) {
        say(`still running for ${setup.brewery}`);
      }
      await drawing.pause(intervalMs);
    }
    // The cleanup under way ends, under the live line that names it; the batches after it are
    // cleaned by the next start's repair.
    await driver.cleaning(true);
    for (const line of cleanups.splice(0)) say(line);
    await sayLongCleanups();
    // The live line goes before the last line, so the last lines on screen are the lasting ones.
    await drawing.stop();
    // Its deadline bounds the wait; a pass that waits for a tick gets none.
    ticksStopped();
    await polling;
    // Its end comes after the pass underway settled: that pass still found the wind-down in force
    // and claimed, ordered and routed nothing.
    const windDownEnded =
      windDownOver && (await whenFree(() => void log.issue({ kind: 'end-wind-down' }, clock())));
    say(windDownEnded ? 'stopped: nothing brews, as the wind-down asked' : 'stopped');
    return 0;
  } catch (error) {
    // A call the stop itself ended, such as gh reading the login at the start, is a stop.
    if (signal.aborted && error === signal.reason) {
      say('stopped');
      return 0;
    }
    say(messageOf(error));
    return 1;
  } finally {
    await drawing.stop();
    // The run on a merged tree is stopped first; it and the pass underway write to the store until
    // they settle.
    stopRuns?.abort();
    live.stop();
    ticksStopped();
    await polling;
    await scheduling?.settled();
    await merged?.settled();
    await reviewing?.settled();
    await fixing?.settled();
    await beating;
    await typing;
    // Also where serve ends on an error: no cleanup runs past the lock.
    await opened.driver?.cleaning(true);
    // Closing the driver stops its runs and lets the lock go; without one, the lock goes here.
    try {
      closeOpened(opened);
    } finally {
      shell.awake?.release();
    }
  }
};
