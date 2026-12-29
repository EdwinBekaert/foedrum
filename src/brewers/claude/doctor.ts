// What doctor says of claude's own variables: the ones of this machine no brewer gets, and where
// the agent's settings send the model traffic. Names only, never a value of a login.

import { environmentVariable } from '../../platform/executables.ts';

/**
 * The line for the variables `names` of doctor's environment, as they read on one line, and where
 * what they hold belongs.
 */
export const claudeIgnoredVariables = (names: readonly string[], shown: string): string => {
  const model = names.some((name) => name.toUpperCase() === 'ANTHROPIC_MODEL')
    ? ', and ANTHROPIC_MODEL\'s model in its "models"'
    : '';
  return `Ignored: no brewer gets ${shown} from this environment; a login goes in an "apiKeyHelper" in the agent's "settings" in models.jsonc, so no key is committed, and anything else a brewer needs of them in the "env" there${model}`;
};

/** The variable of an agent's settings that sends the model traffic elsewhere. */
const BASE_URL = 'ANTHROPIC_BASE_URL';

/**
 * Where the model traffic of the brewers on `agent` goes, by the address its settings set. Only the
 * origin is shown, since a user, password, path, query or fragment may hold a key; an address that
 * is not http or https is not quoted at all.
 */
export const claudeModelTraffic = (
  agent: string,
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
): string | undefined => {
  const address = environmentVariable(env, BASE_URL, platform);
  if (address === undefined) return undefined;
  const url = URL.parse(address);
  const setting = `${BASE_URL} in the settings of the agent ${agent}`;
  return url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')
    ? `Model traffic: ${setting} is not an http or https address doctor can read; its brewers are given it`
    : `Model traffic: ${url.origin} (${setting}); its brewers send their prompts and the code they read there`;
};
