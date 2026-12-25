// The real brewer runner: runs an attempt as one `claude` process with the runner's own settings
// file, its prompt on stdin, inside a Job Object on Windows, and reads its stream line by line. What
// it saw goes through settleAttempt, as with the fake. The rules are
// docs/design/recipes/how-a-brewer-runs.md's.

import {
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { passed, settleReadings } from '../checks/gravity.ts';
import { lockfileRefreshes, refreshLockfiles } from '../checks/lockfile.ts';
import { readingOn, runLine, runSetup, type SetupRun } from '../checks/setup.ts';
import { attemptKey } from '../engine/attempt-key.ts';
import type { Env } from '../engine/brewer-env.ts';
import {
  type AttemptEnd,
  type AttemptFacts,
  type AttemptLimits,
  type AttemptStart,
  type BrewerRunner,
  type CommitsScanned,
  type CommitsSeen,
  type InputSize,
  type ProcessExit,
  scannedEnding,
  settleAttempt,
} from '../engine/brewer-runner.ts';
import type { Ending } from '../engine/decide.ts';
import { placesChecked, type ReadFiles, type ReviewedTree } from '../engine/finding-places.ts';
import { type PlanRepository, type ReadPaths, touchesChecked } from '../engine/plan-touches.ts';
import type { AttemptProgress } from '../engine/supervisor.ts';
import { addUsage, NO_USAGE } from '../engine/usage.ts';
import { type BoundedRead, readOutDocFile } from '../platform/bounded-read.ts';
import { errorCode, lastLine, messageOf } from '../platform/errors.ts';
import { pathInside } from '../platform/paths.ts';
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  type ExecProcess,
  type StreamProcess,
  type StreamResult,
  streamProcess,
  type Timers,
} from '../platform/processes.ts';
import type { AttemptSettings } from '../schemas/attempt-settings.ts';
import type {
  AttemptReads,
  GravityReading,
  HeardComments,
  Receipt,
  Usage,
} from '../schemas/events.ts';
import type { HouseYeastSelection } from '../schemas/house-yeast.ts';
import {
  type BaseMerge,
  type ChangedPaths,
  type CountCommits,
  changedPaths,
  countCommits,
  type ScanCommits,
  scanAttemptCommits,
} from '../workspace/attempt-commits-git.ts';
import type { OwnRemote } from '../workspace/clone-git.ts';
import { readFilesAt } from '../workspace/finding-files-git.ts';
import { type Git, runGit } from '../workspace/git.ts';
import { type BranchCommit, openBranchCommit } from '../workspace/merge-tree-git.ts';
import { readPathsAt } from '../workspace/plan-paths-git.ts';
import { type AttemptSystemPrompt, outDocCopyOf } from './attempt-session.ts';
import {
  type AttemptPermissions,
  attemptSettings,
  writeAttemptSettings,
} from './attempt-settings.ts';
import { type ClaudeCall, claudeArgs } from './claude-command.ts';
import { cut, readClaudeStream, type StreamFacts, type StreamReader } from './claude-stream.ts';
import type { BrewerPrompt } from './prompt.ts';
import {
  afterSendBack,
  type Ran,
  type SendBackPlan,
  sendBackLines,
  sendBackMessage,
} from './send-back.ts';

/** Everything one attempt needs, prepared by the engine (its worktree, prompt and session). */
export interface ClaudeAttemptPlan {
  /** The attempt's worktree; the out doc's path is relative to it. */
  cwd: string;
  /** The brewer's environment (buildBrewerEnv). */
  env: NodeJS.ProcessEnv;
  /** Only a prompt from assembleBrewerPrompt; it goes on stdin. */
  prompt: BrewerPrompt;
  /** Each input of the prompt and its size in characters, in the prompt's order. */
  inputSizes?: readonly InputSize[];
  call: Omit<ClaudeCall, 'settingsFile'>;
  permissions: AttemptPermissions;
  /** Where the runner writes the attempt's settings file. */
  settingsFile: string;
  /**
   * The engine's fixed rules, which the runner writes to their file and passes with
   * `--append-system-prompt-file`; every plan `planAttempt` makes has them.
   */
  systemPrompt?: AttemptSystemPrompt;
  /**
   * For a brewer that produces commits: the clone its worktree was added to and the attempt's
   * branch, where its commits are counted, never what its worktree says; and the merges of the
   * base the ledger recorded for the batch, which the count leaves out.
   */
  commits?: { clone: string; branch: string; baseMerges: readonly BaseMerge[] };
  /**
   * The repository's setup: the runner runs it in the worktree before claude starts, in the checks'
   * environment, killed before the attempt's deadline.
   */
  setup?: { run: SetupRun; deadlineAt: string; env: Env };
  /**
   * For a brewer with checks before its end: the repository's quick checks, run once
   * its session ended done with commits, and a failure sent back to that session once.
   */
  sendBack?: SendBackPlan;
  /**
   * For a brewer that produces commits in a batch that waited for a release: its repository as
   * Foedrum's own git directories reach it, and the setup's environment and the attempt's
   * deadline, under which the lockfiles its commits left behind are refreshed and committed
   * once it ends succeeded.
   */
  refresh?: { own: OwnRemote; deadlineAt: string; env: Env; unsandboxed: boolean };
  /** The house-yeast rules the plan gave the brewer, which its end records. */
  houseYeast?: HouseYeastSelection;
  /** The highest comment id per issue the prompt holds, which its end records. */
  commentsHeard?: readonly HeardComments[];
  /** The digests of what the plan had the brewer read, which its end records. */
  read?: AttemptReads;
  /**
   * For a brewer whose out doc is a plan: each repository of the Brewery, its clone and the commit
   * the plan's paths in it are checked at once it is done.
   */
  touches?: readonly PlanRepository[];
  /**
   * For a Taster of a change: its repository's clone and the commit its worktree started at, the
   * head it reviewed, where each finding's file and line are checked once it ends.
   */
  reviewed?: ReviewedTree;
  /**
   * For a resumed run after a turn overrun or a limit stop: the copy of the out doc the run before
   * left. The runner keeps the out doc in the worktree, or puts this copy back there.
   */
  outDocFrom?: string;
  /**
   * An interactive step's, once the session before it was lost with its driver: the folder that
   * session ran in, whose out doc the runner names to the person.
   */
  lostIn?: string;
  /**
   * For a run that resumes a session: the tokens the attempts before it recorded on that session,
   * which the result's `modelUsage` covers too.
   */
  earlier?: Usage;
  /**
   * An interactive step's: the file the runner writes the prompt to, and claude's first
   * message, which points the session at it.
   */
  interactive?: { file: string; firstMessage: string };
}

