// The agent foedrum.jsonc names, as doctor reads it from the Brewery's files, and whether the agents
// in use log their program in themselves. The rules are docs/design/recipes/configuration.md's.

import { hasOwnLogin } from '../brewers/claude/kind.ts';
import { type BreweryFile, type BreweryFiles, loadRecipes } from '../engine/recipe-files.ts';
import { rolesOf } from '../engine/roles.ts';
import { BreweryConfig } from '../schemas/brewery-config.ts';
import { agentOf, DEFAULT_AGENT } from '../schemas/models.ts';
import { readJsonc } from '../schemas/read.ts';
import { agentsInUse, mergedModels } from './serve-config.ts';

/** foedrum.jsonc, the agent it names and, when the files were read whole, every agent. */
export const readAgents = (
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
  return { settings, name: settings?.agent ?? DEFAULT_AGENT, agents };
};

// foedrum.jsonc's agent and each one a brewer step names; none where the files do not say.
const inUseBy = (
  config: string | undefined,
  models: string | undefined,
  brewery: BreweryFiles | undefined,
  modelsUnreadable: string | undefined,
) => {
  const defaults = brewery?.defaults?.models;
  const { settings, name, agents } = readAgents(config, models, defaults, modelsUnreadable);
  if (agents === undefined || agentOf(agents, name) === undefined) return [];
  const loaded = brewery && loadRecipes(brewery, settings?.turnedOff, rolesOf(settings));
  const steps = loaded?.valid ? loaded.catalog.stepLevels : [];
  return agentsInUse(agents, name, steps);
};

/** The kinds of the agents in use, each one's program asked by doctor, once each. */
export const agentKindsInUse = (
  config: string | undefined,
  models: string | undefined,
  brewery: BreweryFiles | undefined,
  modelsUnreadable?: string,
): string[] => [
  ...new Set(
    inUseBy(config, models, brewery, modelsUnreadable).map(({ agent }) => String(agent.kind)),
  ),
];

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
): boolean =>
  inUseBy(config, models, brewery, modelsUnreadable).some(
    (used) => !hasOwnLogin(used.agent.settings),
  );
