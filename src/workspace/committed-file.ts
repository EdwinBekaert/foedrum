// What the commit a checkout is at holds of one file, and whether GitHub has that commit: read for
// the record of the files a step starts with. git comes in, so its use is tested with a fake.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CommittedFile } from '../engine/step-files.ts';
import { Repo } from '../schemas/ids.ts';
import { inClone } from './clone-git.ts';
import type { Git } from './git.ts';

/** A remote's URL as https, ssh or `user@host:path`: its host, then its path. */
const REMOTE =
  /^(?:(?:https|ssh):\/\/(?:[^/@]*@)?([^/:@]+)(?::\d+)?\/|(?:[^/:@]+@)?([^/:@]+):)([^/]+\/[^/]+?)(?:\.git)?\/?$/;

/** `owner/name` when `url` is a repository on `host`. */
const repoOn = (url: string, host: string): string | undefined => {
  const [, web, scp, path] = REMOTE.exec(url) ?? [];
  if ((web ?? scp)?.toLowerCase() !== host.toLowerCase()) return undefined;
  return Repo.safeParse(path).data;
};

/**
 * The commit `checkout` is at and the blob it holds at `path`, with the repository on `host` when a
 * remote branch of origin has that commit, as of the last fetch. Nothing for a file the commit does
 * not have, or when git cannot answer: a step then records no commit, and still starts.
 */
export const committedIn = async (
  git: Git,
  checkout: string,
  host: string,
  path: string,
): Promise<CommittedFile | undefined> => {
  // A folder with no .git of its own is no checkout: git would answer for a repository above it.
  if (existsSync(checkout) && !existsSync(join(checkout, '.git'))) return undefined;
  const read = async (...args: string[]): Promise<string> => {
    const result = await inClone(git)(checkout, args);
    return result.code === 0 ? result.stdout.trim() : '';
  };
  try {
    const commit = await read('rev-parse', 'HEAD');
    const listed = await read('ls-tree', '-z', commit, '--', path);
    const [, blob] = /^100(?:644|755) blob ([0-9a-f]+)\t/.exec(listed) ?? [];
    if (blob === undefined) return undefined;
    const pushed = await read(
      'for-each-ref',
      '--count=1',
      '--format=%(refname)',
      `--contains=${commit}`,
      'refs/remotes/origin/',
    );
    const url = pushed === '' ? '' : await read('remote', 'get-url', 'origin');
    const repo = repoOn(url, host);
    return { commit, blob, ...(repo === undefined ? {} : { repo }) };
  } catch {
    return undefined;
  }
};
