// The `claude` command line of a brewer attempt. The prompt is not part of it: it goes on stdin, so
// the line stays short enough for the Job Object helper. The rules are
// docs/design/recipes/how-a-brewer-runs.md's.

import { ModelId } from '../schemas/ids.ts';
import type { ClaudeEffort } from '../schemas/models.ts';
import { parseRule } from '../schemas/primitives.ts';

/** A session the attempt starts with the id the runner chose, or one it resumes. */
export type ClaudeSession = { kind: 'new'; id: string } | { kind: 'resume'; id: string };

export interface ClaudeCall {
  /** The model id behind the level of the brewer's step (models.jsonc). */
  model: string;
  /** Claude Code's word for the effort of the brewer's step (models.jsonc). */
  effort: ClaudeEffort;
  maxTurns?: number | undefined;
  /** The attempt's settings file, written by the runner. */
  settingsFile: string;
  /** The built-in tools the brewer may use; no other tool exists in its session. */
  tools: readonly string[];
  session: ClaudeSession;
  /** A system prompt file appended to Claude Code's own. */
  appendSystemPromptFile?: string | undefined;
}

const toolName = /^[A-Za-z][A-Za-z0-9_-]*$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `id` is a session id claude takes: a UUID. */
export const isSessionId = (id: string): boolean => uuid.test(id);

// The values come from validated brewers and the runner itself, so a bad one is a defect; it
// must never reach cmd.exe for npm's claude.cmd or read as an option.
const refuse = (what: string, value: unknown): never => {
  throw new Error(`claude ${what} is not valid: ${JSON.stringify(value)}`);
};

/** An attempt's session as an engineer opens it: its model and guards, interactive. */
export interface ResumeCall {
  model: string;
  effort: ClaudeEffort;
  settingsFile: string;
  tools: readonly string[];
  sessionId: string;
  /** The attempt's system prompt file. */
  appendSystemPromptFile?: string | undefined;
  /** The first message of the resumed session: one line of the engine's own, never an option. */
  firstMessage?: string | undefined;
}

/** The arguments of an interactive `claude` that resumes an attempt's session. */
export function resumeArgs(call: ResumeCall): string[] {
  const { model, effort, settingsFile, tools, sessionId, appendSystemPromptFile, firstMessage } =
    call;
  checkCall(model, tools, sessionId);
  // One line of the engine's own, never an option: it is the session's first message.
  if (
    firstMessage !== undefined &&
    (firstMessage === '' || firstMessage.startsWith('-') || /[\r\n]/.test(firstMessage))
  ) {
    refuse('first message', firstMessage);
  }
  // No print-mode flag and no permission mode: the engineer answers what the settings do not allow.
  return [
    '--resume',
    sessionId,
    // Before any option, so none that takes several values reads it as one of them.
    ...(firstMessage === undefined ? [] : [firstMessage]),
    '--model',
    model,
    '--effort',
    effort,
    ...guards(settingsFile, tools),
    ...systemPromptArgs(appendSystemPromptFile),
  ];
}

/** A new interactive session of an interactive step: resume's guards, a first message. */
export interface InteractiveCall extends ResumeCall {
  /** The engine's fixed line that points the session at its prompt file. */
  firstMessage: string;
}

/** The arguments of an interactive `claude` that opens an interactive step's new session. */
export function interactiveArgs(call: InteractiveCall): string[] {
  const { firstMessage, sessionId } = call;
  const resumed = resumeArgs(call);
  return [firstMessage, '--session-id', sessionId, ...resumed.slice(resumed.indexOf('--model'))];
}

// The two flags of `guards` that take tools away; `neverGiven` names what each one removes, so a
// change to a flag and to that list happens in one place.
const skillsOff = '--disable-slash-commands';
const mcpOnly = '--strict-mcp-config';

/** A tool the runner never gives a brewer: the flag of `guards` that removes it, and why. */
interface NeverGivenTool {
  flag: string;
  why: string;
}

/**
 * The flag and the reason when `rule`, a brewer's allow rule, names a tool the runner never gives
 * (`Skill`, an MCP tool); none when the runner can give it.
 */
export function neverGiven(rule: string): NeverGivenTool | undefined {
  const { tool } = parseRule(rule);
  if (tool === 'Skill') return { flag: skillsOff, why: 'the runner switches skills off' };
  if (tool.startsWith('mcp__')) return { flag: mcpOnly, why: 'the runner loads no MCP server' };
  return undefined;
}

// The checks every command line's values pass.
const checkCall = (model: string, tools: readonly string[], sessionId: string): void => {
  if (!ModelId.safeParse(model).success) refuse('model', model);
  if (tools.length === 0 || !tools.every((tool) => toolName.test(tool))) refuse('tools', tools);
  if (!isSessionId(sessionId)) refuse('session id', sessionId);
};

// The engine's fixed rules, appended to claude's own system prompt.
const systemPromptArgs = (file: string | undefined): string[] =>
  file === undefined ? [] : ['--append-system-prompt-file', file];

// The guards of an attempt's session, however it runs.
const guards = (settingsFile: string, tools: readonly string[]): string[] => [
  '--settings',
  settingsFile,
  // No user, project or local settings file: only --settings, which is the runner's.
  '--setting-sources',
  '',
  '--tools',
  tools.join(','),
  skillsOff,
  mcpOnly,
  '--safe-mode',
];

/** The arguments of `claude` for one attempt. */
export function claudeArgs(call: ClaudeCall): string[] {
  const { model, effort, maxTurns, settingsFile, tools, session } = call;
  checkCall(model, tools, session.id);
  if (maxTurns !== undefined && !(Number.isInteger(maxTurns) && maxTurns > 0)) {
    refuse('maxTurns', maxTurns);
  }
  return [
    '--print',
    '--verbose',
    '--output-format',
    'stream-json',
    '--permission-mode',
    'dontAsk',
    '--permission-prompts',
    'none',
    '--model',
    model,
    '--effort',
    effort,
    ...(maxTurns === undefined ? [] : ['--max-turns', String(maxTurns)]),
    ...guards(settingsFile, tools),
    ...(session.kind === 'new' ? ['--session-id', session.id] : ['--resume', session.id]),
    ...systemPromptArgs(call.appendSystemPromptFile),
  ];
}
