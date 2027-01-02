// What of claude's own the session of `foedrum barkeeper` is started with: its variables, tools,
// permission rules and command line. barkeeper-session.ts puts the session together.

import type { ClaudeEffort } from './kind.ts';
import { MCP_ONLY } from './tools.ts';

/** claude's variables every session has: no instruction files of a folder, no memory of its own. */
export const BARKEEPER_VARIABLES = {
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
};

// A login exported in the shell would take the place of the agent's, and the two modes would
// leave the hook out.
export const BARKEEPER_LEFT_OUT = /^(?:anthropic_.*|claude_code_safe_mode|claude_code_simple)$/i;

export const WEB_TOOLS = ['WebSearch', 'WebFetch'];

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

/** The session's permission rules. */
export const barkeeperRules = (webAccess: boolean) => ({
  allow: ['Bash(foedrum *)'],
  // A rule that asks wins over one that allows. A web call names its tool alone, since a bare
  // rule asks for every one.
  // A ticket's rewrite asks too, whatever was handed over, so the engineer sees the whole text,
  // and taking a hand step off, which only they know to be done.
  ask: [
    'Bash(foedrum once *)',
    'Bash(foedrum ticket rewrite *)',
    'Bash(foedrum todo done *)',
    ...(webAccess ? WEB_TOOLS : []),
  ],
  deny: [...DENIED_FILES, 'mcp__*'],
});

/** What the permission rules of a discussion about one ticket depend on. */
export interface DiscussionRules {
  webAccess: boolean;
  /** Whether a comment asks first: its readers may be anyone, or it follows private code. */
  commentAsks: boolean;
  /** Whether `done` takes a label off that lets a sub-order start. */
  doneAsks: boolean;
  /** The Brewery's folder, claude's working directory, which the session may not read. */
  brewery: string;
}

// As a path rule writes an absolute path: `//` then forward slashes, a Windows drive as `/c`. Both
// spellings of the drive's letter, since claude does not document whether its case counts.
const ruleFolders = (folder: string): string[] => {
  const path = folder.replaceAll('\\', '/');
  const drive = /^([A-Za-z]):/.exec(path)?.[1];
  if (drive === undefined) return [path];
  return [...new Set([drive, drive.toLowerCase()])].map((letter) => `/${letter}${path.slice(2)}`);
};

/** A discussion's rules: `foedrum talk` alone runs, and a rewrite always asks. */
export const discussionRules = ({ webAccess, commentAsks, doneAsks, brewery }: DiscussionRules) => {
  const comment = 'Bash(foedrum talk comment *)';
  const end = 'Bash(foedrum talk done)';
  return {
    allow: ['Bash(foedrum talk read)', comment, end],
    ask: [
      'Bash(foedrum talk rewrite *)',
      ...(commentAsks ? [comment] : []),
      ...(doneAsks ? [end] : []),
      ...(webAccess ? WEB_TOOLS : []),
    ],
    deny: [
      ...DENIED_FILES,
      ...ruleFolders(brewery).map((folder) => `Read(/${folder}/**)`),
      'mcp__*',
    ],
  };
};

/** The tool whose calls the session's hook reads. */
export const HOOKED_TOOL = 'Bash';

// Foedrum's own words: claude takes it as the engineer's, so it holds no text of the log.
const FIRST_MESSAGE = 'Open the session: say what waits on me, or that nothing does.';

export interface BarkeeperCall {
  model: string;
  effort: ClaudeEffort;
  tools: readonly string[];
  settingsFile: string;
  promptFile: string;
  /** `default` for a discussion, whose ask rules then hold with nothing decided for the engineer. */
  mode?: 'auto' | 'default';
  /** Foedrum's own first message, when not the Barkeeper's. */
  first?: string;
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
  mode = 'auto',
  first = FIRST_MESSAGE,
}: BarkeeperCall): string[] => [
  '--model',
  model,
  '--effort',
  effort,
  '--permission-mode',
  mode,
  '--settings',
  settingsFile,
  '--setting-sources',
  '',
  '--tools',
  tools.join(','),
  MCP_ONLY,
  '--append-system-prompt-file',
  promptFile,
  // After every flag, so claude reads it as no flag's value: the session speaks first.
  first,
];
