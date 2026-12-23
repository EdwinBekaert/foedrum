// The out doc of a brewer whose schema is `pilotScope`: the numbered points of a pilot's scope, each
// with its token hint, which a person approves before the next step runs
// (docs/design/recipes/out-doc.md).

import { outDocFrontmatter } from './out-doc.ts';
import { NonEmpty } from './step-outcome.ts';
import { z } from './zod.ts';

/** The name of the pilot scope's out doc schema (`output.schema`). */
export const PILOT_SCOPE = 'pilotScope';

/** The most points a scope lists, and the longest point and token hint. */
export const MOST_POINTS = 20;
export const MAX_POINT = 300;
export const MAX_TOKEN_HINT = 100;

// A person signs off what they see and the next brewer reads what is stored, so a character that
// shows as nothing, moves the cursor, reorders its line or ends it is refused.
const seenLine = (max: number) =>
  NonEmpty.max(max).regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]*$/u, 'Must be one line of visible text');

const Point = z.strictObject({
  number: z.int().positive(),
  text: seenLine(MAX_POINT),
  tokenHint: seenLine(MAX_TOKEN_HINT),
});
export type ScopePoint = z.infer<typeof Point>;

export const PilotScopeOutDoc = outDocFrontmatter({
  points: z.array(Point).max(MOST_POINTS).exactOptional(),
}).superRefine((doc, ctx) => {
  const { points = [] } = doc;
  if (points.some(({ number }, at) => number !== at + 1)) {
    ctx.addIssue({
      code: 'custom',
      message: 'The points are numbered 1, 2, 3 in the order listed',
      path: ['points'],
    });
  }
  if (doc.status === 'done' && points.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'A done scope lists a point', path: ['points'] });
  }
});

/** The points of an attempt's `output` when a pilot's scope wrote it and was done; else undefined. */
export const scopeOf = (output: unknown): readonly ScopePoint[] | undefined => {
  const read = PilotScopeOutDoc.safeParse(output);
  return read.success && read.data.status === 'done' ? read.data.points : undefined;
};
