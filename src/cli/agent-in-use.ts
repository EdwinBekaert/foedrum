// The agent foedrum.jsonc names, as doctor reads it from the Brewery's files, and whether it logs
// its program in itself. The rules are docs/design/recipes/configuration.md's.

import { hasOwnLogin } from '../brewers/claude/kind.ts';
import type { BreweryFile } from '../engine/recipe-files.ts';
import { BreweryConfig } from '../schemas/brewery-config.ts';
import { type Agent, agentOf, DEFAULT_AGENT } from '../schemas/models.ts';
import { readJsonc } from '../schemas/read.ts';
import { mergedModels } from './serve-config.ts';

/** The agent foedrum.jsonc names, and its block when its files were read whole. */
export const agentInUse = (
  config: string | undefined,
  models: string | undefined,
  defaults: BreweryFile | undefined,
  modelsUnreadable?: string,
): { name: string; agent: Agent | undefined } => {
  const read = config === undefined ? undefined : readJsonc(config, BreweryConfig);
  const name = read?.valid ? (read.value.agent ?? DEFAULT_AGENT) : DEFAULT_AGENT;
  // A file that could not be read may set another address or login: the agent is then unknown.
  const agent =
    read?.valid && modelsUnreadable === undefined
      ? agentOf(mergedModels(models, defaults, []) ?? {}, name)
      : undefined;
  return { name, agent };
};

/**
 * Whether the program's own login is asked for: the agent in use is known and does not log its
 * program in itself, which would make the program's own login say nothing.
 */
export const agentAsksLogin = (
  config: string | undefined,
  models: string | undefined,
  defaults: BreweryFile | undefined,
  modelsUnreadable?: string,
): boolean => {
  const { agent } = agentInUse(config, models, defaults, modelsUnreadable);
  return agent !== undefined && !hasOwnLogin(agent.settings);
};
