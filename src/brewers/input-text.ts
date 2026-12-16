// The limits and filters the texts of an attempt's inputs share: a text held to its bytes, model
// text on one line, and a reason left out when it looks like a secret.

import { findSecrets } from '../formats/secrets.ts';

/** Model text on one line. */
export const flatLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * Every line of `text` indented, so that outside text inside a list starts no entry of it, after any
 * line break a reader may take as one (`^` of a multiline pattern follows each of them).
 */
export const indented = (text: string): string => text.replace(/^/gm, '    ');

/** The most of a route input a prompt holds, in UTF-8 bytes. */
export const MAX_ROUTE_INPUT_BYTES = 64 * 1024;

const leftOutReason = '[left out: a reason that looks like a secret]';

/** `text`, or a note that it was left out when it looks like a secret. */
export const unlessSecret = (text: string): string =>
  findSecrets(text, () => false).length > 0 ? leftOutReason : text;

/** `text` held to `limit` bytes: its start, never half a character, then a note naming `what`. */
export function bounded(text: string, limit: number, what: string): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= limit) return text;
  const note = `\n[cut: the rest is past the ${what}'s limit of ${limit} bytes]`;
  let end = limit - Buffer.byteLength(note, 'utf8');
  // Back to the first byte of a character.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return `${bytes.subarray(0, end).toString('utf8')}${note}`;
}
