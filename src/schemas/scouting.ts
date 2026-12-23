// The Hop scout's out doc: one answer for each outside question it was given, with the addresses it
// rests on, and what it came across that could surprise whoever builds the order.

import { lineOf, type OutDocFrontmatter, outDocFrontmatter } from './out-doc.ts';
import { z } from './zod.ts';

/** The name of a Hop scout's out doc schema (`output.schema`): what makes a brewer a Hop scout. */
export const SCOUTING = 'scouting';

/** The longest answer, the most addresses of one, and the longest address and line of what is open. */
const MAX_SCOUT_ANSWER = 1_000;
const MOST_SOURCES = 5;
const MAX_SOURCE = 300;
const MAX_OPEN = 300;

/** The most surprises a scout adds, and the longest one. */
const MOST_SURPRISES = 3;
const MAX_SURPRISE = 300;

/** The addresses an answer rests on, and so those of a fact a plan takes from it. */
export const SourceAddresses = z.array(lineOf(MAX_SOURCE)).max(MOST_SOURCES);

const ScoutAnswer = z.strictObject({
  answer: lineOf(MAX_SCOUT_ANSWER),
  sources: SourceAddresses,
  read: z.enum(['source', 'memory']),
  open: lineOf(MAX_OPEN).exactOptional(),
});

const scoutingKeys = {
  answers: z.array(ScoutAnswer).exactOptional(),
  surprises: z.array(lineOf(MAX_SURPRISE)).max(MOST_SURPRISES).exactOptional(),
};

/** The out doc of a Hop scout given `questions`: a `done` one answers each, in their order. */
export const scoutingOutDocOf = (questions: readonly string[]): z.ZodType<OutDocFrontmatter> =>
  outDocFrontmatter(scoutingKeys).superRefine((doc, ctx) => {
    if (doc.status !== 'done' || doc.answers?.length === questions.length) return;
    ctx.addIssue({
      code: 'custom',
      message: `A done scout answers each question it was given, ${questions.length} of them, in their order`,
      path: ['answers'],
    });
  });

/** What a scout that was done answered. */
const Scouted = z.object({
  status: z.literal('done'),
  answers: z.array(ScoutAnswer),
  surprises: scoutingKeys.surprises,
});
export type Scouted = z.infer<typeof Scouted>;

/** The answers of an attempt's `output` when a scout wrote it and was done; else undefined. */
export const scoutedOf = (output: unknown): Scouted | undefined => {
  const read = Scouted.safeParse(output);
  return read.success ? read.data : undefined;
};
