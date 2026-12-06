// `foedrum serve`, the Cellar (ADR 0063): takes the driver lock `cellar`, opens the driver on the
// wiring it shares with `foedrum brew` (driver-wiring.ts), ticks it until Ctrl+C, or until a
// wind-down leaves no batch brewing (ADR 0472), with the intake polling beside the ticks
// (ADR 0068), and closes it all again. The machine comes in through
// `ServeShell`; serve-main.ts gives it the real one. On a terminal (the shell gives one) it keeps a
// live line of the batches it drives, as `foedrum brew` does of its batch (ADR 0427).

import type { ClaudeAttemptPlan } from '../brewers/claude-runner.ts';
import type { BaseCheckRepository } from '../engine/base-check.ts';
import type { WorktreeMerge } from '../engine/base-merge.ts';
import { brewedMs } from '../engine/brewed-time.ts';
import type { AttemptStart, BrewerRunner } from '../engine/brewer-runner.ts';
import { saidAs } from '../engine/claim-orders.ts';
import { createCommandLog } from '../engine/command-log.ts';
import type { EngineCommand } from '../engine/decide.ts';
import type { DriverNotice } from '../engine/driver.ts';
import type { DriverLock, DriverLockOptions } from '../engine/driver-lock.ts';
import { effectKey } from '../engine/effect-key.ts';
import type { EventStore } from '../engine/event-store.ts';
import { type Batch, foldedBatch, type State } from '../engine/fold.ts';
import { createIntake, type IntakeNotice } from '../engine/intake.ts';
import { limitsOf } from '../engine/limits.ts';
import { createMergedChecks, type MergedChecks, mergedCheckStep } from '../engine/merged-checks.ts';
import type { BranchPush, PullRequestRepository } from '../engine/pull-request-actions.ts';
import { createRackSchedule, type RackSchedule } from '../engine/rack-schedule.ts';
import { archivedIds, type StateBranch } from '../engine/state-branch-git.ts';
import { brewingCount, windDownLine } from '../engine/wind-down.ts';
import { githubCheckReader } from '../github/checks.ts';
import { GitHubRateLimited } from '../github/client.ts';
import { githubRackIssues } from '../github/rack-issues.ts';
import { githubReleaseReader } from '../github/releases.ts';
import { githubReviewReader } from '../github/reviews.ts';
import { githubTargetTracker } from '../github/tracker.ts';
import { messageOf } from '../platform/errors.ts';
import type { AwakeHold } from '../platform/keep-awake.ts';
import type { ExecProcess } from '../platform/processes.ts';
import { CELLAR_OWNER } from '../schemas/commands.ts';
import type { AttemptWorktrees } from '../workspace/attempt-worktrees-git.ts';
import type { Git } from '../workspace/git.ts';
import type { CommitTree, MergedTree } from '../workspace/merge-tree-git.ts';
import { closeOpened, type Opened, tick, wireDriver } from './driver-wiring.ts';
import { createLiveLine, type LiveBatch, runningAttempts } from './live-line.ts';
import { mergedCheckRun } from './merged-check-run.ts';
import { printable } from './run.ts';
import { defaultRefusal, type ServeRepository, type ServeSetup } from './serve-config.ts';
import {
  cleanedLine,
  cutOffLine,
  heldIssues,
  lastingLines,
  readFailureLine,
} from './serve-lines.ts';

