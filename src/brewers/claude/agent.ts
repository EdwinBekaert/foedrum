// claude as an agent object: its command line, settings file, login, stream and sessions. The rules
// are docs/design/recipes/how-a-brewer-runs.md's.

import type { AgentProgram, AgentRun, AgentWords, AttemptPlan } from '../agent.ts';
import type { BrewerPrompt } from '../prompt.ts';
import { type ClaudeSession, claudeArgs, isSessionId } from './command.ts';
import { CLAUDE_PLUGIN, type ClaudeInstall } from './install.ts';
import { claudeIsolation } from './isolation.ts';
import { LOGIN_CHECK_ARGS } from './kind.ts';
import { CLAUDE_LOGIN } from './login.ts';
import { claudePermissions } from './permissions.ts';
import { claudeCannot, claudeCanServe, claudeModelNote } from './serving.ts';
import {
  CLAUDE_SESSION_VARIABLES,
  hasClaudeSession,
  insideClaudeSession,
  openClaudeSession,
} from './sessions.ts';
import { claudeSettings } from './settings.ts';
import { readClaudeStream } from './stream.ts';
import { claudeTell } from './tell.ts';
import { CLAUDE_WORDS } from './words.ts';

/** A login key the provider refused, as claude says it on stderr. */
const INVALID_KEY = /\binvalid api key\b/i;

/**
 * What claude says on stderr when it refuses for a cause the next start meets again: its
 * arguments, its session id, its login.
 */
const LASTING_REFUSALS = [
  /\bunknown option\b/i,
  /\bargument missing\b/i,
  /\bmissing required argument\b/i,
  /\brequires --/i,
  /\binvalid session id\b/i,
  // A session id a start that wrote its stream has taken (claude 2.1.301).
  /\bsession id\b.*\balready in use\b/i,
  /\bnot logged in\b/i,
  INVALID_KEY,
  /\/login\b/,
];

const runOf = (plan: AttemptPlan, session: ClaudeSession, stdin: BrewerPrompt): AgentRun => {
  const { settingsFile, systemPrompt } = plan;
  const rules = claudeAgent.permissions(plan.permissions);
  return {
    settings: { file: settingsFile, content: claudeSettings(plan.permissions, rules) },
    args: claudeArgs({
      ...plan.call,
      session,
      settingsFile,
      appendSystemPromptFile: systemPrompt?.file,
    }),
    env: plan.env,
    stdin,
    systemPrompt,
  };
};

export const claudeAgent: AgentProgram & {
  words(): AgentWords;
  readonly install: ClaudeInstall;
  readonly neededVersion: readonly number[];
  tell: NonNullable<AgentProgram['tell']>;
} = {
  name: 'claude',
  // Before it, a call the Barkeeper's hook fails on goes on to the permission rules
  // (docs/design/humans/barkeeper.md, Limits).
  neededVersion: [2, 1, 295],
  loginCheckArgs: LOGIN_CHECK_ARGS,
  reviews: true,
  sessionsKept: 'Claude Code keeps a session where it ran, for 30 days by default',
  words: () => CLAUDE_WORDS,
  ownFolders: ['.claude'],
  install: CLAUDE_PLUGIN,
  isolation: claudeIsolation,
  permissions: claudePermissions,
  login: CLAUDE_LOGIN,
  lastingRefusal: (stderr) => LASTING_REFUSALS.some((refusal) => refusal.test(stderr)),
  refusedKey: (stderr) => INVALID_KEY.test(stderr),
  runTask: (plan) => runOf(plan, plan.call.session, plan.prompt),
  continueTask: (plan, message) =>
    runOf(plan, { kind: 'resume', id: plan.call.session.id }, message),
  read: readClaudeStream,
  openSession: (opening) => openClaudeSession(opening, claudeAgent.permissions),
  tell: claudeTell,
  takesSessionId: isSessionId,
  hasSession: hasClaudeSession,
  insideSession: insideClaudeSession,
  sessionVariables: CLAUDE_SESSION_VARIABLES,
  canServe: claudeCanServe,
  cannot: claudeCannot,
  modelNote: claudeModelNote,
};
