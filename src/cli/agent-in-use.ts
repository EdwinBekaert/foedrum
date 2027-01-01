// The agent foedrum.jsonc names, as doctor reads it from the Brewery's files, and whether the agents
// in use log their program in themselves. The rules are docs/design/recipes/configuration.md's.

import { hasOwnLogin } from '../brewers/claude/kind.ts';
import { type BreweryFile, type BreweryFiles, loadRecipes } from '../engine/recipe-files.ts';
import { rolesOf } from '../engine/roles.ts';
import { BreweryConfig } from '../schemas/brewery-config.ts';
import { type Agent, agentOf, DEFAULT_AGENT } from '../schemas/models.ts';
import { readJsonc } from '../schemas/read.ts';
import { agentsInUse, mergedModels } from './serve-config.ts';

/** foedrum.jsonc, the agent it names and, when the files were read whole, every agent. */
const readAgents = (
  config: string | undefined,
  models: string | undefined,
  defaults: BreweryFile | undefined,
  modelsUnreadable: string | undefined,
) => {
  const read = config === undefined ? undefined : readJsonc(config, BreweryConfig);
  const settings = read?.valid ? read.value : undefined;
  // A file that could not be read may set another address or login: the agents are then unknown.
  const agents =
    settings !== undefined && modelsUnreadable === undefined
      ? mergedModels(models, defaults, [])
      : undefined;
  return { settings, name: settings?.agent ?? DEFAULT_AGENT, agents: agents ?? {} };
};

/** The agent foedrum.jsonc names, and its block when its files were read whole. */
export const agentInUse = (
  config: string | undefined,
  models: string | undefined,
  defaults: BreweryFile | undefined,
  modelsUnreadable?: string,
): { name: string; agent: Agent | undefined } => {
  const { name, agents } = readAgents(config, models, defaults, modelsUnreadable);
  return { name, agent: agentOf(agents, name) };
};

/**
 * Whether the program's own login is asked for: foedrum.jsonc's agent is known, and it or an agent
 * a brewer step names does not log its program in itself; for one that does, the program's own
 * login says nothing.
 */
export const agentAsksLogin = (
  config: string | undefined,
  models: string | undefined,
  brewery: BreweryFiles | undefined,
  modelsUnreadable?: string,
): boolean => {
  const defaults = brewery?.defaults?.models;
  const { settings, name, agents } = readAgents(config, models, defaults, modelsUnreadable);
  if (agentOf(agents, name) === undefined) return false;
  const loaded = brewery && loadRecipes(brewery, settings?.turnedOff, rolesOf(settings));
  const steps = loaded?.valid ? loaded.catalog.stepLevels : [];
  return agentsInUse(agents, name, steps).some((used) => !hasOwnLogin(used.agent.settings));
};
