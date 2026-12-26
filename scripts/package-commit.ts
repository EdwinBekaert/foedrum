// Writes the commit a package is built from into dist/commit.json, between the build and the pack:
// `node scripts/package-commit.ts` in CI, where GITHUB_SHA names the commit.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMIT_FILE } from '../src/cli/package-behind.ts';

/** Writes `commit` into `dist/commit.json` of the checkout at `root`. */
export const writePackageCommit = (root: string, commit: string): void => {
  writeFileSync(join(root, COMMIT_FILE), `${JSON.stringify({ commit })}\n`);
};

/** What the command does, or nothing when the file is imported and not the script run. */
export const writeCommitWhenMain = (
  isMain: boolean,
  root: string,
  env: NodeJS.ProcessEnv,
): void => {
  if (isMain) writePackageCommit(root, env.GITHUB_SHA ?? '');
};

writeCommitWhenMain(import.meta.main, process.cwd(), process.env);
