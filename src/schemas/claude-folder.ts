// The people's own agent setup: in any repository, the folders each agent's object names as its
// own, such as `.claude/`, which no brewer may change. A change under one is a person's, never
// brewed.

import { posix } from 'node:path';
import { AGENTS } from '../brewers/agents.ts';

const everyOwnFolder = (): string[] => AGENTS.flatMap(({ ownFolders = [] }) => ownFolders);

/**
 * Whether `path` is a top-level own folder of any agent Foedrum knows, or inside one. Read as a
 * checkout reads it: backslashes, `.` and `..` segments and doubled slashes are resolved, since a
 * finding's path is a model's free text, and the case is not told apart, as macOS and Windows hold a
 * file under any case.
 */
export const inClaudeFolder = (path: string): boolean => {
  const plain = posix.normalize(path.replaceAll('\\', '/')).toLowerCase();
  return everyOwnFolder().some((folder) => {
    const own = folder.toLowerCase();
    return plain === own || plain.startsWith(`${own}/`);
  });
};

/** The own folders of every agent as a message names them, such as `.claude/ or .other/`. */
export const ownFoldersNamed = (quote = ''): string =>
  everyOwnFolder()
    .map((folder) => `${quote}${folder}/${quote}`)
    .join(' or ');

/** Whether a finding is about a file under an agent's own folder. */
export const findingInClaudeFolder = ({ file }: { file?: string | undefined }): boolean =>
  file !== undefined && inClaudeFolder(file);

/** Whether there are findings and every one is about a file under an agent's own folder. */
export const allInClaudeFolder = (findings: readonly { file?: string | undefined }[]): boolean =>
  findings.length > 0 && findings.every(findingInClaudeFolder);

/** Whether a sub-order that touches `paths` is a person's: it touches something, all in such a folder. */
export const forAPerson = (paths: readonly string[] | undefined): boolean =>
  paths !== undefined && paths.length > 0 && paths.every(inClaudeFolder);
