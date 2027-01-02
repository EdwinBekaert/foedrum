// What the claude session of `foedrum barkeeper` is started with: its settings and its environment
// (docs/design/humans/barkeeper.md). Its limits are these and claude/barkeeper.ts's, never the
// tools of the brewer file, which gives its prompt alone.

import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBrewerEnv } from '../engine/brewer-env.ts';
import { FOEDRUM_DEFAULTS } from '../engine/brewery-files.ts';
import { withoutGitHubTokens } from '../platform/env.ts';
import { shellWord } from '../platform/new-window.ts';
import { AgentSettings } from '../schemas/attempt-settings.ts';
import {
  BARKEEPER_LEFT_OUT,
  BARKEEPER_VARIABLES,
  barkeeperRules,
  type DiscussionRules,
  discussionRules,
  HOOKED_TOOL,
} from './claude/barkeeper.ts';

/** The variables every session has, whatever the environment or the agent's settings say. */
const FORCED = { FOEDRUM_SURFACE: 'barkeeper', ...BARKEEPER_VARIABLES };

/** claude's environment: the engineer's, whose gh login its commands use, with no GitHub token. */
export const barkeeperEnv = (
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): Record<string, string> =>
  buildBrewerEnv({
    base: Object.fromEntries(
      Object.entries(withoutGitHubTokens(env, platform)).flatMap(([name, value]) =>
        value === undefined || BARKEEPER_LEFT_OUT.test(name) ? [] : [[name, value]],
      ),
    ),
    brewer: {},
    forced: FORCED,
    platform,
  });

/** The docs the installed package holds, which the session reads to look things up. */
export const SHIPPED_DOCS = resolve(FOEDRUM_DEFAULTS, '..', 'docs');

// The hook's own limit is shorter: this is claude's, should the script not get to it.
const HOOK_TIMEOUT_S = 30;

// Beside this module, as source or as built.
const script = (name: string): string => {
  const module = fileURLToPath(import.meta.url);
  return join(module, '..', `${name}${extname(module)}`);
};

// claude takes one line for a shell to run here, not a program and its arguments.
const statusLineCommand = (): string =>
  [process.execPath, script('barkeeper-status-line-main')].map(shellWord).join(' ');

export interface SessionSettingsInput {
  webAccess: boolean;
  /**
   * The checkouts' folders: with the Brewery, claude's working directory, and the shipped docs, all
   * it may read.
   */
  checkouts: readonly string[];
  /** The agent's `settings` of models.jsonc. */
  agentSettings: Readonly<Record<string, unknown>> | undefined;
}

/** What the settings files of both sessions hold, around what is each one's own. */
const sessionSettings = (
  agentSettings: SessionSettingsInput['agentSettings'],
  env: Readonly<Record<string, string>>,
  rules: ReturnType<typeof barkeeperRules>,
  directories: readonly string[],
) => {
  const login = AgentSettings.parse(agentSettings ?? {});
  return {
    ...login,
    env: { ...login.env, ...env },
    permissions: {
      ...rules,
      // A read outside the working directories is refused, not asked about.
      blockReadsOutsideWorkingDirectories: true,
      additionalDirectories: [...directories],
    },
    hooks: {
      PreToolUse: [
        {
          matcher: HOOKED_TOOL,
          hooks: [
            {
              type: 'command',
              command: process.execPath,
              args: [script('barkeeper-hook-main')],
              timeout: HOOK_TIMEOUT_S,
              // Without it claude runs the call when the hook does not start or ends otherwise.
              onFailure: 'block',
            },
          ],
        },
      ],
    },
    disableBundledSkills: true,
  };
};

/** claude's settings file of the session. */
export const barkeeperSettings = ({
  webAccess,
  checkouts,
  agentSettings,
}: SessionSettingsInput) => ({
  ...sessionSettings(agentSettings, FORCED, barkeeperRules(webAccess), [
    ...checkouts,
    SHIPPED_DOCS,
  ]),
  statusLine: { type: 'command', command: statusLineCommand() },
});

/**
 * claude's settings file of a helper: the session's denied files, reads of `folders` beside its
 * working folder, and no hook, as it has no shell.
 */
export const helperSettings = ({
  folders,
  agentSettings,
}: {
  folders: readonly string[];
  agentSettings: SessionSettingsInput['agentSettings'];
}) => {
  const rules = { allow: [], ask: [], deny: barkeeperRules(false).deny };
  const { hooks, ...settings } = sessionSettings(
    agentSettings,
    BARKEEPER_VARIABLES,
    rules,
    folders,
  );
  return settings;
};

// A discussion is the Barkeeper's session but for its surface, which its commands are bound by.
const DISCUSSION = { FOEDRUM_SURFACE: 'discussion' };

/** Names, in the environment of a discussion's commands, the file that binds them to its ticket. */
export const TALK_FILE = 'FOEDRUM_TALK';

/** claude's environment of a discussion, whose commands `talkFile` binds to its ticket. */
export const discussionEnv = (
  env: Readonly<Record<string, string>>,
  talkFile: string,
): Record<string, string> => ({ ...env, ...DISCUSSION, [TALK_FILE]: talkFile });

/** claude's settings file of a discussion, which reads its checkouts and nothing else. */
export const discussionSettings = ({
  checkouts,
  agentSettings,
  ...rules
}: DiscussionRules & Pick<SessionSettingsInput, 'checkouts' | 'agentSettings'>) =>
  sessionSettings(
    agentSettings,
    { ...BARKEEPER_VARIABLES, ...DISCUSSION },
    discussionRules(rules),
    checkouts,
  );