/** The terminal `foedrum brew` and `foedrum serve` keep a live line on (ADR 0174, ADR 0427). */
export interface LiveTerminal {
  /** The frames of the moving mark this terminal shows properly; a braille one may take two columns (ADR 0453). */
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

/** What serve needs from the machine. */
export interface ServeShell {
  /** Prints one line. */
  out: (line: string) => void;
  /** Aborts on Ctrl+C: serve stops after the tick underway. */
  signal: AbortSignal;
  clock: () => Date;
  /** Waits `ms`, or less once `signal` aborts. */
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
  lock: (workRoot: string, options: DriverLockOptions) => DriverLock;
  /** Opens the event store at `path`, making it when missing. */
  openStore: (path: string) => EventStore;
  /** The state branch; one without the archive's moves runs no rack action (ADR 0383). */
  stateBranch: (
    store: EventStore,
  ) => Pick<StateBranch, 'start' | 'flush'> &
    Partial<Pick<StateBranch, 'shelve' | 'dates' | 'drop'>>;
  /**
   * The attempt worktrees of a repository, making its managed clone first; `recreate` gives a
   * resumed attempt the worktree its session ran in back (ADR 0117), and `tip` reads the commit its
   * branch is at (ADR 0478).
   */
  worktrees: (
    repository: ServeRepository,
  ) => Promise<
    Pick<AttemptWorktrees, 'root' | 'create' | 'recreate' | 'tip' | 'checkout' | 'clean' | 'fetch'>
  >;
  /**
   * The pushes of the openPullRequest action (ADR 0071), from the clone the repository's
   * worktrees are added to: the user's, or the managed one.
   */
  push: (repository: ServeRepository) => BranchPush;
  /**
   * The merge of the base into the worktree of a batch's last check (ADR 0164), in the clone the
   * repository's worktrees are added to.
   */
  merge: (repository: ServeRepository) => WorktreeMerge;
  /**
   * The merge-tree of an open pull request's head and its base's tip (ADR 0198), in the clone the
   * repository's worktrees are added to; absent, no open pull request is checked.
   */
  mergeTree?: (repository: ServeRepository) => BaseCheckRepository['mergeTree'];
  /**
   * A worktree of an open pull request's merged tree, for the checks on it (ADR 0203), in a git
   * directory of Foedrum's own with the clone's objects; absent, no checks run on one.
   */
  mergedTree?: (repository: ServeRepository) => MergedTree;
  /**
   * A scratch worktree of a commit, where a Brett attempt's mutants run (ADR 0313), in a git
   * directory of Foedrum's own with the clone's objects; absent, no mutant runs.
   */
  commitTree?: (repository: ServeRepository) => CommitTree;
  /** The brewer runner: `claudeBrewerRunner` with `claude` and the plans. */
  runner: (
    claude: string,
    plan: (start: AttemptStart) => Promise<ClaudeAttemptPlan>,
  ) => BrewerRunner;
  /** The process runner the check steps' commands run through (ADR 0069). */
  exec: ExecProcess;
  /** The process runner a repository's setup runs through: the check sandbox, network kept (ADR 0158). */
  setup: ExecProcess;
  /** The process runner gh runs through, for GitHub (ADR 0073). */
  gh: ExecProcess;
  /** git, for the commits red proofs and the testsUnchanged guard read (ADR 0078). */
  git: Git;
  /** How long an intake pass may take; default half the batch lease (ADR 0050). */
  intakeDeadlineMs?: number;
  /** How long between ticks; default 5 s, `INTERVAL_MS` (ADR 0250). */
  intervalMs?: number;
  /** Holds the machine awake while an attempt runs (ADR 0195); absent, nothing does. */
  awake?: AwakeHold;
  /** Present only where `brew` and `serve` keep a live line (ADR 0174, ADR 0427). */
  terminal?: LiveTerminal;
  /**
   * Fetches origin's main into the checkout of Foedrum's code and gives the line that says how far the
   * checkout is behind it, or why the fetch failed; nothing when it is not behind. Present only
   * where `serve` runs (ADR 1376); absent, serve says nothing of it. Its git stops with `signal`.
   */
  behind?: (signal?: AbortSignal) => Promise<string | undefined>;
}

/** The interval between the ticks of the commands that run the driver, serve's own (ADR 0250). */
export const INTERVAL_MS = 5000;

/** How long `foedrum serve` is quiet before it says it still runs (ADR 0346). */
const ALIVE_MS = 60_000;

/** A command as a notice names it: its kind, and its batch when it has one. */
const commandName = (command: EngineCommand): string => {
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
    case 'cleaned': {
      const { done, kept, failed } = notice.report;
      // An attempt's worktree and branch, counted: the batch's path names each (ADR 0272).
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

/** An intake's notice as one line (ADR 0068). */
export const formatIntakeNotice = (notice: IntakeNotice): string => {
  switch (notice.kind) {
    case 'ordered':
      return `ordered ${notice.repo}#${notice.issue} as batch ${notice.batchId}`;
    case 'routed':
      return `routed batch ${notice.batchId} to the recipe ${notice.recipe}`;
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
 * The repositories whose open pull requests each intake pass checks against their base (ADR 0198):
 * every one when the shell can merge-tree, which every git Foedrum runs on can (ADR 0200); else none.
 */
const baseChecks = (
  setup: ServeSetup,
  shell: ServeShell,
  pushes: readonly PullRequestRepository[],
  merged: MergedChecks | undefined,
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
            // The checks on the merged tree, of a batch whose recipe has them (ADR 0203).
            ...(merged === undefined
              ? {}
              : {
                  checks: {
                    wants: (batch: Batch) =>
                      mergedCheckStep(setup.recipes, setup.checks, batch) !== undefined,
                    due: merged.due,
                  },
                }),
          },
        ];
  });
};

/** Runs the Cellar until `shell.signal` aborts; the exit code: 0 stopped, 1 failed. */
export const runServe = async (setup: ServeSetup, shell: ServeShell): Promise<number> => {
  const { out, signal, clock, wait, intervalMs = INTERVAL_MS, terminal } = shell;
  const startedAt = clock().getTime();
  // The live line, on a terminal: one part for each batch the driver drives (ADR 0427).
  let driving: () => LiveBatch[] = () => [];
  // What the line says first while the Brewery winds down (ADR 0472).
  let leading: () => string | undefined = () => undefined;
  const drawing = createLiveLine({
    terminal,
    signal,
    clock,
    wait,
    batches: () => driving(),
    lead: () => leading(),
  });
  // Notices may carry text a model wrote: never a control character on the terminal. A lasting
  // line goes over the live line (ADR 0427).
  let saidAt = startedAt;
  const say = (line: string): void => {
    saidAt = clock().getTime();
    drawing.over(() => out(printable(`foedrum serve: ${line}`)));
  };
  // The driver's state, once it is wired: a cleanup notice names its batch's pull request from it.
  let stateOf: () => State;
  // The cleanup lines of a tick wait for the tick's lasting lines, so a cleanup follows the work it
  // cleans (ADR 0434): the driver cleans a batch that ended inside the tick.
  const cleanups: string[] = [];
  const report = (notice: DriverNotice): void => {
    if (notice.kind === 'cleaned') cleanups.push(cleanedLine(notice, stateOf()));
    else say(formatNotice(notice));
  };
  // The lock first: a second Cellar is refused before it touches the store or the state branch.
  let lock: DriverLock;
  try {
    // The cap it runs with goes in the holder file, for `foedrum status` (ADR 1399).
    lock = shell.lock(setup.workRoot, {
      brewery: setup.brewery,
      owner: CELLAR_OWNER,
      ...(setup.checkConcurrency === undefined ? {} : { checkConcurrency: setup.checkConcurrency }),
    });
  } catch (error) {
    say(messageOf(error));
    return 1;
  }
  const opened: Opened = { lock };
  let polling: Promise<void> | undefined;
  // The read of the rack issues, every hour where the Brewery has a rack recipe (ADR 0387).
  let racking: RackSchedule | undefined;
  // The passes that wait for the next tick to apply the effects of what they ordered (ADR 0316).
  const waitingForTick: (() => void)[] = [];
  const settle = (passes: readonly (() => void)[]): void => {
    for (const each of passes) each();
  };
  // Once serve stops, no tick comes: a pass that reaches its wait after that goes on at once.
  let stopping = false;
  const ticksStopped = (): void => {
    stopping = true;
    settle(waitingForTick.splice(0));
  };
  let stopRuns: AbortController | undefined;
  let merged: MergedChecks | undefined;
  try {
    drawing.start();
    const { store, driver, reads, client, claims, claimant, pushes, checkTree } = await wireDriver(
      setup,
      shell,
      opened,
      {
        // The Cellar takes every free batch (ADR 0044).
        takes: () => true,
        // A wind-down a serve that ended another way left over, in the store or on the state branch,
        // is ended once the store is caught up, before the setup that takes long: this serve takes
        // orders as usual. One typed after the store opened is this serve's, since serve holds its
        // lock by then: its event is after the store's last at open and, after a restore, after the
        // events the restore brought in (ADR 0472).
        starting: (store) => {
          const first = createCommandLog({ store, recipes: setup.recipes });
          const opened = store.lastEventId();
          return ({ decision }) => {
            const from =
              decision === 'restore'
                ? Math.max(opened, store.pushedThrough()?.eventId ?? 0)
                : opened;
            const typed = store.eventsAfter(from).some((e) => e.event.type === 'wind_down.started');
            if (first.state().windDown !== undefined && !typed) {
              first.issue({ kind: 'end-wind-down' }, clock());
            }
          };
        },
        say,
        report,
      },
    );
    stateOf = () => driver.state();
    // The batches it drives are those it holds that brew; each is led by its Brewery number and the
    // time its attempts brewed (ADR 0427, ADR 1210).
    driving = () =>
      driver.held().flatMap((id) => {
        const batch = foldedBatch(driver.state(), id);
        if (batch.lane.kind !== 'brewing') return [];
        return [
          {
            number: saidAs(driver.state(), batch),
            brewedMs: (at) => brewedMs(batch, at) ?? 0,
            running: runningAttempts(batch),
            progressOf: (ref) => driver.progress(ref),
          },
        ];
      });
    // A second writer on the store, as a terminal command is (ADR 0044).
    const log = createCommandLog({ store, recipes: setup.recipes });
    leading = () => windDownLine(driver.state(), setup.intake.openOrders);
    // One run at a time in the Cellar, beside the ticks and the pass (ADR 0203), stopped on every
    // way out of serve.
    stopRuns = new AbortController();
    const runs = stopRuns.signal;
    signal.addEventListener('abort', () => stopRuns?.abort(), { once: true });
    merged =
      shell.mergedTree === undefined
        ? undefined
        : createMergedChecks({
            log,
            clock,
            failed: (what, error) => say(formatIntakeNotice({ kind: 'failed', what, error })),
            run: mergedCheckRun({ setup, log, tree: shell.mergedTree, checkTree, clock }),
            // Under the Brewery's cap on check steps, a run waits for a check slot (ADR 0539).
            ...(driver.checkSlots === undefined
              ? {}
              : { slots: driver.checkSlots, starts: driver.starts }),
          });
    const bases = baseChecks(setup, shell, pushes, merged);
    // GitHub's rate limit holds requests until then: no pass starts before it (ADR 0052).
    let pausedUntil = 0;
    const pausedBy = (error: unknown): void => {
      if (error instanceof GitHubRateLimited) {
        pausedUntil = Math.max(pausedUntil, error.until.getTime());
      }
    };
    const holding = heldIssues();
    // Why the default recipe cannot brew a claimed order with no recipe label, which then waits (ADR 0449).
    const refusal = defaultRefusal(setup);
    const intake = createIntake({
      log,
      archived: () => archivedIds(setup.stateWorktree),
      brewery: setup.brewery,
      tracker: githubTargetTracker(reads),
      claims,
      claimant,
      authors: setup.intake.users,
      repositories: setup.intake.repositories,
      capacity: setup.intake.capacity,
      limits: limitsOf(setup.intake.openOrders, setup.recipes),
      defaultRecipe: { name: setup.defaultRecipe, ...(refusal === undefined ? {} : { refusal }) },
      clock,
      report: (notice) => {
        if (notice.kind === 'failed') pausedBy(notice.error);
        // The issues a pass holds are said together at its end, one line for each reason (ADR 1210).
        if (notice.kind === 'held') return holding.hold(notice);
        if (notice.kind === 'ordered') holding.release(notice);
        say(
          notice.kind === 'failed'
            ? readFailureLine(notice, terminal !== undefined)
            : formatIntakeNotice(notice),
        );
      },
      ...(shell.intakeDeadlineMs === undefined ? {} : { deadlineMs: shell.intakeDeadlineMs }),
      bases,
      checks: githubCheckReader(reads, client),
      reviews: githubReviewReader(reads),
      releases: githubReleaseReader(reads, client),
      // The next tick applies the effects of what the pass ordered, so an issue shows its Ordered
      // lane before the pass routes its batch: never beside a drive (ADR 0316).
      ordered: () =>
        stopping ? Promise.resolve() : new Promise((resolve) => waitingForTick.push(resolve)),
    });
    // Beside the ticks as the pass is; a Brewery without a rack recipe gets no rack issue (ADR 0387).
    const rack = setup.recipes.find('rack');
    racking =
      rack === undefined
        ? undefined
        : createRackSchedule({
            issues: githubRackIssues(reads, client, setup.brewery),
            oldest: () => {
              const times = [...log.state().batches.values()].flatMap(({ orderedAt }) =>
                orderedAt === undefined ? [] : [orderedAt],
              );
              return times.sort()[0];
            },
            rack,
            clock,
            signal,
            opened: (issue) => say(`opened the rack issue ${setup.brewery}#${issue}`),
            failed: (error) => {
              pausedBy(error);
              say(`the rack check failed: ${messageOf(error)}`);
            },
          });
    // The pass underway, never awaited by a tick: a slow GitHub holds off no heartbeat (ADR 0068).
    let nextPoll = Number.NEGATIVE_INFINITY;
    const poll = (): void => {
      const at = clock().getTime();
      if (polling !== undefined || at < nextPoll || at < pausedUntil) return;
      nextPoll = at + setup.intake.pollEveryMs;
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
    // Said, never refused: a checkout behind origin/main, or a fetch that failed, does not stop serve (ADR 1376).
    const behind = await shell.behind?.(signal);
    if (behind !== undefined) say(behind);
    // The first tick loses these attempts, and schedules each again without a person (ADR 0529).
    const cutOff = cutOffLine(driver.state(), driver.started.expired);
    if (cutOff !== undefined) say(cutOff);
    // Elsewhere a check runs in an OS sandbox of its own (ADR 0076).
    if (setup.unsandboxedChecks && setup.checks.any()) {
      say(
        'check steps run outside an OS sandbox on native Windows: their commands can run code a brewer wrote, with network and home-folder access (ADR 0076)',
      );
    }
    // A setup runs before brewer attempts too, so also where no recipe has a check step (ADR 0163).
    if (setup.unsandboxedChecks) {
      for (const { repo } of setup.repositories.filter((repository) => repository.setup)) {
        say(
          `${repo}'s setup runs outside an OS sandbox on native Windows, before brewer attempts and check steps: it can run code a brewer wrote, with network and home-folder access (ADR 0163)`,
        );
      }
    }
    // What a person must know is what changed between two ticks (ADR 0434).
    let seen = driver.state();
    const announced = new Set<string>();
    // Whether serve stopped because the wind-down it was asked for is over (ADR 0472).
    let windDownOver = false;
    while (!signal.aborted) {
      poll();
      if (clock().getTime() >= pausedUntil) racking?.poll();
      merged?.poll(runs);
      // Only a pass that waited before the tick began: its effects run after this tick's drive.
      const waited = waitingForTick.splice(0);
      // What `foedrum status` reads to tell a serve that runs from none, also while it only waits (ADR 1376).
      store.withTransaction((tx) => tx.putServeSeen(clock()));
      try {
        await drawing.lively(undefined, () => tick(driver, report));
      } finally {
        settle(waited);
      }
      const now = driver.state();
      for (const line of [...lastingLines(seen, now, announced), ...cleanups.splice(0)]) say(line);
      seen = now;
      if (signal.aborted) break;
      // A wind-down ends with serve's stop, once no batch brews (ADR 0472).
      if (now.windDown !== undefined && brewingCount(now, setup.intake.openOrders) === 0) {
        windDownOver = true;
        break;
      }
      // A quiet Cellar says it is alive now and then, never at each tick (ADR 0346); where a live
      // line moves, it needs no such line (ADR 0427).
      if (terminal === undefined && clock().getTime() - saidAt >= ALIVE_MS) {
        say(`still running for ${setup.brewery}`);
      }
      await drawing.pause(intervalMs);
    }
    // The live line goes before the last line, so the last lines on screen are the lasting ones.
    await drawing.stop();
    // Its deadline bounds the wait; a pass that waits for a tick gets none.
    ticksStopped();
    await polling;
    // Its end comes after the pass underway settled: that pass still found the wind-down in force
    // and claimed, ordered and routed nothing (ADR 0472).
    if (windDownOver) log.issue({ kind: 'end-wind-down' }, clock());
    say(windDownOver ? 'stopped: nothing brews, as the wind-down asked' : 'stopped');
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
    ticksStopped();
    await polling;
    await racking?.settled();
    await merged?.settled();
    // Closing the driver stops its runs and lets the lock go; without one, the lock goes here.
    try {
      closeOpened(opened);
    } finally {
      shell.awake?.release();
    }
  }
};
