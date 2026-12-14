// Scans a review summary for secrets before /brew-review posts it.
// Usage: node scripts/secret-scan.ts <file>, run from inside the repository.
// Exit 0: nothing found. Exit 1: secrets found, one line each on stdout. Exit 2: usage or read error.
// A 40-character hexadecimal string that is a commit in this repository is not a secret.
// The patterns are in src/formats/secrets.ts, which gravity readings share.

import { readFileSync } from 'node:fs';
import { findSecrets, type IsCommit } from '../src/formats/secrets.ts';
import { type RunProcess, spawnProcess } from './process-runner.ts';

export { findSecrets, type IsCommit, type SecretMatch } from '../src/formats/secrets.ts';

/**
 * IsCommit through `exec`, which runs `git cat-file -e <sha>^{commit}` the way execFileSync does:
 * a commit when it returns, not one when it throws.
 */
export const isCommitThrough =
  (exec: (file: string, args: string[], options: { stdio: 'ignore' }) => unknown): IsCommit =>
  (sha) => {
    try {
      exec('git', ['cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };

/** How long git may take to say whether one hash is a commit. */
export const COMMIT_LOOKUP_MS = 10_000;

/**
 * The commits among `shas`, asked of git in `cwd` through `runProcess`, one `git cat-file -e
 * <sha>^{commit}` each; a hash git could not answer for is not one.
 */
export const commitsThrough =
  (runProcess: RunProcess, cwd: string) =>
  async (shas: readonly string[]): Promise<ReadonlySet<string>> => {
    const answers = await Promise.all(
      shas.map(async (sha) => {
        const { exitCode } = await runProcess('git', ['cat-file', '-e', `${sha}^{commit}`], cwd, {
          timeoutMs: COMMIT_LOOKUP_MS,
        });
        return exitCode === 0 ? [sha] : [];
      }),
    );
    return new Set(answers.flat());
  };

export interface RunDeps {
  readFile: (file: string) => string;
  /** The commits among the 40-character hexadecimal strings of the text. */
  commits: (shas: readonly string[]) => Promise<ReadonlySet<string>>;
  out: (text: string) => void;
  err: (text: string) => void;
}

// The command without the process: the exit code for these arguments.
export const run = async ([file]: string[], deps: RunDeps): Promise<number> => {
  if (file === undefined) {
    deps.err('usage: node scripts/secret-scan.ts <file>\n');
    return 2;
  }
  let text: string;
  try {
    text = deps.readFile(file);
  } catch (error) {
    deps.err(`cannot read ${file}: ${(error as Error).message}\n`);
    return 2;
  }
  // The hashes findSecrets asks about, gathered first, since git answers asynchronously.
  const asked = new Set<string>();
  findSecrets(text, (sha) => {
    asked.add(sha);
    return false;
  });
  const commits = await deps.commits([...asked]);
  const found = findSecrets(text, (sha) => commits.has(sha));
  for (const { line, kind, excerpt } of found) deps.out(`line ${line}: ${kind} ${excerpt}\n`);
  return found.length > 0 ? 1 : 0;
};

if (import.meta.main) {
  process.exitCode = await run(process.argv.slice(2), {
    readFile: (file) => readFileSync(file, 'utf8'),
    commits: commitsThrough(spawnProcess, process.cwd()),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}
