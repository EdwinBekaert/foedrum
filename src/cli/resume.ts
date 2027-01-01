// `foedrum resume <issue> [<step>[#<n>]]`: opens a finished brewer attempt's own session with its
// agent in its worktree, with its settings file written again and the brewer's environment, while
// the attempt's lease claims it. resume-main.ts gives it the real machine; unit tests give fakes.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AgentProgram, SessionMachine } from '../brewers/agent.ts';
import {
  keepsTerminal,
  type ProgramFiles,
  programFileFor,
  programFor,
  programOf,
  toolNamesOf,
} from '../brewers/agents.ts';
import {
  attemptPermissions,
  attemptSystemPrompt,
  effortOf,
  modelOf,
  scoutFolderOf,
  settingsFileOf,
} from '../brewers/attempt-session.ts';
import { writeRunFiles } from '../brewers/runner.ts';
import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import { defaultLeaseMs } from '../engine/batch-leases.ts';
import { buildBrewerEnv } from '../engine/brewer-env.ts';
import { calledAs, saidAs } from '../engine/claim-orders.ts';
import type { EventStore, Lease, StoredEvent } from '../engine/event-store.ts';
import {
  attemptRecipeOf,
  type Batch,
  brewerRefOf,
  type FoldedSession,
  fold,
  foldedBatch,
  latestAttempt,
  runningAttempt,
  type State,
} from '../engine/fold.ts';
import { ranIn } from '../engine/ran-in.ts';
import { resumeOf, startOf } from '../engine/session-resume.ts';
import { askedWhen } from '../engine/shelf.ts';
import { sessionCommand } from '../engine/status-comment.ts';
import { agentOfStep } from '../engine/step-agents.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { claimedBy } from '../engine/worktree-claims.ts';
import { envNameKey } from '../platform/env.ts';
import { messageOf } from '../platform/errors.ts';
import type { ResumeInput } from '../schemas/commands.ts';
import type { CheckoutRef, WorktreeRef } from '../schemas/events.ts';
import { type Agents, agentOf } from '../schemas/models.ts';
import { checkoutName } from '../workspace/attempt-worktrees.ts';
import type { AttemptWorktrees } from '../workspace/attempt-worktrees-git.ts';
import { type Git, runGit } from '../workspace/git.ts';
import { projectLoader } from './project-loader.ts';
import type { CliResult } from './run.ts';
import { type ServeRepository, type ServeSetup, storePath } from './serve-config.ts';
import { readFolded, type WaitMark } from './wait-mark.ts';

/**
 * What resume needs of serve's setup: where the attempts ran and how their brewers are set up, and,
 * where repositories have files of their own, what reads them into the brewers.
 */
export type ResumeSetup = Pick<
  ServeSetup,
  'workRoot' | 'repositories' | 'models' | 'brewers' | 'claude' | 'sandbox' | 'brewerEnv'
> &
  Partial<Pick<ServeSetup, 'recipes' | 'projects' | 'agents'>>;

/** What resume needs from the machine. */
export interface ResumeShell {
  /** The Brewery's root: the event store is `.foedrum/index.db` in it. */
  cwd: string;
  /** The mark drawn while the store is read and folded; none, and nothing is drawn. */
  mark?: WaitMark | undefined;
  /** Opens the event store for writing its leases, or `undefined` when there is none. */
  openStore: (path: string) => EventStore | undefined;
  /** The git a repository's own files are read with; the machine's when not given. */
  git?: Git;
  /** Serve's setup of the Brewery, or serve's problems. */
  setup: () => Promise<
    { kind: 'ready'; setup: ResumeSetup } | { kind: 'refused'; problems: string[] }
  >;
  /** The attempt worktrees of a repository under the work root. */
  worktrees: (
    repository: ServeRepository,
    workRoot: string,
  ) => Promise<Pick<AttemptWorktrees, 'recreate' | 'checkout'>>;
  /**
   * The agents the Brewery's files name, read without asking any program; undefined where they do
   * not read. Without it they are the setup's.
   */
  agents?: () => Agents | undefined;
  /** The object of the agent in use, whose program `setup.claude` is. */
  agent: AgentProgram;
  /** Finds the program of a session of another kind of agent; without it all start `setup.claude`. */
  programPath?: ProgramFiles['programPath'];
  /** What of this machine the object reads, with `env` and `platform`, to find a session. */
  disk: Pick<SessionMachine, 'home' | 'folders' | 'exists'>;
  /** Writes an attempt's settings file, making its folder. */
  writeSettings: (file: string, settings: object) => void;
  /** Writes an attempt's system prompt file beside its settings file. */
  writeSystemPrompt: (file: string, text: string) => void;
  /** Whether stdin is a terminal. */
  terminal: { tty: boolean };
  /**
   * This process's environment, which says whether it runs inside an agent's session; only the
   * terminal's own variables reach the opened session from it.
   */
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  /**
   * Runs `program` in the foreground in `cwd` with the terminal's stdio and the environment `env`;
   * its exit code.
   */
  claude: (
    program: string,
    args: readonly string[],
    cwd: string,
    env: Readonly<Record<string, string>>,
  ) => Promise<number>;
  now: () => Date;
  /** Calls `beat` every `everyMs` until the returned function is called. */
  heartbeat: (everyMs: number, beat: () => void) => () => void;
  /** Writes a line to the terminal while claude runs (stderr). */
  say: (line: string) => void;
  /** This process's id, which names the lease's owner. */
  pid: number;
  /**
   * Takes a running batch over and continues the session of step `stepId` in it, as the batch's
   * driver until that attempt ended; serve's setup and wiring, so the real machine's.
   */
  running: (request: { batchId: string; stepId: string }) => Promise<CliResult>;
}

