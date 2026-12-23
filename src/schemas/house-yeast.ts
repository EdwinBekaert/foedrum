// House-yeast rule frontmatter: one learned rule per file (docs/design/house-yeast.md).

import { LensName, PathSafeId } from './ids.ts';
import { Because } from './lesson.ts';
import { NonEmpty } from './step-outcome.ts';
import { z } from './zod.ts';

/**
 * Which rules a brewer gets: `true` those that match the change, `"everywhere"` only those whose
 * scope is every file, `false` none.
 */
export const HouseYeastSetting = z.literal([true, false, 'everywhere']);

export const HouseYeastRule = z.strictObject({
  id: PathSafeId,
  // The repository is not part of the scope: it follows from where the rule is stored.
  scope: z.strictObject({
    globs: z.array(NonEmpty).min(1).optional(),
    language: z
      .string()
      .regex(/^[a-z0-9][a-z0-9+#.-]*$/, 'Must be a lower-case language name')
      .optional(),
    // A lens by its name, in either folder, or by its folder and name.
    lens: z.union([PathSafeId, LensName]).optional(),
  }),
  kind: z.enum(['structural', 'semantic']),
  source: NonEmpty.describe('The review or comment that produced the rule'),
  because: Because.describe('Why the rule exists, in one sentence'),
  // The case is what taught the exception, so a person can judge whether it still holds.
  doNotApplyWhen: z.strictObject({ when: NonEmpty, case: NonEmpty }).optional(),
  created: z.iso.date(),
  status: z.enum(['active', 'retired']),
});
export type HouseYeastRule = z.infer<typeof HouseYeastRule>;

// A lesson seen once in a review of Foedrum's own pull requests, one line of the main checkout's
// .foedrum/house-yeast-candidates.jsonl.
export const HouseYeastCandidate = z.strictObject({
  lesson: PathSafeId.describe('The id of the rule the lesson would become'),
  review: NonEmpty.describe(
    'The head branch reviewed, so every run for one pull request is one review',
  ),
  source: NonEmpty.describe('The finding or comment that taught the lesson'),
  because: HouseYeastRule.shape.because,
  seen: z.iso.date(),
  kind: HouseYeastRule.shape.kind,
  scope: HouseYeastRule.shape.scope,
  rule: NonEmpty.describe('The rule in one or two sentences'),
});
export type HouseYeastCandidate = z.infer<typeof HouseYeastCandidate>;

// The house-yeast rules an attempt was given, by id, those the budget cut, and the rule files left
// out as invalid, by path: recorded on its step.finished.
export const HouseYeastSelection = z.strictObject({
  selected: z.array(PathSafeId),
  cut: z.array(PathSafeId),
  invalid: z.array(NonEmpty).optional(),
});
export type HouseYeastSelection = z.infer<typeof HouseYeastSelection>;
