// What `foedrum init` sets up of claude in a Brewery: the plugin, from this repository as its
// marketplace, installed on each machine and enabled for every session opened there.

import { isObject } from '../../checks/citations.ts';
import type { AgentInstall } from '../agent.ts';

const PLUGIN = 'foedrum@foedrum';

/** `file` is claude's settings file in the Brewery, by its path from the Brewery's root. */
export type ClaudeInstall = AgentInstall & { readonly file: string };

export const CLAUDE_PLUGIN: ClaudeInstall = {
  commands: [
    'claude plugin marketplace add EdwinBekaert/foedrum',
    `claude plugin install ${PLUGIN} --scope project`,
  ],
  file: '.claude/settings.json',
  settings: (existing) => ({
    ...existing,
    enabledPlugins: {
      ...(isObject(existing.enabledPlugins) ? existing.enabledPlugins : {}),
      [PLUGIN]: true,
    },
  }),
};
