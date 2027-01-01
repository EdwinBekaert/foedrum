// Whether the agent a brewer step runs on can run it: models.jsonc must define it, and translate
// the step's level and effort (docs/design/recipes/configuration.md).

import { type Agents, agentOf, undefinedAgent } from '../schemas/models.ts';
import type { StepLevels } from './recipe-files.ts';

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
  const agent = agentOf(agents, name);
  if (agent === undefined) {
    return named === undefined ? [] : [`${step}: ${undefinedAgent(agents, name)}`];
  }
  const which = `which the agent "${name}" in models.jsonc has no`;
  return [
    ...(Object.hasOwn(agent.models, model)
      ? []
      : [`${step} names the level "${model}", ${which} model for`]),
    ...(Object.hasOwn(agent.efforts, effort)
      ? []
      : [`${step} names the effort "${effort}", ${which} effort for`]),
  ];
};
