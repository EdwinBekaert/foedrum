// The blobs `git cat-file --batch` prints, read back to the text of each, or why one is not text.
// Pure, so the readers of house-yeast rules and of older test files share it.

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
