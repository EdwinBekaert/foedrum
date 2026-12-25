// The blobs `git cat-file --batch` prints, read back to the text of each, or why one is not text,
// the files `git ls-tree` lists and their reading in parts that each stay under a call's output. The
// readers of house-yeast rules, of older test files and of decision records share it; git itself is
// the caller's.

import { messageOf } from '../platform/errors.ts';

/** A blob's text by its path, or why it could not be read as text. */
export type BlobText = { path: string; text: string } | { path: string; unreadable: string };

/**
 * The text of each of `blobs`, from what `git cat-file --batch` printed for their ids, in order,
 * or why it is not text; throws when the output does not hold them.
 */
export const blobTexts = (
  blobs: readonly { path: string; blob: string }[],
  batch: string,
): BlobText[] => {
  // Each blob is `<id> blob <size>`, a line feed, its bytes and a line feed: sizes count bytes.
  // The runner decoded them as UTF-8, and a byte that is not became U+FFFD, three bytes, so a
  // blob ends where the next one's header starts, and its size only checks it.
  let at = 0;
  return blobs.map(({ path, blob }, index) => {
    const lineEnd = batch.indexOf('\n', at);
    const header = lineEnd < 0 ? '' : batch.slice(at, lineEnd);
    const [, id, size = ''] = /^([0-9a-f]+) blob (\d+)$/.exec(header) ?? [];
    const next = blobs[index + 1];
    const end =
      next === undefined ? batch.length - 1 : batch.indexOf(`\n${next.blob} blob `, lineEnd);
    const text = batch.slice(lineEnd + 1, end);
    const unreadable = text.includes('�');
    if (
      id !== blob ||
      end <= lineEnd ||
      batch[end] !== '\n' ||
      (!unreadable && Buffer.byteLength(text) !== Number(size))
    ) {
      throw new Error(`git cat-file did not print the blob ${blob} of ${path}`);
    }
    at = end + 1;
    return unreadable ? { path, unreadable: 'it is not UTF-8 text' } : { path, text };
  });
};

/** A blob to read, of `size` bytes. */
export interface SizedBlob {
  path: string;
  blob: string;
  size: number;
}

/** The files `git ls-tree -z -l` lists, without its symlinks and submodules. */
export const filesListed = (listed: string): SizedBlob[] =>
  listed.split('\0').flatMap((entry): SizedBlob[] => {
    const [, blob, size, path] =
      /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(entry) ?? [];
    return blob !== undefined && size !== undefined && path !== undefined
      ? [{ path, blob, size: Number(size) }]
      : [];
  });

export interface BlobReading {
  /** The most one `git cat-file` call prints. */
  partBytes: number;
  /**
   * Runs `git cat-file --batch` with `stdin`: what it printed, or its failure when git was stopped
   * for printing past its limit; throws on any other failure.
   */
  print: (stdin: string) => Promise<{ stdout: string } | { tooMuch: Error }>;
  /** What starts the error of an output that does not hold its blobs. */
  why?: string;
}

/** What `git cat-file --batch` prints around a blob's bytes: its id and size line, and a newline. */
const frameOf = ({ blob, size }: SizedBlob): number =>
  Buffer.byteLength(`${blob} blob ${size}\n`) + 1;

/** The blobs in parts that each print up to `partBytes`, counting each blob's own bytes. */
const inParts = (blobs: readonly SizedBlob[], partBytes: number): SizedBlob[][] => {
  const parts: SizedBlob[][] = [];
  let bytes = 0;
  for (const file of blobs) {
    const need = file.size + frameOf(file);
    const last = parts.at(-1);
    if (last === undefined || bytes + need > partBytes) {
      parts.push([file]);
      bytes = need;
    } else {
      last.push(file);
      bytes += need;
    }
  }
  return parts;
};

/**
 * The text of each of `blobs`, or why it is not text, read in parts. The runner decodes git's
 * output as UTF-8, where each byte of a blob that is not text becomes three: a part git is stopped
 * for is read again in halves, and a blob that is too big even alone is left out.
 */
export const readBlobs = async (
  blobs: readonly SizedBlob[],
  { partBytes, print, why }: BlobReading,
): Promise<BlobText[]> => {
  const read = async (part: readonly SizedBlob[]): Promise<BlobText[]> => {
    const printed = await print(`${part.map(({ blob }) => blob).join('\n')}\n`);
    if ('stdout' in printed) {
      try {
        return blobTexts(part, printed.stdout);
      } catch (error) {
        throw why === undefined ? error : new Error(`${why}: ${messageOf(error)}`);
      }
    }
    if (part.length > 1) {
      const half = Math.ceil(part.length / 2);
      return [...(await read(part.slice(0, half))), ...(await read(part.slice(half)))];
    }
    if (part.every((file) => 3 * file.size + frameOf(file) > partBytes)) return [];
    throw printed.tooMuch;
  };
  const texts: BlobText[] = [];
  for (const part of inParts(blobs, partBytes)) {
    for (const file of await read(part)) texts.push(file);
  }
  return texts;
};