/** An out doc as the runner found it. */
export type OutDocRead = BoundedRead;

export interface ClaudeRunnerDeps {
  /** The `claude` program to start. */
  claude: string;
  plan: (attempt: AttemptStart) => Promise<ClaudeAttemptPlan>;
  stream: StreamProcess;
  /**
   * The process runner a repository's setup runs through: the check sandbox, network kept. A plan
   * with a setup and no runner for it is blocked on its environment.
   */
  setup?: ExecProcess;
  /**
   * A scratch tree of an attempt's branch in `clone`, from a git directory of Foedrum's own for the
   * repository `own` names, whose refreshed lockfiles are committed on that branch. A plan with a
   * refresh and none is blocked on its environment.
   */
  branchCommit?: (clone: string, own: OwnRemote) => BranchCommit;
  files: {
    writeSettings: (file: string, settings: AttemptSettings) => void;
    /** Writes the attempt's system prompt file. */
    writeSystemPrompt: (file: string, text: string) => void;
    /** Reads the out doc only inside `root`, the worktree. */
    readOutDoc: (file: string, maxBytes: number, root: string) => OutDocRead;
    /**
     * Removes the out doc a run before left, only inside `root`, the worktree, before a run that
     * resumes its session there; throws when it cannot.
     */
    clearOutDoc: (file: string, root: string) => void;
    /**
     * Puts the copy of the out doc a run that ran out of turns or was stopped by a limit left back
     * in `root`, the worktree, when it has none; throws when it cannot.
     */
    restoreOutDoc: (file: string, root: string, copy: string) => void;
    /** Keeps the copy of the out doc of an attempt that ran out of turns or a limit stopped. */
    copyOutDoc: (file: string, text: string) => void;
  };
  now: () => Date;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The commits on the attempt's branch in its clone after the limits' `commitsSince`. */
  commits: CountCommits;
  /** Scans a done attempt's commits after the limits' `commitsSince` for secrets, as a push does. */
  scan: ScanCommits;
  /** Reads which paths of a done plan exist at a commit in a repository's clone. */
  touches: ReadPaths;
  /**
   * The process runner the checks before a brewer's end run through: the check sandbox, as green's.
   * Without it, no checks run before the end.
   */
  checks?: ExecProcess;
  /** The paths an attempt's commits changed, for the checks before its end. */
  changed?: ChangedPaths;
  /**
   * Reads the files a Taster's findings cite at the head it reviewed. Without it, no
   * finding's place is checked.
   */
  places?: ReadFiles;
}

/**
 * One stream line, an event, may hold a whole file the brewer read: well above any file it reads,
 * well below what the engine can hold.
 */
const MAX_LINE_BYTES = 8 * 1024 * 1024;
/** The out doc's text reaches the event log. */
const MAX_OUT_DOC_BYTES = 1024 * 1024;

/**
 * The ending settleAttempt gives the facts, for a `done` with commits once the push's scan read
 * them on the attempt's branch in the clone; any other ending with no git run.
 */
export async function scannedIfDone(
  scan: ScanCommits,
  facts: AttemptFacts,
  limits: AttemptLimits,
  plan: Pick<ClaudeAttemptPlan, 'commits'>,
  signal: AbortSignal,
): Promise<Ending> {
  const ending = settleAttempt(facts, limits);
  const since = limits.commitsSince;
  const made = facts.commits?.kind === 'counted' && facts.commits.count > 0;
  if (ending.kind !== 'succeeded' || since === undefined || !made || plan.commits === undefined) {
    return ending;
  }
  const { clone, branch } = plan.commits;
  const scanned = await scan(clone, branch, since, signal).catch(
    (error: unknown): CommitsScanned => ({ kind: 'unscanned', reason: messageOf(error) }),
  );
  return scannedEnding(ending, scanned, since);
}

