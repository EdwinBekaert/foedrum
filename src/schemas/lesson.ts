// What a learning list's proposal keeps in the store beside its numbered line (ADR 0908e): its id and
// the attempts it cites, so a later list can tell a lesson a person left out by id or by source; and
// where a rule is written and how, or which line of a recipe's guidance a change is to (ADR 1190a).

import { LensName, PathSafeId, Repo } from './ids.ts';
import { z } from './zod.ts';

/** What an attempt of a proposal came from: the step and attempt of a batch. */
const ProposalSource = z.strictObject({
  batch: PathSafeId,
  step: PathSafeId,
  attempt: z.int().positive(),
});

/** The most sources one proposal cites: a model writes them, the store keeps them and every later list compares them. */
export const MOST_SOURCES = 50;

/** The attempts a rule or guidance proposal cites: at least one, at most `MOST_SOURCES`. */
export const ProposalSources = z.array(ProposalSource).min(1).max(MOST_SOURCES);

/** The longest `text` and `scope` of a proposal, and each glob of a rule's scope, each one line. */
export const MAX_PROPOSAL_LINE = 300;

/** The Brewery's own files, as the repository of a rule. */
export const BREWERY = 'brewery';

/** The repository a rule is written to: the Brewery, or a repository by its `owner/name`. */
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

/**
 * A proposal as the store keeps it: a rule its repository, scope and kind; a guidance change its
 * recipe and line; a curation (ADR 1189) cites no attempt and keeps neither.
 */
export const Lesson = z.strictObject({
  id: PathSafeId,
  sources: z.array(ProposalSource).max(MOST_SOURCES),
  repo: RuleRepo.optional(),
  scope: RuleScope.optional(),
  ruleKind: RuleKind.optional(),
  recipe: PathSafeId.optional(),
  field: z.enum(GUIDANCE_FIELDS).optional(),
});
export type Lesson = z.infer<typeof Lesson>;
