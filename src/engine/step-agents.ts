// The agent a brewer step runs on, and whether it can run it: models.jsonc must define it, and
// translate the step's level and effort (docs/design/recipes/configuration.md).

import { type Agent, type Agents, agentOf, chainOf, undefinedAgent } from '../schemas/models.ts';
import type { StepLevels } from './recipe-files.ts';

/**
 * The agent a step that names `named` runs on, `fallback` when it names none. Throws when `agents`
 * lacks the named one: it never falls back to another login.
 */
export const agentOfStep = (
  named: string | undefined,
  fallback: Agent,
  agents: Agents = {},
): Agent => {
  if (named === undefined) return fallback;
  const agent = agentOf(agents, named);
  if (agent === undefined) throw new Error(undefinedAgent(agents, named));
  return agent;
};

/** The agents by name, and the one a step that names none runs on. */
export interface StepAgents {
  agents: Agents;
  fallback: string;
}

/**
 * One line for each reason the agent of `step` cannot run it. An undefined agent the step does not
 * name is left to the reader of foedrum.jsonc, which names it.
 */
export const stepAgentProblems = (
  { path, stepId, brewer, agent: named, model, effort }: StepLevels,
  { agents, fallback }: StepAgents,
): string[] => {
  const name = named ?? fallback;
  const step = `${path}: step "${stepId}" of the brewer "${brewer}"`;
  if (agentOf(agents, name) === undefined) {
    return named === undefined ? [] : [`${step}: ${undefinedAgent(agents, name)}`];
  }
  // A backup runs the same step, so it translates the same level and effort.
  return chainOf(agents, name).flatMap((each) => {
    // `chainOf` holds defined agents only, its first checked above.
    const agent = agentOf(agents, each) as Agent;
    const which = `which the agent "${each}" in models.jsonc has no`;
    return [
      ...(Object.hasOwn(agent.models, model)
        ? []
        : [`${step} names the level "${model}", ${which} model for`]),
      ...(Object.hasOwn(agent.efforts, effort)
        ? []
        : [`${step} names the effort "${effort}", ${which} effort for`]),
    ];
  });
};