/** Writes an attempt's system prompt file. */
export function writeSystemPromptFile(file: string, text: string): void {
  writeFileSync(file, text);
}

/**
 * Removes the out doc `file` a run before left in `root`, the worktree, so a resumed run is read by
 * what it writes itself; nothing when there is none. Throws when it cannot.
 */
export function clearOutDocFile(file: string, root: string): void {
  const found = lstatSync(file, { throwIfNoEntry: false });
  // A folder is no out doc, and the read after the run says so.
  if (found === undefined || found.isDirectory()) return;
  // A linked folder on its path (a junction needs no privilege on Windows), or `..`, could lead
  // out of the worktree; a link in its place goes itself, never the file it points at.
  const real = join(realpathSync(dirname(file)), basename(file));
  if (pathInside(realpathSync(root), real) === undefined) {
    throw new Error(`the out doc ${file} is outside the worktree`);
  }
  unlinkSync(file);
}

/**
 * Moves the out doc `file` a lost session left in `root`, the worktree, to a name beside it that
 * ends in `.lost-before-<attempt>`, and returns that path: the session that continues the lost one
 * then never ends on it, and the person still has it. Throws when it cannot.
 */
export function setAsideOutDocFile(file: string, root: string, attempt: number): string {
  // As clearOutDocFile: a linked folder on its path, or `..`, could lead out of the worktree; a
  // link in its place moves itself, never the file it points at.
  const real = join(realpathSync(dirname(file)), basename(file));
  if (pathInside(realpathSync(root), real) === undefined) {
    throw new Error(`the out doc ${file} is outside the worktree`);
  }
  const aside = `${file}.lost-before-${attempt}`;
  renameSync(real, `${real}.lost-before-${attempt}`);
  return aside;
}

/**
 * Writes `copy`, the out doc a run that ran out of turns or was stopped by a limit left, to `file`
 * in `root`, the worktree, when the worktree has none: it was recreated.
 * Nothing when there is no copy.
 */
