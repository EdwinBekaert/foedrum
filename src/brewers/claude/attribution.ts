// The lines claude signs a commit with. A module with no imports, so that the commit scan reads
// them without loading claude's object.

/** A trailer or footer line that names Claude as an author. A person named Claude is none. */
export const CLAUDE_ATTRIBUTION: readonly RegExp[] = [
  /^assisted-by:[^\n]*\bclaude\b/i,
  /^co-authored-by:[^\n]*(?:\bclaude (?:code|opus|sonnet|haiku|fable)\b|\bnoreply@anthropic\.com\b)/i,
  /^(?:🤖 )?generated with [^\n]*\bclaude\b/i,
];
