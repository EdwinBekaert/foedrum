// The kinds of agent Foedrum knows, each by its object. What asks whether this process runs inside
// an agent's session asks every one of them, not only the agent in use.

import { randomUUID } from 'node:crypto';
import {
  type AgentIsolation,
  type AgentProgram,
  CHECKS_ON_WINDOWS,
  type IsolationMachine,
  readsGhLogin,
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