export function restoreOutDocFile(file: string, root: string, copy: string): void {
  if (lstatSync(file, { throwIfNoEntry: false }) !== undefined) return;
  // A folder git does not track is not in a recreated worktree: the session resumes without it.
  if (lstatSync(dirname(file), { throwIfNoEntry: false }) === undefined) return;
  let text: string;
  try {
    text = readFileSync(copy, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    throw error;
  }
  // As clearOutDocFile: a linked folder on its path, or `..`, could lead out of the worktree.
  const real = join(realpathSync(dirname(file)), basename(file));
  if (pathInside(realpathSync(root), real) === undefined) {
    throw new Error(`the out doc ${file} is outside the worktree`);
  }
  // A new file only: `wx` neither follows a link put in its place nor overwrites one.
  writeFileSync(real, text, { flag: 'wx' });
}

/** How the process ended, from what the stream process answered. */
const exitOf = (result: StreamResult): ProcessExit => {
  switch (result.killed) {
    case undefined:
      if (result.exitCode !== null) return { kind: 'exited', code: result.exitCode };
      // A crash or the OOM killer on macOS and Linux: it ran, so it is retried.
      if (result.signal !== undefined) return { kind: 'killed', signal: result.signal };
      return { kind: 'unstartable', reason: cut(result.stderr.trim()) };
    case 'stopped':
    case 'timed-out':
      return { kind: 'stopped' };
    case 'line-too-long':
      return { kind: 'overflowed', what: `a stream line passed ${MAX_LINE_BYTES} bytes` };
    case 'too-much-output':
      return { kind: 'overflowed', what: `stderr passed ${DEFAULT_MAX_OUTPUT_BYTES} bytes` };
    default: {
      const unhandled: never = result.killed;
      throw new Error(`Unhandled kill ${JSON.stringify(unhandled)}`);
    }
  }
};

/**
 * Why the session is not what was asked: the stream's reason, or arguments claude refused, which
 * it says on stderr before it writes any event.
 */
const environmentOf = (
  seen: StreamFacts,
  exit: ProcessExit,
  stderr: string,
): string | undefined => {
  if (seen.environment !== undefined) return seen.environment;
  if (exit.kind !== 'exited' || exit.code === 0 || seen.lines > 0) return undefined;
  // Past 255 it is a Windows crash status (NTSTATUS), which claude never exits with: a crash.
  if (exit.code > 255) return undefined;
  // stderr is the CLI's, but it may quote what the brewer wrote: a reason quotes one line of it,
  // cut as the stream's are.
  const said = lastLine(stderr);
  return said === undefined
    ? `claude refused to start with exit code ${exit.code}`
    : `claude refused to start: ${cut(said)}`;
};

/** Resolves after `ms`, or at once when `signal` aborts or had aborted. */
export function waitFor(
  ms: number,
  signal: AbortSignal,
  timers: Timers = { set: setTimeout, clear: (timer) => clearTimeout(timer as NodeJS.Timeout) },
): Promise<void> {
  return new Promise<void>((done) => {
    // A stop that came before the wait began costs no wait.
    if (signal.aborted) {
      done();
      return;
    }
    const timer = timers.set(done, ms);
    signal.addEventListener(
      'abort',
      () => {
        timers.clear(timer);
        done();
      },
      { once: true },
    );
  });
}

/** How long the runner waits before it starts claude once more after a passing failure. */
const RETRY_MS = 5000;

/**
 * What claude says on stderr when it refuses for a cause the next start meets again: its
 * arguments, its session id, its login.
 */
const LASTING_REFUSALS = [
  /\bunknown option\b/i,
  /\bargument missing\b/i,
  /\bmissing required argument\b/i,
  /\brequires --/i,
  /\binvalid session id\b/i,
  // A session id a start that wrote its stream has taken (claude 2.1.301).
  /\bsession id\b.*\balready in use\b/i,
  /\bnot logged in\b/i,
  /\binvalid api key\b/i,
  /\/login\b/,
];

/** Whether claude failed before its first line for a cause it does not name as lasting. */
const passingPreStreamFailure = (seen: StreamFacts, result: StreamResult): boolean => {
  const exit = exitOf(result);
  if (seen.environment !== undefined) return false;
  if (environmentOf(seen, exit, result.stderr) === undefined) return false;
  return !LASTING_REFUSALS.some((refusal) => refusal.test(result.stderr));
};

/** The facts of a process that never ran. */
const noFacts = (exit: ProcessExit): AttemptFacts => ({
  exit,
  outDoc: undefined,
  denials: 0,
  deniedTools: [],
  turns: 0,
});

/**
 * The reading of a plan's setup, run in its worktree `cwd` through `through`; read as unstarted when
 * the runner has no process runner for it.
 */
export function setUpFor(
  setup: NonNullable<ClaudeAttemptPlan['setup']>,
  cwd: string,
  through: ExecProcess | undefined,
  { now, signal }: { now: () => Date; signal: AbortSignal },
): Promise<GravityReading> {
  const { run, deadlineAt, env } = setup;
  if (through === undefined) {
    // As a setup that could not start: the reason is the runner's, not the repository's.
    const tail = 'the brewer runner has no process runner for setups';
    return Promise.resolve({
      result: 'unstarted',
      setup: true,
      command: run.command,
      durationMs: 0,
      tail,
    });
  }
  return runSetup(through, run, { cwd, env, deadlineAt, now, signal });
}

/**
 * The commits on the attempt's branch in the clone the plan names, after `since`, counted by
 * `count`; none without a start.
 */
export async function commitsOf(
  count: CountCommits,
  plan: Pick<ClaudeAttemptPlan, 'commits'>,
  since: string | undefined,
  signal: AbortSignal,
): Promise<CommitsSeen | undefined> {
  if (since === undefined) return undefined;
  if (plan.commits === undefined) {
    return { kind: 'uncounted', reason: 'the plan names no clone to count them in' };
  }
  const { clone, branch, baseMerges } = plan.commits;
  return count(clone, branch, since, baseMerges, signal).catch(
    (error: unknown): CommitsSeen => ({ kind: 'uncounted', reason: messageOf(error) }),
  );
}

/**
 * Readies the out doc `outDoc` in the plan's worktree for a session that resumes or opens there: a
 * session is read by the out doc it writes, never the one the run before left, such as its
 * needs_input; after a turn overrun or a limit stop that out doc stays, or its copy comes back,
 * since it is the work the session finishes.
 */
export function outDocBefore(
  files: Pick<ClaudeRunnerDeps['files'], 'clearOutDoc' | 'restoreOutDoc'>,
  plan: Pick<ClaudeAttemptPlan, 'cwd' | 'outDocFrom'>,
  outDoc: string,
): void {
  const file = resolve(plan.cwd, outDoc);
  if (plan.outDocFrom === undefined) files.clearOutDoc(file, plan.cwd);
  else files.restoreOutDoc(file, plan.cwd, plan.outDocFrom);
}

/** What the steps of one attempt's run share; its stall clock reads it too. */
interface AttemptRun {
  readonly deps: ClaudeRunnerDeps;
  readonly attempt: AttemptStart;
  /** Aborted by a stop, from outside or by a line of the stream. */
  readonly stopping: AbortController;
  /** The attempt's plan, once it has one. */
  plan: ClaudeAttemptPlan | undefined;
  /** The reader of the latest start of claude. */
  reader: StreamReader | undefined;
  // The stall limit judges claude, so the repository's setup is progress while it runs, and
  // claude's clock starts when it ends.
  settingUp: boolean;
  /** The checks before a brewer's end are progress while they run, as the setup is. */
  checking: boolean;
  claudeFrom: Date;
  /** The setup's reading. */
  before: GravityReading[];
  /**
   * The readings of what ran after claude: a lockfile's refresh, and a check that failed before
   * the end of a round with no commit.
   */
  readonly after: GravityReading[];
}

/** How a settled run of claude ends, with the facts it was settled by. */
interface Settled {
  end: AttemptEnd;
  facts?: AttemptFacts;
}

/** One start of claude: what it is started with, and what its reader takes over. */
interface ClaudeStart {
  line: readonly string[];
  stdin: BrewerPrompt;
  resumes: boolean;
  /** When the stall clock starts: claude's first start, or a send-back's resume. */
  from: Date;
  /** What the session already recorded, which a resumed run's modelUsage covers too. */
  earlier: Usage | undefined;
}

/** What one start of claude gave: the reader of its stream and how its process ended. */
interface Played {
  stream: StreamReader;
  result: StreamResult;
}

const progressOf = (run: AttemptRun): AttemptProgress => {
  const { deps, reader, settingUp, checking, claudeFrom } = run;
  if (checking) return { lastProgressAt: deps.now(), turnsWithoutProgress: 0 };
  if (reader !== undefined) return reader.progress();
  return {
    lastProgressAt: settingUp ? deps.now() : claudeFrom,
    turnsWithoutProgress: 0,
    ...(settingUp ? { settingUp } : {}),
  };
};

const unstartable = ({ attempt }: AttemptRun, error: unknown): AttemptEnd => ({
  ending: settleAttempt(noFacts({ kind: 'unstartable', reason: messageOf(error) }), attempt.limits),
});

const cancelled = ({ attempt }: AttemptRun): AttemptEnd => ({
  ending: settleAttempt(noFacts({ kind: 'stopped' }), attempt.limits),
});

/** `end` with the readings of what ran before and after claude. */
const withReadings = ({ before, after }: AttemptRun, end: AttemptEnd): AttemptEnd => {
  const readings = [...before, ...after];
  return readings.length === 0 ? end : { ...end, readings };
};

/**
 * The attempt's plan and claude's command line, its settings and system prompt written and its out
 * doc readied; or how the attempt ends without them.
 */
const planned = async (
  run: AttemptRun,
): Promise<{ plan: ClaudeAttemptPlan; args: string[] } | AttemptEnd> => {
  const { deps, attempt, stopping } = run;
  const { limits } = attempt;
  // A stop does not wait for a plan that may never come.
  const aborted = new Promise<undefined>((settle) => {
    stopping.signal.addEventListener('abort', () => settle(undefined), { once: true });
  });
  let plan: ClaudeAttemptPlan;
  let args: string[];
  try {
    const prepared = await Promise.race([deps.plan(attempt), aborted]);
    if (prepared === undefined) return cancelled(run);
    plan = prepared;
    run.plan = plan;
    deps.files.writeSettings(plan.settingsFile, attemptSettings(plan.permissions));
    const { systemPrompt } = plan;
    if (systemPrompt !== undefined)
      deps.files.writeSystemPrompt(systemPrompt.file, systemPrompt.text);
    // A run that starts a fresh session has no out doc before it.
    if (plan.call.session.kind === 'resume') outDocBefore(deps.files, plan, limits.outDoc.file);
    args = claudeArgs({
      ...plan.call,
      settingsFile: plan.settingsFile,
      appendSystemPromptFile: systemPrompt?.file,
    });
  } catch (error) {
    return unstartable(run, error);
  }
  return stopping.signal.aborted ? cancelled(run) : { plan, args };
};

/**
 * Runs the repository's setup first, so the brewer finds its dependencies; one that does not pass
 * ends the attempt before claude spends a token.
 */
const setUp = async (run: AttemptRun, plan: ClaudeAttemptPlan): Promise<AttemptEnd | undefined> => {
  const { deps, stopping } = run;
  run.settingUp = true;
  const before =
    plan.setup === undefined
      ? []
      : [
          await setUpFor(plan.setup, plan.cwd, deps.setup, {
            now: deps.now,
            signal: stopping.signal,
          }),
        ];
  run.settingUp = false;
  if (!before.every(passed)) return { ending: settleReadings(before), readings: before };
  if (before.length > 0) run.claudeFrom = deps.now();
  run.before = before;
  return undefined;
};

/** One start of claude, read by a reader of its own: the attempt's, or one that resumes it. */
const startClaude = async (
  run: AttemptRun,
  plan: ClaudeAttemptPlan,
  { line, stdin, resumes, from, earlier }: ClaudeStart,
): Promise<Played> => {
  const { deps, stopping } = run;
  const { limits } = run.attempt;
  const { session, tools } = plan.call;
  const { cwd, env } = plan;
  const stream = readClaudeStream(
    {
      sessionId: session.id,
      tools,
      maxDenials: limits.maxDenials,
      resumes,
      earlier,
      worktree: cwd,
    },
    from,
  );
  run.reader = stream;
  const result = await deps.stream(deps.claude, line, {
    cwd,
    env,
    stdin,
    // On Windows the tree must not outlive a kill; ignored elsewhere.
    jobObject: true,
    signal: stopping.signal,
    maxLineBytes: MAX_LINE_BYTES,
    // A mismatched init or a denial at maxDenials stops the attempt at that line.
    onLine: (read) => {
      if (stream.read(read, deps.now()) === 'stop') stopping.abort();
    },
  });
  return { stream, result };
};

/** The attempt's own run of claude, started once more after a passing failure; or how it ends. */
const playedOnce = async (
  run: AttemptRun,
  plan: ClaudeAttemptPlan,
  args: readonly string[],
): Promise<Played | AttemptEnd> => {
  const { deps, stopping } = run;
  const once = (): Promise<Played> =>
    startClaude(run, plan, {
      line: args,
      stdin: plan.prompt,
      resumes: plan.call.session.kind === 'resume',
      from: run.claudeFrom,
      earlier: plan.earlier,
    });
  try {
    const first = await once();
    // A failure before the first line that names no lasting cause may pass: start
    // claude once more, and call it the environment only when that fails too.
    if (!passingPreStreamFailure(first.stream.facts(), first.result)) return first;
    await deps.wait(RETRY_MS, stopping.signal);
    if (stopping.signal.aborted) return withReadings(run, cancelled(run));
    return await once();
  } catch (error) {
    return withReadings(run, unstartable(run, error));
  }
};

/** How a run ended, from what its stream showed and took; or the stop that came meanwhile. */
const settle = async (
  run: AttemptRun,
  plan: ClaudeAttemptPlan,
  seen: StreamFacts,
  receipt: Receipt,
  ran: StreamResult,
): Promise<Settled> => {
  const { deps, attempt, stopping } = run;
  const { limits } = attempt;
  const { prompt } = plan;
  const exit = exitOf(ran);
  const out = deps.files.readOutDoc(
    resolve(plan.cwd, limits.outDoc.file),
    MAX_OUT_DOC_BYTES,
    plan.cwd,
  );
  // What the next step starts from is the attempt's branch in the clone, not the stream,
  // nor the worktree's own git files, which the brewer can write.
  // Not after a stop: the runner's own (a limit it saw in the stream) settles before any count.
  const stopped = stopping.signal.aborted;
  const commits = stopped
    ? undefined
    : await commitsOf(deps.commits, plan, limits.commitsSince, stopping.signal);
  // What the stream reported stays with the attempt however it ends from here.
  const reported = {
    ...(seen.usage === undefined ? {} : { usage: seen.usage }),
    // A claude that never started took nothing.
    ...(exit.kind === 'unstartable' ? {} : { receipt }),
    ...(seen.session === undefined ? {} : { session: seen.session }),
  };
  // A stop while counting kills git: the attempt was stopped, git did not fail.
  if (!stopped && stopping.signal.aborted) return { end: { ...cancelled(run), ...reported } };
  const facts: AttemptFacts = {
    environment: environmentOf(seen, exit, ran.stderr),
    unresumed: seen.unresumed,
    exit,
    outDoc: out.kind === 'text' ? out.text : undefined,
    outDocUnread: out.kind === 'unread' ? out.reason : undefined,
    streamError: seen.streamError,
    usageLimit: seen.usageLimit,
    spendLimit: seen.spendLimit,
    ...(seen.garbage === undefined ? {} : { garbage: seen.garbage }),
    denials: seen.denials,
    deniedTools: seen.deniedTools,
    turns: seen.turns,
    ...(seen.promptRefusedAsTooLong === undefined
      ? {}
      : {
          promptTooLong: {
            step: attempt.ref.stepId,
            chars: prompt.length,
            inputs: plan.inputSizes ?? [],
          },
        }),
    sessionStarted: seen.session !== undefined,
    ...(commits === undefined ? {} : { commits }),
  };
  // Its retry can write another way what the push would refuse, or a plan with the paths
  // that exist.
  const touched = await touchesChecked(
    deps.touches,
    await scannedIfDone(deps.scan, facts, limits, plan, stopping.signal),
    plan.touches,
    stopping.signal,
  );
  // A Taster's findings whose place does not exist at the head it reviewed are marked,
  // never dropped.
  const ending =
    deps.places === undefined
      ? touched
      : await placesChecked(deps.places, touched, plan.reviewed, stopping.signal);
  // A stop while scanning or reading the plan's paths or the findings' files kills git: the
  // attempt was stopped, git did not fail.
  if (!stopped && stopping.signal.aborted) return { end: { ...cancelled(run), ...reported } };
  // The text as read, valid or not, for the state branch.
  const outDoc = facts.outDoc === undefined ? {} : { outDoc: facts.outDoc };
  return { end: { ending, ...reported, ...outDoc }, facts };
};

/**
 * The first check before the end that fails, when the brewer has them and its session ended done
 * with commits, or with none when it may commit nothing: the check to send it back with; none when
 * all pass or none run, `stopped` at a stop. A round with no commit has none to fix, so its failed
 * check is only read: the batch's check step judges that tree.
 */
const checkedBeforeEnd = async (
  run: AttemptRun,
  plan: ClaudeAttemptPlan,
  { end, facts }: Settled,
): Promise<Ran | 'stopped' | undefined> => {
  const { deps, stopping, after } = run;
  const { limits } = run.attempt;
  const { sendBack, commits } = plan;
  const since = limits.commitsSince;
  const counted = facts?.commits?.kind === 'counted' ? facts.commits.count : undefined;
  const made = counted !== undefined && counted > 0;
  const nothing = counted === 0 && limits.mayCommitNothing === true;
  if (sendBack === undefined || deps.checks === undefined || commits === undefined) return;
  const { ending } = end;
  if (ending.kind !== 'succeeded' || since === undefined || !(made || nothing)) return;
  run.checking = true;
  try {
    const changed = await deps.changed?.(commits.clone, commits.branch, since, stopping.signal);
    const paths = changed?.kind === 'listed' ? changed.paths : undefined;
    for (const { check, command } of sendBackLines(sendBack.checks, paths, sendBack.redTests)) {
      const ran = await runLine(deps.checks, command, {
        cwd: plan.cwd,
        env: sendBack.env,
        deadlineAt: sendBack.deadlineAt,
        now: deps.now,
        signal: stopping.signal,
      });
      if (stopping.signal.aborted) return 'stopped';
      const reading = readingOn({ kind: 'run', check, command }, ran, sendBack.unsandboxed);
      if (reading.result !== 'skipped' && !passed(reading)) {
        if (made) return reading;
        after.push(reading);
        return undefined;
      }
    }
    return stopping.signal.aborted ? 'stopped' : undefined;
  } finally {
    run.checking = false;
  }
};

/**
 * Sends the brewer back to its session once with `failure`: how the attempt ends after that second
 * run, or as the first when the session did not resume.
 */
const sentBackOnce = async (
  run: AttemptRun,
  plan: ClaudeAttemptPlan,
  first: { facts: StreamFacts; receipt: Receipt },
  settled: Settled,
  failure: Ran,
): Promise<Settled> => {
  const { deps, stopping } = run;
  const resume = claudeArgs({
    ...plan.call,
    // The session the first run had: a stream that names another ends blocked, and is not sent back.
    session: { kind: 'resume', id: plan.call.session.id },
    settingsFile: plan.settingsFile,
    appendSystemPromptFile: plan.systemPrompt?.file,
  });
  // The session now holds what the attempts before it and its first run recorded.
  const sofar = [plan.earlier, first.facts.usage]
    .filter((recorded) => recorded !== undefined)
    .reduce(addUsage, NO_USAGE);
  const again = await startClaude(run, plan, {
    line: resume,
    stdin: sendBackMessage(failure),
    resumes: true,
    from: deps.now(),
    earlier: sofar,
  }).catch(() => undefined);
  const second = again === undefined ? undefined : again.stream.facts();
  // A resume that set up no session changed nothing: the first end stands.
  if (again !== undefined && second?.session !== undefined) {
    const both = afterSendBack(first, { facts: second, receipt: again.stream.receipt() });
    return settle(run, plan, both.facts, both.receipt, again.result);
  }
  return stopping.signal.aborted ? stoppedNow(run, settled) : settled;
};

/** `settled` as cancelled, for a stop that came after it. */
const stoppedNow = (run: AttemptRun, { end }: Settled): Settled => ({
  end: { ...end, ending: cancelled(run).ending },
});

/**
 * Refreshes the lockfiles the attempt's commits left behind, in a scratch tree of its branch, and
 * commits those that changed there, when its plan has a refresh and it ended succeeded: the
 * readings, and the ending when one did not pass.
 */
const lockfilesRefreshed = async (
  run: AttemptRun,
  plan: ClaudeAttemptPlan,
  { end }: Settled,
): Promise<{ readings: GravityReading[]; ending?: Ending }> => {
  const { deps, stopping } = run;
  const { limits } = run.attempt;
  const { refresh, commits } = plan;
  const since = limits.commitsSince;
  if (refresh === undefined || commits === undefined || since === undefined) {
    return { readings: [] };
  }
  if (end.ending.kind !== 'succeeded') return { readings: [] };
  const unrefreshed = (why: string): { readings: GravityReading[]; ending: Ending } => ({
    readings: [],
    ending: {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the lockfiles could not be refreshed: ${why}`,
    },
  });
  run.checking = true;
  try {
    const { clone, branch } = commits;
    const changed = await deps.changed?.(clone, branch, since, stopping.signal);
    // A stop kills git: the attempt was stopped, git did not fail.
    if (stopping.signal.aborted) return { readings: [], ending: cancelled(run).ending };
    if (changed?.kind === 'unlisted') return unrefreshed(changed.reason);
    const refreshes = lockfileRefreshes(changed?.paths ?? []);
    if (refreshes.length === 0) return { readings: [] };
    const { branchCommit, setup: exec } = deps;
    if (branchCommit === undefined || exec === undefined) {
      return unrefreshed('the brewer runner has no scratch tree or process runner for them');
    }
    // Which lockfiles a refresh finds is known only in its scratch tree.
    const message = 'Refresh the lockfiles after the release bump';
    const refreshRun = { ...refresh, exec, now: deps.now, signal: stopping.signal };
    let readings: GravityReading[] = [];
    try {
      await branchCommit(clone, refresh.own)(
        branch,
        message,
        async (tree) => {
          const done = await refreshLockfiles(tree, refreshes, refreshRun);
          readings = done.readings;
          return { value: done, files: done.files };
        },
        stopping.signal,
      );
    } catch (error) {
      if (stopping.signal.aborted) return { readings, ending: cancelled(run).ending };
      if (readings.some((reading) => !passed(reading))) {
        return { readings, ending: settleReadings(readings) };
      }
      return { ...unrefreshed(messageOf(error)), readings };
    }
    const failed = !readings.every(passed);
    return failed ? { readings, ending: settleReadings(readings) } : { readings };
  } finally {
    run.checking = false;
  }
};

/**
 * Keeps a copy of the out doc of an attempt that ran out of turns or was stopped: its retry
 * resumes in a worktree that may have to be recreated without it.
 */
const keepOutDoc = (
  { deps }: AttemptRun,
  plan: ClaudeAttemptPlan,
  { end, facts }: Settled,
): void => {
  const { ending } = end;
  const limited =
    ending.kind === 'cancelled' || (ending.kind === 'failed' && ending.overran === 'turns');
  if (limited && facts?.outDoc !== undefined) {
    try {
      deps.files.copyOutDoc(outDocCopyOf(plan.settingsFile), facts.outDoc);
    } catch {
      // The retry resumes without it: a copy is no reason to change how the attempt ended.
    }
  }
};

/** One attempt, from its plan to how it ends. */
const attemptRun = async (run: AttemptRun): Promise<AttemptEnd> => {
  const ready = await planned(run);
  if ('ending' in ready) return ready;
  const { plan, args } = ready;
  const unready = await setUp(run, plan);
  if (unready !== undefined) return unready;
  const played = await playedOnce(run, plan, args);
  if ('ending' in played) return played;
  const { stream, result } = played;
  const first = { facts: stream.facts(), receipt: stream.receipt() };
  let settled = await settle(run, plan, first.facts, first.receipt, result);
  // A brewer that writes code is sent back once, in its session, when a check fails on what
  // it committed; its second end is the attempt's, and green is still the gate.
  const failure = await checkedBeforeEnd(run, plan, settled);
  if (failure === 'stopped') settled = stoppedNow(run, settled);
  else if (failure !== undefined) {
    settled = await sentBackOnce(run, plan, first, settled, failure);
  }
  // The lockfiles its commits left behind, refreshed and committed once it succeeded: nothing
  // resumes in its worktree after a success.
  const refreshed = await lockfilesRefreshed(run, plan, settled);
  if (refreshed.ending !== undefined) {
    settled = { ...settled, end: { ...settled.end, ending: refreshed.ending } };
  }
  run.after.push(...refreshed.readings);
  keepOutDoc(run, plan, settled);
  return withReadings(run, settled.end);
};

/**
 * `end` with what the plan gave the brewer, however the attempt ends once it has a plan: its
 * house-yeast rules, the comments its prompt held and the digests of what it read.
 */
const withPlanned = ({ plan }: AttemptRun, end: AttemptEnd): AttemptEnd => ({
  ...end,
  ...(plan?.houseYeast === undefined ? {} : { houseYeast: plan.houseYeast }),
  ...(plan?.commentsHeard === undefined ? {} : { commentsHeard: plan.commentsHeard }),
  ...(plan?.read === undefined ? {} : { read: plan.read }),
});

/** A brewer runner over the given stream process and files; unit tests pass fakes. */
export function claudeBrewerRunnerWith(deps: ClaudeRunnerDeps): BrewerRunner {
  const running = new Map<string, () => AttemptProgress>();

  const start = (attempt: AttemptStart) => {
    const key = attemptKey.encode(attempt.ref);
    const run: AttemptRun = {
      deps,
      attempt,
      claudeFrom: deps.now(),
      stopping: new AbortController(),
      plan: undefined,
      reader: undefined,
      settingUp: false,
      checking: false,
      before: [],
      after: [],
    };
    running.set(key, () => progressOf(run));
    const ended = attemptRun(run)
      .then((end) => withPlanned(run, end))
      .finally(() => running.delete(key));
    return { ended, stop: () => run.stopping.abort() };
  };

  return {
    start,
    progress: (ref) => running.get(attemptKey.encode(ref))?.(),
  };
}

/** The runner's real process runner, files and clock, with git run through `git`. */
export function realRunnerDeps(
  options: Pick<ClaudeRunnerDeps, 'claude' | 'plan' | 'setup' | 'checks'>,
  git: Git = runGit,
): ClaudeRunnerDeps {
  return {
    ...options,
    stream: streamProcess,
    files: {
      writeSettings: writeAttemptSettings,
      writeSystemPrompt: writeSystemPromptFile,
      readOutDoc: readOutDocFile,
      clearOutDoc: clearOutDocFile,
      restoreOutDoc: restoreOutDocFile,
      copyOutDoc: writeSystemPromptFile,
    },
    now: () => new Date(),
    wait: waitFor,
    commits: countCommits(git),
    scan: scanAttemptCommits(git),
    touches: readPathsAt(git),
    places: readFilesAt(git),
    changed: changedPaths(git),
    // A lockfile's refresh in a scratch tree of the attempt's branch.
    branchCommit: (clone, own) => openBranchCommit({ git, clone, own }),
  };
}

/** The runner with the real process runner, files and clock. */
export function claudeBrewerRunner(
  options: Pick<ClaudeRunnerDeps, 'claude' | 'plan' | 'setup' | 'checks'>,
): BrewerRunner {
  return claudeBrewerRunnerWith(realRunnerDeps(options));
}