/** What a terminal program reads to draw itself: the only variables of this process a session gets. */
const TERMINAL_NAMES = [
  'TERM',
  'COLORTERM',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  // Windows Terminal's.
  'WT_SESSION',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
];

export const terminalEnv = (
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): Record<string, string> => {
  const key = envNameKey(platform);
  return Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) =>
      value !== undefined && TERMINAL_NAMES.includes(key(name)) ? [[name, value]] : [],
    ),
  );
};

/**
 * The attempt resume opens: its session's id, the session as recorded and the worktree it ran in
 * with the attempt that made it, or a Brewery order's checkouts of every repository.
 */
type Target = { ref: AttemptRef; session: string; recorded: FoldedSession } & (
  | { worktree: WorktreeRef; made: AttemptRef }
  | { checkouts: readonly CheckoutRef[] }
);

/** `noId`: it ran a brewer whose agent gave no session id, so no earlier attempt stands in for it. */
type Refused = { refused: string; noId?: true };

const labelOf = ({ stepId, attempt }: AttemptRef): string => `${stepId}#${attempt}`;

// The attempt `ref` when it finished with a session and a worktree, or why not.
const finishedTarget = (state: State, ref: AttemptRef): Target | Refused => {
  const step = state.batches.get(ref.batchId)?.steps.get(ref.stepId);
  const attempt = step?.attempts.get(ref.attempt);
  const named = `attempt ${labelOf(ref)} of batch ${ref.batchId}`;
  if (step === undefined || attempt === undefined) {
    return { refused: `batch ${ref.batchId} has no attempt ${labelOf(ref)}` };
  }
  if (attempt.phase !== 'finished') return { refused: `${named} has not finished` };
  const { session: recorded, checkouts } = attempt;
  const noBrewer = { refused: `${named} ran no brewer: it has no session` };
  if (recorded === undefined) return noBrewer;
  const { id: session } = recorded;
  if (session === undefined) {
    return { refused: `${named} has no session id: its agent gave none`, noId: true };
  }
  if (checkouts !== undefined) return { ref, session, recorded, checkouts };
  // A session that took over a worktree runs in the one an earlier attempt made.
  const taken = recorded.workingCopyOf === undefined ? undefined : ranIn(step, attempt);
  const made = taken === undefined ? ref : { ...ref, attempt: taken.attempt };
  const worktree = taken === undefined ? attempt.worktree : taken.worktree;
  return worktree === undefined ? noBrewer : { ref, session, recorded, worktree, made };
};

/**
 * Where a resumed session runs again: its worktree, recreated at its commit, or a Brewery order's
 * folder, each checkout made again at its commit.
 */
const placeOf = async (
  ref: AttemptRef,
  places: readonly { repository: ServeRepository; commit: string }[],
  inWorktree: boolean,
  worktrees: (
    repository: ServeRepository,
  ) => Promise<Pick<AttemptWorktrees, 'recreate' | 'checkout'>>,
): Promise<string> => {
  const paths: string[] = [];
  for (const { repository, commit } of places) {
    const manager = await worktrees(repository);
    if (inWorktree) return (await manager.recreate(ref, commit)).path;
    const name = checkoutName(repository.repo, repository.alias);
    paths.push((await manager.checkout(ref, name, { kind: 'resume', commit })).path);
  }
  const [first] = paths;
  if (first === undefined) throw new Error(`attempt ${labelOf(ref)} names no repository`);
  return dirname(first);
};

