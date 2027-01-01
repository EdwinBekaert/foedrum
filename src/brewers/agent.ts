// An agent program as Foedrum drives it: the object each kind of agent has. It builds what a run or
// a session is started with, reads what the program writes and knows its sessions; the runners do
// the rest. The rules are docs/design/recipes/how-a-brewer-runs.md's and, for sessions,
// docs/design/recipes/interactive-steps.md's.

import type { Duplex } from 'node:stream';
import type { SetupRun } from '../checks/setup.ts';
import type { Diagnosis, DoctorFacts } from '../cli/doctor.ts';
import type { Env } from '../engine/brewer-env.ts';
import type { InputSize } from '../engine/brewer-runner.ts';
import type { ReviewedTree } from '../engine/finding-places.ts';
import type { PlanRepository } from '../engine/plan-touches.ts';
import type { Timers } from '../platform/processes.ts';
import type { AttemptReads, HeardComments, OutOfTokens, Usage } from '../schemas/events.ts';
import type { HouseYeastSelection } from '../schemas/house-yeast.ts';
import type { ModelLevel } from '../schemas/models.ts';
import type { BaseMerge } from '../workspace/attempt-commits-git.ts';
import type { OwnRemote } from '../workspace/clone-git.ts';
import type { AttemptSystemPrompt } from './attempt-session.ts';
import type { AttemptPermissions } from './attempt-settings.ts';
import type { ClaudeCall, ClaudeSession } from './claude/command.ts';
import type { StreamAsk, StreamReader } from './claude/stream.ts';
import type { BrewerPrompt } from './prompt.ts';
import type { SendBackPlan } from './send-back.ts';

