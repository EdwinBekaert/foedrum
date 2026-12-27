// The kinds of agent Foedrum knows, each by its object. What asks whether this process runs inside
// an agent's session asks every one of them, not only the agent in use.

import { randomUUID } from 'node:crypto';
import type { AgentProgram } from './agent.ts';
import { claudeAgent } from './claude/agent.ts';

export const AGENTS: readonly AgentProgram[] = [claudeAgent];

/** The object of the kind of agent models.jsonc names, or undefined for a kind Foedrum lacks. */
export const programOf = (kind: string): AgentProgram | undefined =>
  AGENTS.find((agent) => agent.name === kind);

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
