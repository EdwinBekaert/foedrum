// claude's tools as the rule schemas read them, and its two flags that take tools away. It imports
// nothing, so a schema can read it.

/** Each tool of claude's that runs a command, with the shell it runs it in. */
export const CLAUDE_SHELL_TOOLS = [
  ['Bash', 'bash'],
  ['PowerShell', 'powershell'],
] as const;

/** claude's tools whose specifier is a path. */
export const CLAUDE_PATH_TOOLS = ['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'] as const;

/** The tool that runs a skill, which no brewer is given. */
export const SKILL_TOOL = 'Skill';

export const SKILLS_OFF = '--disable-slash-commands';
export const MCP_ONLY = '--strict-mcp-config';
