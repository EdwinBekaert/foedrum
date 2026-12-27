// claude's sessions with the engineer: how one opens, where claude keeps it and which variables say
// a process runs inside one. The rules are docs/design/recipes/interactive-steps.md's.

import { join } from 'node:path';
import { envNameKey } from '../../platform/env.ts';
import { environmentVariable } from '../../platform/executables.ts';
import type { AgentSession, InsideSession, SessionMachine, SessionOpening } from '../agent.ts';
import { interactiveArgs, resumeArgs } from '../claude-command.ts';
import type { claudePermissions } from './permissions.ts';
import { claudeSettings } from './settings.ts';

/** Set to `1` in the processes of a session's tools, whose terminal the session keeps. */
const CHILD_SESSION = 'CLAUDE_CODE_CHILD_SESSION';
/** Set to the session's id in the processes of its tools. */
const SESSION_ID = 'CLAUDE_CODE_SESSION_ID';

export const CLAUDE_SESSION_VARIABLES: readonly string[] = [CHILD_SESSION, SESSION_ID];

/** The command line, settings and environment of a session whose tools `permissions` gives. */
export const openClaudeSession = (
  opening: SessionOpening,
  permissions: typeof claudePermissions,
): AgentSession => {
  const { model, effort, rights, rules, firstMessage, session, settingsFile, env } = opening;
  const given = permissions(rights);
  const call = {
    model,
    effort,
    settingsFile,
    tools: given.tools,
    sessionId: session.id,
    appendSystemPromptFile: rules?.file,
  };
  return {
    // A new session needs its first message: the empty one in its place is refused.
    args:
      session.kind === 'resume'
        ? resumeArgs({ ...call, firstMessage })
        : interactiveArgs({ ...call, firstMessage: firstMessage ?? '' }),
    env,
    settings: { file: settingsFile, content: claudeSettings(rights, given) },
    systemPrompt: rules,
  };
};

/**
 * Claude Code's config directory: `CLAUDE_CONFIG_DIR` when set, by any case on Windows,
 * else `.claude` in the home folder.
 */
export const claudeConfigDir = (
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  home: string,
): string => {
  const key = envNameKey(platform);
  const set = Object.entries(env).find(([name]) => key(name) === 'CLAUDE_CONFIG_DIR')?.[1];
  return set === undefined || set === '' ? join(home, '.claude') : set;
};

/** Whether a transcript `<id>.jsonl` is in any project folder of `projects/` of claude's config. */
export const hasClaudeSession = (
  id: string,
  { env, platform, home, folders, exists }: SessionMachine,
): boolean => {
  const projects = join(claudeConfigDir(env, platform, home), 'projects');
  return folders(projects).some((folder) => exists(join(projects, folder, `${id}.jsonl`)));
};

export const insideClaudeSession = (
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): InsideSession => ({
  keepsTerminal: environmentVariable(env, CHILD_SESSION, platform) === '1',
  id: environmentVariable(env, SESSION_ID, platform),
});
