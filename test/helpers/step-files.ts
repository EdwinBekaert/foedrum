// The files a brewer step's attempt records, for the tests of what records and shows them.

import { createHash } from 'node:crypto';
import type { RecordedFile } from '../../src/engine/step-files.ts';

/** The git blob id of `text`, as `git hash-object` gives it. */
export const blobId = (text: string): string =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest('hex');

/** A Brewery's recipe `pale` with no commit, `fields` on top. */
export const recordedFile = (fields: Partial<RecordedFile> = {}): RecordedFile => ({
  origin: 'brewery',
  name: 'pale',
  path: 'recipes/pale.jsonc',
  version: 'e'.repeat(40),
  ...fields,
});