/** Everything one attempt needs, prepared by the engine (its worktree, prompt and session). */
export interface AttemptPlan {
  /** The attempt's worktree; the out doc's path is relative to it. */
  cwd: string;
  /** The brewer's environment (buildBrewerEnv). */
  env: NodeJS.ProcessEnv;
  /** Only a prompt from assembleBrewerPrompt; it goes on stdin. */
  prompt: BrewerPrompt;
  /** Each input of the prompt and its size in characters, in the prompt's order. */
  inputSizes?: readonly InputSize[];
  /** A new session's id is empty for an agent that picks its own, until the agent gives it. */
  call: Omit<ClaudeCall, 'settingsFile'>;
  /**
   * The level the call's model is named for and the agent that names it, which a refused or a
   * switched model's reason says; every plan of a recipe's brewer step has them.
   */
  asked?: { level: ModelLevel; agent: string };
  /** The kind of that agent, whose program the runner drives; every plan `planAttempt` makes has it. */
  kind?: string;
  permissions: AttemptPermissions;
  /** Where the runner writes the attempt's settings file. */
  settingsFile: string;
  /**
   * The engine's fixed rules, which the runner writes to their file for the agent's program to
   * append to its own; every plan `planAttempt` makes has them.
   */
  systemPrompt?: AttemptSystemPrompt;
  /**
   * For a brewer that produces commits: the clone its worktree was added to and the attempt's
   * branch, where its commits are counted, never what its worktree says; and the merges of the
   * base the ledger recorded for the batch, which the count leaves out.
   */
  commits?: { clone: string; branch: string; baseMerges: readonly BaseMerge[] };
  /**
   * The repository's setup: the runner runs it in the worktree before the agent starts, in the
   * checks' environment, killed before the attempt's deadline.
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
   * For a new session in the worktree of an earlier one: the runner clears the out doc left there
   * before it starts.
   */
  takenOver?: true;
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

/** What the runner asks of one run's output, and when its reader stops the run. */
export type OutputAsk = StreamAsk;

/** Reads one run's output into Foedrum's facts, receipt and progress. */
export type OutputReader = StreamReader;

/** What one run of the program is started with, and the files written for it first. */
export interface AgentRun {
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  stdin: BrewerPrompt;
  /**
   * The run's settings in the program's own format: the file's text, written as it is, or claude's
   * data, written as JSON. A session's writer holds data to claude's schema, so the object of
   * another program gives its text.
   */
  settings: { file: string; content: object | string };
  systemPrompt?: AttemptSystemPrompt | undefined;
}

/** What an attempt may do, as its brewer's rules say it. */
export interface AgentRights {
  allow: readonly string[];
  deny: readonly string[];
}

/** The program's own rules for an attempt's rights, and the tools its session has. */
export interface AgentPermissions {
  allow: readonly string[];
  deny: readonly string[];
  tools: readonly string[];
}

/** What a session with the engineer is opened with, in Foedrum's words. */
export interface SessionOpening {
  /** The worktree the session runs in. */
  cwd: string;
  model: string;
  effort: ClaudeCall['effort'];
  /** What the session may do. */
  rights: AttemptPermissions;
  /** The engine's fixed rules. */
  rules?: AttemptSystemPrompt | undefined;
  /** The session's first message, one line of the engine's own. */
  firstMessage?: string | undefined;
  /**
   * A session that starts with the id the runner chose, or one that goes on. The id of a new one is
   * empty for an agent that picks its own.
   */
  session: ClaudeSession;
  /** The attempt's settings file. */
  settingsFile: string;
  /** The environment the runner built for the session. */
  env: Readonly<Record<string, string>>;
}

/** What a session with the engineer is started with, and the files written for it first. */
export type AgentSession = Omit<AgentRun, 'stdin' | 'env'> & Pick<SessionOpening, 'env'>;

/** What of this machine an agent reads to find a session it keeps. */
export interface SessionMachine {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  /** The person's home folder. */
  home: string;
  /** A folder's subfolders, none when it is missing. */
  folders: (path: string) => readonly string[];
  exists: (path: string) => boolean;
}

/** What of this machine an agent wakes a session with. */
export interface TellMachine extends Pick<SessionMachine, 'env' | 'platform' | 'home'> {
  /** The person's user id, which Windows has none of. */
  uid?: number | undefined;
  /** A path's own entry, a link's and not its target's; throws when there is none. */
  lstat: (path: string) => { uid: number; isSocket(): boolean; isSymbolicLink(): boolean };
  /** A connection to a session's address, which emits `connect` once it is open. */
  connect: (address: string) => Duplex;
  timers: Timers;
  random: (size: number) => Uint8Array;
}

/** Whether the program's inbox took a whole message, in words, or why it did not. */
export type TellAnswer = { delivered: true; said: string } | { delivered: false; why: string };

/** What the variables of a process say of the agent's session it runs inside, if any. */
export interface InsideSession {
  /** The session keeps the terminal, so no other session can open in it. */
  keepsTerminal: boolean;
  /** The session's id, which names a driver run inside it. */
  id?: string | undefined;
}

/** What a command answered: its exit code, `null` when it could not start or was killed. */
export interface CommandAnswer {
  exitCode: number | null;
  output: string;
}

/** A limit or a refused key an attempt of the agent recorded, with when, which still holds. */
export type Remembered = { at: string } & ({ outOfTokens: OutOfTokens } | { refusedKey: true });

/** What Foedrum knows of an agent as it asks whether the agent can serve a model. */
export interface ServeFacts {
  /** What the version command answered; undefined when the program is not on PATH. */
  version: CommandAnswer | undefined;
  /** What the login check answered; undefined for an agent with a login of its own. */
  login: CommandAnswer | undefined;
  remembered: readonly Remembered[];
}

/**
 * Yes, or no with its reason. A `fix` marks a no that a person must put right before any brewer
 * runs; a no without one is what the agent's own earlier attempts remember.
 */
export type ServeAnswer = { serves: true } | { serves: false; why: string; fix?: string };

/** One thing a program cannot do, worded to follow `it cannot`. */
export interface Cannot {
  what: string;
  /** Set when it is a right the program cannot hold a brewer to. */
  right?: true;
}

/** What of a program's own no file outside its object may name. */
export interface AgentWords {
  flags: readonly string[];
  /** Names of environment variables; one that ends in `_` stands for every name it starts. */
  variables: readonly string[];
  tools: readonly string[];
  /** Texts the program prints or takes, as it writes them. */
  texts: readonly string[];
}

/** What `foedrum init` sets up of a program in a Brewery. */
export interface AgentInstall {
  /** The commands each machine runs once, in the Brewery. */
  commands: readonly string[];
  /** The content of the program's settings file in the Brewery, over what it holds. */
  settings(existing: Readonly<Record<string, unknown>>): Record<string, unknown>;
}

/** What doctor says where `who`, such as `A brewer runs`, is held by no sandbox. */
export const readsGhLogin = (who: string): string =>
  `${who} as you here, so it can still read gh's login from the OS keyring or its hosts file.`;

/** What doctor says of check steps on native Windows, whatever agent's brewers run there. */
export const CHECKS_ON_WINDOWS =
  "On native Windows, check steps run outside any sandbox, so they can still read gh's login.";

/** How a program keeps a brewer apart from the person on one machine, as doctor says it. */
export type AgentIsolation = Pick<Diagnosis, 'isolation' | 'advice' | 'problems'>;

/** What of the machine says which level a program's sandbox reaches there. */
export type IsolationMachine = Pick<DoctorFacts, 'platform' | 'kernelRelease' | 'tools'>;

export interface AgentProgram {
  /**
   * The program's name, as a refusal to start names it; the kind models.jsonc names and the command
   * on PATH.
   */
  readonly name: string;
  /** The oldest version of the program Foedrum runs on, when it needs one. */
  readonly neededVersion?: readonly number[] | undefined;
  /** The arguments that check the program's own login: exit 0 when logged in and 1 when not. */
  readonly loginCheckArgs?: readonly string[] | undefined;
  /** Whether a review session, whose command line is built for one program, runs on this one. */
  readonly reviews?: true;
  /** How long the program keeps a session, said of one that is not on this machine. */
  readonly sessionsKept?: string;
  /** The top-level folders that hold the people's own setup of the program, which no brewer changes. */
  readonly ownFolders?: readonly string[];
  readonly install?: AgentInstall;
  /** Left out by a program with no sandbox of its own, whose brewers its permission rules hold. */
  isolation?(machine: IsolationMachine): AgentIsolation;
  /** The program's rules and tool list for `rights`. */
  permissions(rights: AgentRights): AgentPermissions;
  /** The variables the program's login needs: by name, and by the start of a name. */
  readonly login: { names: readonly string[]; prefixes: readonly string[] };
  /** Whether what the program said on stderr is a refusal its next start would meet again. */
  lastingRefusal(stderr: string): boolean;
  /**
   * Whether what the program said on stderr as it refused to start is that its login key was
   * refused; left out by one that says so in its output only.
   */
  refusedKey?(stderr: string): boolean;
  /** A run that starts the plan's session. */
  runTask(plan: AttemptPlan): AgentRun;
  /** A run that resumes the plan's session with `message`. */
  continueTask(plan: AttemptPlan, message: BrewerPrompt): AgentRun;
  /** A reader of one run's output, which started at `startedAt`. */
  read(asked: OutputAsk, startedAt: Date): OutputReader;
  /** A session with the engineer, in the foreground: a new one, or one that goes on. */
  openSession(opening: SessionOpening): AgentSession;
  /**
   * Only an agent that picks its own session ids has it, so that a new session of it starts with
   * none: the id of the session with the engineer that was opened in `cwd` at `startedAt`, once the
   * program keeps one.
   */
  sessionId?(opened: { cwd: string; startedAt: Date }): string | undefined;
  /**
   * Wakes the session `sessionId` with `text`, marked as data from another session. Left out by a
   * program whose sessions read a message only at their next turn.
   */
  tell?(sessionId: string, text: string, machine?: TellMachine): Promise<TellAnswer>;
  /** Whether `id` is a session id the program takes. */
  takesSessionId(id: string): boolean;
  /** Whether the program keeps the session `id` on this machine. */
  hasSession(id: string, machine: SessionMachine): boolean;
  /** What `env` says of a session of the program that this process runs inside. */
  insideSession(
    env: Readonly<Record<string, string | undefined>>,
    platform: NodeJS.Platform,
  ): InsideSession;
  /** The variables that tell a process it runs inside a session of the program. */
  readonly sessionVariables: readonly string[];
  /** Whether the program can serve `model`, by what Foedrum knows of it. */
  canServe(model: string, facts: ServeFacts): ServeAnswer;
  /** What the program cannot do, which the person is shown. */
  cannot(): readonly Cannot[];
  /** What the person should know before a step runs on `model`, if the program has any. */
  modelNote?(model: string): string | undefined;
}
