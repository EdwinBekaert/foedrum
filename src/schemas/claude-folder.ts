// The `.claude/` folder (ADR 1266): in any repository it holds the people's own agent setup, which no
// brewer may change. A change under it is a person's, never brewed.

/**
 * Whether `path` is the top-level `.claude` folder or inside it. Read as a checkout reads it: a
 * leading `./` and backslashes are dropped, and the case is not told apart, as macOS and Windows hold
 * a file under any case.
 */
export const inClaudeFolder = (path: string): boolean => {
  const plain = path
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
    .toLowerCase();
  return plain === '.claude' || plain.startsWith('.claude/');
};

/** Whether a finding is about a file under `.claude/`. */
export const findingInClaudeFolder = ({ file }: { file?: string | undefined }): boolean =>
  file !== undefined && inClaudeFolder(file);

/** Whether there are findings and every one is about a file under `.claude/`. */
export const allInClaudeFolder = (findings: readonly { file?: string | undefined }[]): boolean =>
  findings.length > 0 && findings.every(findingInClaudeFolder);

/** Whether a sub-order that touches `paths` is a person's: it touches something, all under `.claude/`. */
export const forAPerson = (paths: readonly string[] | undefined): boolean =>
  paths !== undefined && paths.length > 0 && paths.every(inClaudeFolder);
