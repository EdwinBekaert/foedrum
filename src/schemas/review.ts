// The record of a review of a pull request: what its session answers, as claude is held to it and
// Foedrum reads it, and what the log keeps of how the review ended, which says beside each file and
// command whether the session's own events show it.

import { Effort, ModelLevel } from './models.ts';
import { z } from './zod.ts';

/** The model level and effort a review's session ran at. */
const Ran = z.strictObject({ level: ModelLevel, effort: Effort });
export type ReviewRan = z.infer<typeof Ran>;

/** What a follow-up says of one problem an earlier review recorded, by its number. */
const EarlierAnswer = z.object({
  number: z.int(),
  answer: z.enum(['solved', 'still there']),
  evidence: z.string(),
});

/** A problem a review found. `command`: the one that ran its case, when it says one did. */
const Problem = z.object({
  number: z.int(),
  path: z.string(),
  line: z.int().exactOptional(),
  what: z.string(),
  evidence: z.string(),
  /** How sure the reviewer is that it is a real problem, as a Taster's finding says it. */
  confidence: z.number().min(0).max(1),
  checked: z.enum(['run', 'read']),
  command: z.string().exactOptional(),
});

/** The session's answer. Model output: nothing of it is shown before it is filtered. */
export type ReviewAnswer = z.infer<typeof ReviewAnswer>;
export const ReviewAnswer = z.object({
  items: z.array(z.object({ item: z.string(), found: z.string() })),
  files: z.array(
    z.object({ path: z.string(), read: z.boolean(), why: z.string().exactOptional() }),
  ),
  runs: z.array(z.object({ command: z.string(), result: z.string() })),
  problems: z.array(Problem),
  notDone: z.array(z.object({ what: z.string(), why: z.string() })),
  rules: z.array(z.object({ rule: z.string(), main: z.string(), branch: z.string() })),
  answers: z.array(EarlierAnswer).exactOptional(),
});

/** The most changed files, and record lines of one list, that the log keeps of a review. */
export const MOST_REVIEW_FILES = 3_000;
export const MOST_REVIEW_LINES = 200;

const notShown = z.literal(true).exactOptional();

export const ReviewEnd = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('failed'), reason: z.string() }),
  z.strictObject({
    kind: z.literal('done'),
    changed: z.array(z.string()).max(MOST_REVIEW_FILES),
    /** How many more files the pull request changes than `changed` names. */
    more: z.int().positive().exactOptional(),
    /** The changed files the record says it read and the events show it read. */
    read: z.array(z.string()).max(MOST_REVIEW_FILES),
    items: z.array(ReviewAnswer.shape.items.element).max(MOST_REVIEW_LINES),
    files: z.array(ReviewAnswer.shape.files.element.extend({ notShown })).max(MOST_REVIEW_FILES),
    runs: z.array(ReviewAnswer.shape.runs.element.extend({ notShown })).max(MOST_REVIEW_LINES),
    problems: z
      .array(
        Problem.extend({
          // A record an earlier build kept has neither.
          confidence: Problem.shape.confidence.exactOptional(),
          checked: Problem.shape.checked.exactOptional(),
          notShown,
        }),
      )
      .max(MOST_REVIEW_LINES),
    notDone: z.array(ReviewAnswer.shape.notDone.element).max(MOST_REVIEW_LINES),
    rules: z
      .array(
        ReviewAnswer.shape.rules.element.extend({
          mainNotShown: notShown,
          branchNotShown: notShown,
        }),
      )
      .max(MOST_REVIEW_LINES),
    /** A follow-up's answers to the earlier problems, and the numbers of those it left out. */
    answers: z.array(EarlierAnswer).max(MOST_REVIEW_FILES).exactOptional(),
    unanswered: z.array(z.int()).max(MOST_REVIEW_FILES).exactOptional(),
    /** Absent when the session named none. */
    ran: Ran.exactOptional(),
  }),
]);
export type ReviewEnd = z.infer<typeof ReviewEnd>;
export type ReviewDone = Extract<ReviewEnd, { kind: 'done' }>;