/** The step of a running batch whose session resume continues as the batch's driver. */
interface Running {
  running: true;
  /** The attempt whose session it continues: the one that runs, or the one that started it. */
  ref: AttemptRef;
  session: string;
}

/** An interactive step's attempt whose session is open in a person's terminal. */
interface Open {
  open: true;
  ref: AttemptRef;
  /** When its session opened (`interactiveSince`). */
  since: string;
}

/** Whether a driver brews `batchId` now: resume then takes it over. */
const isRunning = (state: State, batchId: string): boolean => {
  const lane = state.batches.get(batchId)?.lane.kind;
  return lane === 'ordered' || lane === 'brewing';
};

/**
 * The step of the running `batch` whose session resume continues: of `stepId`, or the
 * first step of the batch that has one, whose latest attempt runs a brewer's session, or waits
 * to resume the session of the attempt before it (a retry or an answer, `resumeOf`). An interactive
 * step whose session is open, of `stepId` or of any step, is refused instead.
 */
const runningTarget = (
  state: State,
  batch: Batch,
  stepId: string | undefined,
  attempt: string | undefined,
): Running | Open | Refused => {
  const batchId = batch.id;
  const said = saidAs(state, batch);
  if (batch.lane.kind === 'ordered') {
    return { refused: `${said} is ordered: no step of it has run yet` };
  }
  if (attempt !== undefined) {
    const latest = 'name the step alone, and foedrum resume continues its latest attempt';
    return { refused: `${said} is ${batch.lane.kind}: ${latest}` };
  }
  const steps = stepId === undefined ? [...batch.steps.values()] : [batch.steps.get(stepId)];
  // A person's session cannot be stopped from outside, so it is never taken over, also
  // when no step is named and a headless step before it runs.
  for (const step of steps) {
    if (step === undefined) continue;
    const latest = runningAttempt(step);
    if (latest?.phase !== 'started') continue;
    const { attempt: n, interactiveSince: since } = latest;
    if (since !== undefined)
      return { open: true, ref: { batchId, stepId: step.id, attempt: n }, since };
  }
  let why: string | undefined;
  for (const step of steps) {
    if (step === undefined) continue;
    const latest = latestAttempt(step);
    if (latest === undefined || (latest.phase !== 'finished' && latest.abandoned === true)) {
      continue;
    }
    const ref = { batchId, stepId: step.id, attempt: latest.attempt };
    if (latest.phase === 'started' && latest.session !== undefined) {
      const { id } = latest.session;
      if (id !== undefined) return { running: true, ref, session: id };
      why ??= `${labelOf(ref)} of batch ${batchId} has no session id yet: its agent has given none`;
    }
    if (latest.phase !== 'scheduled') continue;
    const resumption = resumeOf(batch, ref);
    if (resumption?.kind === 'resume') {
      const { session } = resumption;
      // Not the attempt that made the worktree, which may have run on another kind of agent.
      const attempt = startOf(step, session)?.attempt ?? ref.attempt;
      return { running: true, ref: { ...ref, attempt }, session };
    }
    const fresh = resumption?.why ?? 'it is no retry or answer';
    why ??= `${labelOf(ref)} of batch ${batchId} would start a fresh session: ${fresh}`;
  }
  const none = 'no attempt running or waiting to continue a session';
  const of = stepId === undefined ? `batch ${batchId}` : `step ${stepId} of batch ${batchId}`;
  return { refused: why ?? `${of} has ${none}` };
};

/**
 * The attempt `foedrum resume` opens: the one `step` names as `<step>#<n>`, else the
 * latest that started with a session and finished, in the order of the log, of the step or of
 * the batch. On a running batch, the step whose session it continues as its driver.
 */
