// The kinds of agent Foedrum knows, each by its object. What asks whether this process runs inside
// an agent's session asks every one of them, not only the agent in use.

import type { AgentProgram } from './agent.ts';
import { claudeAgent } from './claude/agent.ts';

export const AGENTS: readonly AgentProgram[] = [claudeAgent];
