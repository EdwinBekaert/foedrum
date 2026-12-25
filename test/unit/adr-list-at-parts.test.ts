// How large a part of the decision records one `git cat-file` call prints, and what the reader says
// when git's output does not hold the records asked for. git is a fake that answers as git does.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { adrListReader } from '../../src/brewers/adr-list-at.ts';
import type { Git } from '../../src/workspace/git.ts';
import { colouredDiff, record, recordName } from '../helpers/adr-list.ts';

const since = 'a'.repeat(40);
const head = 'b'.repeat(40);
const PART = 3 * 1024 * 1024;

const blobOf = (n: number): string => n.toString(16).padStart(40, '0');

/** What `git cat-file --batch` prints for a record of `text`. */
const printed = (blob: string, text: string): string =>
  `${blob} blob ${Buffer.byteLength(text)}\n${text}\n`;

/** A record of `bytes` bytes. */
const ofSize = (id: string, bytes: number): string => {
  const start = record(id).text;
  return `${start}${'x'.repeat(bytes - Buffer.byteLength(start))}`;
};

/**
 * A git whose two commits hold the records `texts`: it prints the ids it was given on stdin, or
 * `garbled` in their place, and keeps each call's ids in `asked`.
 */
const fakeGit =
  (texts: readonly string[], asked: string[][], garbled?: string): Git =>
  async (_cwd, args, options) => {
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    if (args.includes('ls-tree')) {
      const listed = texts.map(
        (text, at) =>
          `100644 blob ${blobOf(at)} ${Buffer.byteLength(text)}\tdocs/adr/${recordName(`000${at + 1}`)}\0`,
      );
      return ok(listed.join(''));
    }
    if (args.includes('cat-file')) {
      const ids = (options?.stdin ?? '').split('\n').filter((id) => id !== '');
      asked.push(ids);
      const blobs = ids.map((id) => printed(id, texts[Number.parseInt(id, 16)] ?? ''));
      return ok(garbled ?? blobs.join(''));
    }
    return ok(args.includes('--color=always') ? colouredDiff() : '');
  };

const read = (git: Git): Promise<string> =>
  adrListReader({ git, clone: (repo) => `/clones/${repo}` })('acme/api', since, head);

describe('the decision records reader: the parts it reads', () => {
  // The first record fills half a part; the second what is left, or one byte more.
  const first = ofSize('0001', PART / 2);
  const left = PART - Buffer.byteLength(printed(blobOf(0), first));
  const header = Buffer.byteLength(`${blobOf(1)} blob ${left}\n`) + 1;
  const second = (more: number) => ofSize('0002', left - header + more);

  for (const [what, more, calls] of [
    ['one call for two records that print exactly 3 MiB', 0, [2]],
    ['a call each for two records that print a byte more', 1, [1, 1]],
  ] as const) {
    it(`makes ${what}`, async () => {
      const asked: string[][] = [];
      await read(fakeGit([first, second(more)], asked));
      assert.deepEqual(
        asked.map((ids) => ids.length),
        calls,
      );
    });
  }

  it('fails, naming the repository and the record, when git prints something else', async () => {
    await assert.rejects(
      read(fakeGit([record('0001').text], [], 'no such blob\n')),
      /^Error: the decision records of acme\/api were not read: git cat-file did not print the blob 0{40} of 0001-.*\.md$/,
    );
  });
});
