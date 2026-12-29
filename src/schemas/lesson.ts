// What a learning list's proposal keeps in the store beside its numbered line: its id and
// the attempts it cites, so a later list can tell a lesson a person left out by id or by source; and
// where a rule is written and how, or which line of a recipe's guidance a change is to.

import { LensName, PathSafeId, Repo } from './ids.ts';
import { z } from './zod.ts';

/** What an attempt of a proposal came from: the step and attempt of a batch. */
export const ProposalSource = z.strictObject({
  batch: PathSafeId,
  step: PathSafeId,
  attempt: z.int().positive(),
});
export type ProposalSource = z.infer<typeof ProposalSource>;

/** A lesson a person gave with `foedrum point --always`, by its batch and number there. */
export const LessonCite = z.strictObject({ batch: PathSafeId, lesson: z.int().positive() });
export type LessonCite = z.infer<typeof LessonCite>;

/** What a proposal cites: an attempt, or a person's lesson. */
export const Cited = z.union([ProposalSource, LessonCite]);

/** The most sources one proposal cites: a model writes them, the store keeps them and every later list compares them. */
export const MOST_SOURCES = 50;

/** What a rule or guidance proposal cites: at least one, at most `MOST_SOURCES`. */
export const ProposalSources = z.array(Cited).min(1).max(MOST_SOURCES);

/** The longest `text` and `scope` of a proposal, and each glob of a rule's scope, each one line. */
export const MAX_PROPOSAL_LINE = 300;

/**
 * Why a rule exists, wherever one is kept: one line that says something. The pattern runs on a
 * longer text too, so its first two parts share no character, which keeps it linear.
 */
export const Because = z
  .string()
  .max(MAX_PROPOSAL_LINE)
  .regex(/^[^\S\r\n]*\S[^\r\n]*$/, 'Must be one line, and not empty');

/** The Brewery's own files, as the repository of a rule. */
export const BREWERY = 'brewery';

/** The repository a rule or a curation is written to: the Brewery, or one by its `owner/name`. */
const RuleRepo = z.union([z.literal(BREWERY), Repo]);

/** Where a rule holds, as a house-yeast rule's scope does: files, a language and a lens, each optional. */
export const RuleScope = z.strictObject({
  globs: z
    .array(
      z
        .string()
        .min(1)
        .max(MAX_PROPOSAL_LINE)
        .regex(/^[^\r\n]*$/, 'Must be one line'),
    )
    .min(1)
    .optional(),
  language: z
    .string()
    .regex(/^[a-z0-9][a-z0-9+#.-]*$/, 'Must be a lower-case language name')
    .optional(),
  lens: z.union([PathSafeId, LensName]).optional(),
});

export type RuleScope = z.infer<typeof RuleScope>;

/** How a rule is checked: by a tool that reads code (`structural`), or by a model's reading. */
export const RuleKind = z.enum(['structural', 'semantic']);

/** The lines of a recipe's guidance a change may be to. */
export const GUIDANCE_FIELDS = ['chooseWhen', 'notWhen', 'bestUsed'] as const;

/** The most rules one curation names. */
export const MOST_CURATION_RULES = 20;

/** One thing a rule or guidance change cites. */
export type LessonSource = z.infer<typeof Cited>;

const lessonLines = {
  id: PathSafeId,
  text: z.string().min(1).max(MAX_PROPOSAL_LINE),
};
const curationRules = z.array(PathSafeId).min(1).max(MOST_CURATION_RULES);

/**
 * A proposal as the store keeps it, by its kind: a rule its repository, scope, kind and reason; a
 * guidance change its recipe and line; a curation its layer and the rules it is about, and a
 * combine, which writes a rule to that layer, that rule's scope, kind and reason. A curation cites
 * no attempt. An exception names the layer, the rule it is for and the case it came from, and cites
 * the attempts that taught it.
 */
export const Lesson = z.discriminatedUnion('kind', [
  z.strictObject({
    ...lessonLines,
    kind: z.literal('rule'),
    sources: z.array(Cited).max(MOST_SOURCES),
    repo: RuleRepo,
    scope: RuleScope,
    ruleKind: RuleKind,
    recipe: PathSafeId,
    because: Because,
  }),
  z.strictObject({
    ...lessonLines,
    kind: z.literal('guidance'),
    sources: z.array(Cited).max(MOST_SOURCES),
    recipe: PathSafeId,
    field: z.enum(GUIDANCE_FIELDS),
  }),
  z.strictObject({
    ...lessonLines,
    kind: z.enum(['merge', 'retire']),
    repo: RuleRepo,
    rules: curationRules,
  }),
  z.strictObject({
    ...lessonLines,
    kind: z.literal('combine'),
    repo: RuleRepo,
    rules: curationRules,
    scope: RuleScope,
    ruleKind: RuleKind,
    because: Because,
  }),
  z.strictObject({
    ...lessonLines,
    kind: z.literal('exception'),
    sources: z.array(Cited).max(MOST_SOURCES),
    repo: RuleRepo,
    rule: PathSafeId,
    case: z.string().min(1).max(MAX_PROPOSAL_LINE),
  }),
]);
export type Lesson = z.infer<typeof Lesson>;
