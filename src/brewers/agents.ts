// The kinds of agent Foedrum knows, each by its object. What asks whether this process runs inside
// an agent's session asks every one of them, not only the agent in use.

import { randomUUID } from 'node:crypto';
import { isBefore, printedVersion } from '../platform/tool-versions.ts';
import {
  type AgentIsolation,
  type AgentProgram,
  CHECKS_ON_WINDOWS,
  type CommandAnswer,
  type IsolationMachine,
  readsGhLogin,
  type ServeAnswer,
} from './agent.ts';
import { claudeAgent } from './claude/agent.ts';

export const AGENTS: readonly AgentProgram[] = [claudeAgent];

/** The object of the kind of agent models.jsonc names, or undefined for a kind Foedrum lacks. */
export const programOf = (kind: string): AgentProgram | undefined =>
  AGENTS.find((agent) => agent.name === kind);

/** What a runner picks the object of a plan's kind with. */
export interface ProgramPick {
  /** The object a plan runs on when its kind picks no other. */
  agent: AgentProgram;
  /** The object of a kind; without it every plan runs on `agent`. */
  programOf?: typeof programOf | undefined;
}

/** The object that runs a plan of the kind `kind`, picked at each start. */
export const programFor = (kind: string | undefined, pick: ProgramPick): AgentProgram =>
  (kind === undefined ? undefined : pick.programOf?.(kind)) ?? pick.agent;

/**
 * The object an attempt's fixed rules take their tool names from: none for claude, whose names are
 * the rules' own, so its permissions are asked for the brewer's rights alone.
 */
export const toolNamesOf = (agent: AgentProgram): AgentProgram | undefined =>
  agent === claudeAgent ? undefined : agent;

/** What finds the program a picked object is started as. */
export interface ProgramFiles {
  /** The file of the program of the object `agent` of the pick. */
  program: string;
  /**
   * The file of the program `name` on this machine, undefined where it is not installed; without it
   * every object starts `program`.
   */
  programPath?: ((name: string) => string | undefined) | undefined;
}

/** The file `agent` is started as; throws, naming it, where its program is not installed. */
export const programFileFor = (
  agent: AgentProgram,
  inUse: AgentProgram,
  { program, programPath }: ProgramFiles,
): string => {
  if (agent === inUse || programPath === undefined) return program;
  const found = programPath(agent.name);
  if (found === undefined) {
    throw new Error(`${agent.name} is not installed: no program of that name is on the PATH`);
  }
  return found;
};

/** The no of a `program` older than its object needs, by what its version command answered. */
export const tooOld = (
  { name, neededVersion }: AgentProgram,
  version: CommandAnswer | undefined,
): (Extract<ServeAnswer, { serves: false }> & { fix: string }) | undefined => {
  const found = printedVersion(version);
  if (neededVersion === undefined || found === undefined || !isBefore(found, neededVersion)) {
    return undefined;
  }
  const needed = neededVersion.join('.');
  return {
    serves: false,
    why: `${name} ${found} is older than ${needed}, which Foedrum needs`,
    fix: `update ${name} to ${needed} or later`,
  };
};

/**
 * What a program with no sandbox of its own is held by: its permission rules alone. Check steps
 * keep Foedrum's own sandbox, so what that one lacks here is still said.
 */
const noSandbox = ({ platform, tools }: IsolationMachine): AgentIsolation => ({
  isolation: { level: 'permissions only', why: "the agent's program has no sandbox" },
  advice: [
    platform === 'win32'
      ? `${readsGhLogin('A brewer or a check step runs')} ${CHECKS_ON_WINDOWS}`
      : readsGhLogin('A brewer runs'),
  ],
  problems:
    platform === 'linux' && tools.bwrap === undefined
      ? [
          {
            required: false,
            what: 'bubblewrap (bwrap) not found',
            fix: 'install bubblewrap: check steps run only in its sandbox',
          },
        ]
      : [],
});

/** The level of `program`'s brewers on this machine, its object's to say where it has a sandbox. */
export const isolationOf = (
  program: AgentProgram | undefined,
  machine: IsolationMachine,
): AgentIsolation => program?.isolation?.(machine) ?? noSandbox(machine);

/** The id a new session of `agent` starts with: none for an agent that picks its own. */
export const newSessionId = (agent: AgentProgram): string | undefined =>
  agent.sessionId === undefined ? randomUUID() : undefined;

/** The session id a new attempt on the kind `kind` is planned with: empty where there is none. */
export const plannedSessionId = (kind: string): string =>
  newSessionId(programFor(kind, { agent: claudeAgent, programOf })) ?? '';

type Env = Readonly<Record<string, string | undefined>>;

/** Whether this process runs inside an agent's session that keeps the terminal. */
export const keepsTerminal = (env: Env, platform: NodeJS.Platform): boolean =>
  AGENTS.some((agent) => agent.insideSession(env, platform).keepsTerminal);

/** The id of the agent's session this process runs inside, if any. */
export const insideSessionId = (env: Env, platform: NodeJS.Platform): string | undefined =>
  AGENTS.map((agent) => agent.insideSession(env, platform).id).find(
    (id) => id !== undefined && id !== '',
  );

/** The variables that tell a process it runs inside an agent's session. */
export const allSessionVariables = (): readonly string[] =>
  AGENTS.flatMap((agent) => agent.sessionVariables);