const targetOf = (
  events: readonly StoredEvent[],
  state: State,
  batchId: string,
  step: string | undefined,
): Target | Running | Open | Refused => {
  const batch = state.batches.get(batchId);
  if (batch === undefined) return { refused: `no batch ${batchId} in the event store` };
  const at = step?.lastIndexOf('#') ?? -1;
  const stepId = at < 0 ? step : step?.slice(0, at);
  const attempt = at < 0 ? undefined : step?.slice(at + 1);
  if (attempt !== undefined && !/^[1-9][0-9]*$/.test(attempt)) {
    return { refused: `${step} names no attempt: write <step>#<n> with a whole number n from 1` };
  }
  if (stepId !== undefined && !batch.steps.has(stepId)) {
    return { refused: `batch ${batchId} has no attempt of step ${stepId}` };
  }
  if (isRunning(state, batchId)) return runningTarget(state, batch, stepId, attempt);
  if (stepId !== undefined && attempt !== undefined) {
    return finishedTarget(state, { batchId, stepId, attempt: Number(attempt) });
  }
  const starts = events.flatMap(({ event }) =>
    event.type === 'step.started' &&
    event.batchId === batchId &&
    (stepId === undefined || event.stepId === stepId)
      ? [{ batchId, stepId: event.stepId, attempt: event.attempt }]
      : [],
  );
  for (const ref of starts.reverse()) {
    const target = finishedTarget(state, ref);
    if (!('refused' in target) || target.noId) return target;
  }
  const of = stepId === undefined ? '' : ` of step ${stepId}`;
  return { refused: `batch ${batchId} has no finished attempt${of} that ran a brewer` };
};

const failed = (line: string): CliResult => ({
  exitCode: 1,
  stdout: '',
  stderr: `foedrum resume: ${line}\n`,
});

const setupRefused = (problems: readonly string[]): CliResult => ({
  exitCode: 1,
  stdout: '',
  stderr: problems.map((problem) => `foedrum resume: ${problem}\n`).join(''),
});

/**
 * Why an open interactive session is refused: it must close so it reports, and brew
 * opens it again when it closed without its out doc. Open for sure only while its attempt's lease
 * lives, which brew renews while it waits on claude; the batch's may be another driver's.
 */
const openLine = ({ ref, since }: Open, leases: readonly Lease[], called: string): string => {
  const of = `${labelOf(ref)} of batch ${ref.batchId} is an interactive session`;
  const brew = sessionCommand(called);
  const key = attemptKey.encode(ref);
  const lease = leases.find((held) => held.attemptKey === key);
  if (lease === undefined) {
    const lapses = "it waits for a session again once the attempt's lease lapses";
    return `${of} open since ${since}, and no driver holds the session: ${lapses}, then ${brew} opens a fresh one`;
  }
  const until = lease.expiresAt.toISOString();
  const close = `close it there so it reports; if it closes without its out doc, ${brew} opens it again`;
  return `${of} still open in ${lease.owner} (since ${since}, lease until ${until}): ${close}`;
};

