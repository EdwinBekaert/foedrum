// The digest a brewer attempt records of a text it read (ADR 1192a).

import { createHash } from 'node:crypto';

/** The SHA-256 of `text`'s UTF-8 bytes, in lowercase hex: 64 characters. */
export const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');

/** What a digest looks like, whatever text it is of. */
export const DIGEST = /^[0-9a-f]{64}$/;
