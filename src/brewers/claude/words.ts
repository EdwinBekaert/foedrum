// What of claude's own no file outside this folder may name: a test reads src/ and defaults/ for
// these. A name added to the object goes in here too.

import type { AgentWords } from '../agent.ts';
import { WEB_TOOLS } from './barkeeper.ts';
import {
  CLAUDE_PATH_TOOLS,
  CLAUDE_SHELL_TOOLS,
  MCP_ONLY,
  SKILL_TOOL,
  SKILLS_OFF,
} from './tools.ts';

export const CLAUDE_WORDS: AgentWords = {
  flags: [
    '--print',
    '--verbose',
    '--output-format',
    '--permission-mode',
    '--permission-prompts',
    '--model',
    '--effort',
    '--max-turns',
    '--session-id',
    '--resume',
    '--allow-account-switch',
    '--settings',
    '--setting-sources',
    '--tools',
    '--safe-mode',
    '--append-system-prompt-file',
    '--json-schema',
    SKILLS_OFF,
    MCP_ONLY,
  ],
  variables: ['ANTHROPIC_', 'CLAUDE_CODE_', 'CLAUDE_CONFIG_DIR', 'DISABLE_AUTOUPDATER'],
  tools: [
    ...CLAUDE_PATH_TOOLS,
    ...CLAUDE_SHELL_TOOLS.map(([tool]) => tool),
    'Grep',
    'Glob',
    ...WEB_TOOLS,
    'Task',
    'Agent',
    'AskUserQuestion',
    SKILL_TOOL,
  ],
  texts: [
    "You've hit your",
    'Credit balance is too low',
    'Invalid API key',
    'Prompt is too long',
    'authentication_failed',
    'model_not_found',
    'error_max_turns',
    'dontAsk',
    'claude plugin',
    'claude auth',
    'noreply@anthropic.com',
    'messagingSocketPath',
    'peerToken',
    'cc-msg-',
    'cross-session-message',
  ],
};