/** Runs `foedrum resume`: claude's exit code, or one line on why it opened nothing. */
export const runResume = async (input: ResumeInput, shell: ResumeShell): Promise<CliResult> => {
  const path = storePath(shell.cwd);
  const store = shell.openStore(path);
  if (store === undefined) return failed(`no event store at ${path}`);
  try {
    const { events, state } = await readFolded(shell.mark, store);
    const target = targetOf(events, state, input.batch, input.step);
    if ('refused' in target) return failed(target.refused);
    if ('open' in target) {
      const called = calledAs(state, foldedBatch(state, target.ref.batchId));
      return failed(openLine(target, store.currentLeases(shell.now()), called));
    }
    const { ref, session } = target;
    const { batchId } = ref;
    const label = `${batchId} ${labelOf(ref)}`;
    // Serve's setup asks programs for their logins, which the sandbox of an agent's session may
    // hide, so what opens nothing here is answered before it, by the Brewery's files alone.
    const read = shell.agents?.();
    let ready = read === undefined ? await shell.setup() : undefined;
    if (ready?.kind === 'refused') return setupRefused(ready.problems);
    // The session is kept by the program of the agent it ran as.
    const attempt = state.batches.get(batchId)?.steps.get(ref.stepId)?.attempts.get(ref.attempt);
    const kept = attempt?.phase !== 'scheduled' && attempt?.session;
    const agents = read ?? ready?.setup.agents ?? {};
    const ranOn = (kept && agentOf(agents, kept.agent)) || undefined;
    const agent = programFor(ranOn?.kind, { agent: shell.agent, programOf });
    // From the log, so checked before it names a file or reaches the agent's command line.
    if (!agent.takesSessionId(session)) {
      const id = JSON.stringify(session);
      return failed(
        `attempt ${labelOf(ref)} of batch ${batchId} records the session id ${id}, which is no session id`,
      );
    }
    // A Claude Code session cannot hand its terminal to claude: the engineer runs it in one.
    if (keepsTerminal(shell.env, shell.platform)) {
      // A running batch's step alone: its latest attempt changes as the batch goes on.
      const called = calledAs(state, foldedBatch(state, batchId));
      const line = `${called} ${'running' in target ? ref.stepId : labelOf(ref)}`;
      const run = `run this in a terminal in ${shell.cwd}:\n  foedrum resume ${line}\n`;
      const why = `foedrum resume opens ${agent.name} in a terminal, which a Claude Code session cannot hand over`;
      return { exitCode: 0, stdout: `${why}; ${run}`, stderr: '' };
    }
    if (!shell.terminal.tty) {
      const where = 'on Windows, a console window, or winpty in mintty';
      return failed(
        `stdin is not a terminal, and ${agent.name} needs one: run foedrum resume in a terminal (${where})`,
      );
    }
    const machine = { env: shell.env, platform: shell.platform, ...shell.disk };
    if (!agent.hasSession(session, machine)) {
      const kept = agent.sessionsKept === undefined ? '' : `: ${agent.sessionsKept}`;
      return failed(`the session ${session} of ${label} is not on this machine${kept}`);
    }
    // Empty for the agent in use, whose program the setup names.
    let otherProgram: string;
    try {
      const files = { program: '', programPath: shell.programPath };
      otherProgram = programFileFor(agent, shell.agent, files);
    } catch (error) {
      return failed(messageOf(error));
    }
    // The takeover sets serve up itself.
    if ('running' in target) return await shell.running({ batchId, stepId: ref.stepId });
    ready ??= await shell.setup();
    if (ready.kind === 'refused') return setupRefused(ready.problems);
    const { setup } = ready;
    const program = otherProgram || setup.claude;
    // Its worktree's repository, or every repository a Brewery order's checkouts hold.
    const recorded = 'worktree' in target ? [target.worktree] : target.checkouts;
    const places: { repository: ServeRepository; commit: string }[] = [];
    for (const { repo, commit } of recorded) {
      const repository = setup.repositories.find((each) => sameRepo(each.repo, repo));
      if (repository === undefined) return failed(`${repo} is no repository of this Brewery`);
      places.push({ repository, commit });
    }
    // The recipe the attempt ran under, which the batch may have left since; a prove attempt runs
    // the brewer of the attempt it proves.
    const of = brewerRefOf(state, ref);
    const recipe = attemptRecipeOf(state, of) ?? '';
    const ran = state.batches.get(of.batchId)?.steps.get(of.stepId)?.attempts.get(of.attempt);
    const asked = askedWhen(state, of.batchId, setup.repositories, ran);
    // Nothing else here reads the repository's files: unread, the shelf answers with the Brewery's.
    const unread = await projectLoader(shell.git ?? runGit, () => setup).readAsked(asked);
    if (unread !== undefined) {
      return failed(`attempt ${labelOf(ref)} of batch ${batchId}: ${unread}`);
    }
    const found = setup.brewers.find(recipe, of.stepId, asked);
    if (found === undefined) return failed(`recipe ${recipe} has no step ${of.stepId}`);
    // The settings of the step's agent, as its attempts get them, or of the backup that holds this
    // session's login: read of the attempt opened, not of the one a prove attempt proves.
    const backup = kept && kept.asked !== undefined ? kept.agent : undefined;
    let models: typeof setup.models;
    try {
      models = agentOfStep(backup ?? found.agent, setup.models, setup.agents);
    } catch (error) {
      return failed(`attempt ${labelOf(ref)} of batch ${batchId}: ${messageOf(error)}`);
    }
    // A step that moved to an agent of another kind since: this session is not that program's.
    if (ranOn !== undefined && ranOn.kind !== models.kind) models = ranOn;

    // The attempt's lease alone: the cleanup keeps its worktree, also of an ended batch
    // (worktreeClaims), a driver starts no other attempt of its step meanwhile, and a
    // second resume of the session, or of one in the same worktree, is refused: two would
    // overwrite each other's work. The batch stays free for its driver.
    const lastId = events.reduce((last, { id }) => Math.max(last, id), 0);
    const owner = `resume-${shell.pid}`;
    const key = attemptKey.encode(ref);
    const named = `attempt ${labelOf(ref)} of batch ${batchId}`;
    const made = 'worktree' in target ? attemptKey.encode(target.made) : undefined;
    // Takes or renews the lease, unless another owner's is alive: then that lease. The first
    // claim also refuses a batch that a driver took up since the log was read (serve's setup
    // takes seconds), in the transaction, so no attempt of the step starts in between. It folds only
    // the events after the first read: the whole log under the write lock would hold it for seconds.
    const claim = (first: boolean): Lease | string | undefined =>
      store.withTransaction((tx) => {
        const now = shell.now();
        let latest: State | undefined;
        if (first) {
          latest = fold(
            store.eventsAfter(lastId).map(({ event }) => event),
            state,
          );
          if (isRunning(latest, batchId)) {
            const { kind } = latest.batches.get(batchId)?.lane ?? {};
            return `${saidAs(latest, foldedBatch(latest, batchId))} is ${kind} now: run foedrum resume again to take it over`;
          }
        }
        const others = store.currentLeases(now).filter((lease) => lease.owner !== owner);
        const other = others.find((lease) => lease.attemptKey === key);
        if (other !== undefined) return other;
        const sharing =
          latest &&
          others.find((lease) =>
            claimedBy(latest, lease).some((each) => attemptKey.encode(each) === made),
          );
        if (sharing !== undefined) {
          const until = sharing.expiresAt.toISOString();
          return `${named} runs in a worktree that is open in ${sharing.owner} until ${until}`;
        }
        tx.putLease({
          attemptKey: key,
          owner,
          expiresAt: new Date(now.getTime() + defaultLeaseMs),
        });
        return undefined;
      });
    const other = claim(true);
    if (typeof other === 'string') return failed(other);
    if (other !== undefined) {
      return failed(`${named} is open in ${other.owner} until ${other.expiresAt.toISOString()}`);
    }
    // A renewal never ends the session: what goes wrong is said on the terminal.
    const renew = (): void => {
      try {
        const taken = claim(false);
        if (typeof taken === 'object') {
          const ends = 'the cleanup may remove its worktree once that claim ends';
          shell.say(`foedrum resume: lost the claim on ${named} to ${taken.owner}: ${ends}`);
        }
      } catch (error) {
        const message = messageOf(error);
        shell.say(`foedrum resume: could not renew the claim on ${named}: ${message}`);
      }
    };
    const stop = shell.heartbeat(defaultLeaseMs / 3, renew);
    try {
      const scratch = scoutFolderOf(found.brewer.output.schema, batchId, target.recorded);
      // The system may have cleared its temporary folder since the attempt ran.
      if (scratch !== undefined) mkdirSync(scratch, { recursive: true });
      const folder =
        scratch ??
        // A worktree is recreated as the attempt that made it, whose branch it is on.
        (await placeOf(
          'worktree' in target ? target.made : ref,
          places,
          'worktree' in target,
          (repository) => shell.worktrees(repository, setup.workRoot),
        ));
      // A Brewery order's folder is no repository's, so it gets no repository's tools.
      const [own] = places;
      const permissions = {
        ...attemptPermissions(
          found.brewer,
          'worktree' in target && own !== undefined ? own.repository.tools : [],
          setup.sandbox,
          setup.brewerEnv.base,
          models,
        ),
        // The session keeps the limits of the attempt it resumes.
        ...(found.held === undefined ? {} : { held: true as const }),
      };
      const settingsFile = settingsFileOf(setup.workRoot, ref);
      const opened = agent.openSession({
        cwd: folder,
        model: modelOf(models, found.brewer),
        effort: effortOf(models, found.brewer),
        rights: permissions,
        rules: attemptSystemPrompt(
          found.brewer,
          permissions.allow,
          settingsFile,
          toolNamesOf(agent),
        ),
        session: { kind: 'resume', id: session },
        settingsFile,
        // The attempt's environment, its forced variables included, with the terminal's own.
        env: buildBrewerEnv({
          base: { ...setup.brewerEnv.base, ...terminalEnv(shell.env, shell.platform) },
          brewer: found.brewer.env,
          forced: setup.brewerEnv.forced,
          platform: shell.platform,
        }),
      });
      writeRunFiles(shell, opened);
      const exitCode = await shell.claude(program, opened.args, folder, opened.env);
      return { exitCode, stdout: '', stderr: '' };
    } finally {
      stop();
      // Never another owner's lease.
      store.withTransaction((tx) => {
        const leases = store.currentLeases(shell.now());
        if (!leases.some((lease) => lease.attemptKey === key && lease.owner !== owner)) {
          tx.releaseLease(key);
        }
      });
    }
  } finally {
    store.close();
  }
};
