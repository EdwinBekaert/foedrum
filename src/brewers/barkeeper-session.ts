// What the claude session of `foedrum barkeeper` is started with: its command line, its settings
// and its environment (docs/design/humans/barkeeper.md). Its limits are these, never the tools of
// the brewer file, which gives its prompt alone.

import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBrewerEnv } from '../engine/brewer-env.ts';
import { FOEDRUM_DEFAULTS } from '../engine/brewery-files.ts';
import { withoutGitHubTokens } from '../platform/env.ts';
import { shellWord } from '../platform/new-window.ts';
import { AgentSettings } from '../schemas/attempt-settings.ts';
import type { ClaudeEffort } from '../schemas/models.ts';
import { mcpOnly } from '../schemas/primitives.ts';

/** The variables every session has, whatever the environment or the agent's settings say. */
const FORCED = {
  FOEDRUM_SURFACE: 'barkeeper',
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
};

// A login exported in the shell would take the place of the agent's, and the two modes would
// leave the hook out.
const LEFT_OUT = /^(?:anthropic_.*|claude_code_safe_mode|claude_code_simple)$/i;

/** claude's environment: the engineer's, whose gh login its commands use, with no GitHub token. */
export const barkeeperEnv = (
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): Record<string, string> =>
  buildBrewerEnv({
    base: Object.fromEntries(
      Object.entries(withoutGitHubTokens(env, platform)).flatMap(([name, value]) =>
        value === undefined || LEFT_OUT.test(name) ? [] : [[name, value]],
      ),
    ),
    brewer: {},
    forced: FORCED,
    platform,
  });

const WEB_TOOLS = ['WebSearch', 'WebFetch'];

/** The built-in tools of the session: none that edits a file, starts an agent or runs a skill. */
export const barkeeperTools = (webAccess: boolean): string[] => [
  'Bash',
  'Read',
  'Grep',
  'Glob',
  ...(webAccess ? WEB_TOOLS : []),
];

// Denied anywhere on disk, so no path of the Brewery or of a checkout has to be written as a glob:
// models.jsonc and local.jsonc can hold a login, and a `.env` file holds secrets.
const DENIED_FILES = ['models.jsonc', '.foedrum/local.jsonc', '*.env', '.env.*'].map(
  (file) => `Read(//**/${file})`,
);

/** The docs the installed package holds, which the session reads to look things up. */
export const SHIPPED_DOCS = resolve(FOEDRUM_DEFAULTS, '..', 'docs');

// Foedrum's own words: claude takes it as the engineer's, so it holds no text of the log.
const FIRST_MESSAGE = 'Open the session: say what waits on me, or that nothing does.';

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

/** The `claude --settings` of the session. */
export const barkeeperSettings = ({
  webAccess,
  checkouts,
  agentSettings,
}: SessionSettingsInput) => {
  const login = AgentSettings.parse(agentSettings ?? {});
  return {
    ...login,
    env: { ...login.env, ...FORCED },
    permissions: {
      allow: ['Bash(foedrum *)'],
      // A rule that asks wins over one that allows. A web call names its tool alone, since a
      // bare rule asks for every one.
      ask: ['Bash(foedrum once *)', ...(webAccess ? WEB_TOOLS : [])],
      deny: [...DENIED_FILES, 'mcp__*'],
      // A read outside the working directories is refused, not asked about.
      blockReadsOutsideWorkingDirectories: true,
      additionalDirectories: [...checkouts, SHIPPED_DOCS],
    },
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash',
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
    statusLine: { type: 'command', command: statusLineCommand() },
    disableBundledSkills: true,
  };
};

export interface BarkeeperCall {
  model: string;
  effort: ClaudeEffort;
  tools: readonly string[];
  settingsFile: string;
  promptFile: string;
}

/**
 * The arguments of the session's `claude`. No `--safe-mode`, which would turn the hook off. The
 * permission mode is named, so it rests on no default of claude's: in auto mode the hook, the ask
 * and deny rules and the block on outside reads hold as in any other.
 */
export const barkeeperArgs = ({
  model,
  effort,
  tools,
  settingsFile,
  promptFile,
}: BarkeeperCall): string[] => [
  '--model',
  model,
  '--effort',
  effort,
  '--permission-mode',
  'auto',
  '--settings',
  settingsFile,
  '--setting-sources',
  '',
  '--tools',
  tools.join(','),
  mcpOnly,
  '--append-system-prompt-file',
  promptFile,
  // After every flag, so claude reads it as no flag's value: the session speaks first.
  FIRST_MESSAGE,
];
