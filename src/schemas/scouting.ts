// The Hop scout's out doc: one answer for each outside question it was given, with the addresses it
// rests on, and what it came across that could surprise whoever builds the order.

import type { z } from './zod.ts';

/** The out doc of a Hop scout given `questions`: a `done` one answers each, in their order. */
export const scoutingOutDocOf = (_questions: readonly string[]): z.ZodType => {
  throw new Error('not implemented');
};
