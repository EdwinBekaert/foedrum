// The sanitizer's out doc: for each part of a claimed issue it was given, its id and
// either that it left the part unchanged, or the whole part cleaned of text aimed at an AI agent,
// with one short reason.

import { MOST_CHECKED_PARTS } from './events.ts';
import { lineOf, outDocFrontmatter } from './out-doc.ts';
import { z } from './zod.ts';

/** The name of the sanitizer's out doc schema (`output.schema`). */
export const SANITIZED = 'sanitized';

/** The longest reason the sanitizer gives for a part it changed. */
export const MAX_SANITIZED_REASON = 300;

/** The most parts one out doc answers: as many as one record of checked parts holds. */
export const MOST_SANITIZED_PARTS = MOST_CHECKED_PARTS;

/** A part's id: `issue`, or `comment-<number>`. */
const PartId = z
  .string()
  .regex(/^(?:issue|comment-[1-9]\d*)$/, 'Must be issue or comment-<number>');

const Answer = z.discriminatedUnion('unchanged', [
  z.strictObject({ id: PartId, unchanged: z.literal(true) }),
  z.strictObject({
    id: PartId,
    unchanged: z.literal(false),
    text: z.string(),
    reason: lineOf(MAX_SANITIZED_REASON),
  }),
]);

/** The contract's out doc with an answer for each part it was given. */
export const SanitizedOutDoc = outDocFrontmatter({
  parts: z.array(Answer).max(MOST_SANITIZED_PARTS).default([]),
});
export type SanitizedOutDoc = z.infer<typeof SanitizedOutDoc>;
