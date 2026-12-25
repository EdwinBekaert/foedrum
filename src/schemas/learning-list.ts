// The learning list out doc: the proposals of a step that chooses proposals, each a
// rule, a guidance change, an exception of a rule or a curation of the rules a person accepts by its number.
// Built per step from the names of the recipes and the repositories the Brewery has, as a recipe
// choice's is from the recipes it may offer.

import { PathSafeId } from './ids.ts';
import {
  Because,
  GUIDANCE_FIELDS,
  MAX_PROPOSAL_LINE,
  MOST_CURATION_RULES,
  ProposalSources,
  RuleKind,
  RuleScope,
} from './lesson.ts';
import { lineOf, OutDocFrontmatter } from './out-doc.ts';
import { NonEmpty } from './step-outcome.ts';
import { z } from './zod.ts';

export { MAX_PROPOSAL_LINE };

/** The name of a learning list's out doc schema (`output.schema`). */
export const LEARNING_LIST = 'learningList';

/** The most proposals one list holds: a person reads each before answering. */
export const MOST_PROPOSALS = 20;

const proposalLines = {
  // One path segment: a file is named by it.
  id: PathSafeId,
  text: lineOf(MAX_PROPOSAL_LINE),
};

/** The scope of a guidance change and of a curation: one line of text. */
const scopeLine = lineOf(MAX_PROPOSAL_LINE);

/**
 * A rule: it names the repository it is written to, the scope it holds in, its kind and why it
 * exists.
 */
const Rule = z.strictObject({
  ...proposalLines,
  because: Because,
  kind: z.literal('rule'),
  // Checked against `brewery` and the Brewery's repositories by `learningListOutDocOf`.
  repo: z.string(),
  scope: RuleScope,
  ruleKind: RuleKind,
  // Checked against the Brewery's recipes by `learningListOutDocOf`.
  recipe: NonEmpty,
  sources: ProposalSources,
});

/** A guidance change: it names the recipe and the line of its guidance it changes. */
const Guidance = z.strictObject({
  ...proposalLines,
  scope: scopeLine,
  kind: z.literal('guidance'),
  recipe: NonEmpty,
  field: z.enum(GUIDANCE_FIELDS),
  sources: ProposalSources,
});

/**
 * The `do not apply when` of one rule the base holds: `text` is its sentence, `case` the case it
 * came from, `repo` the layer the rule lives in. It cites the attempts that taught it, as a rule does.
 */
const Exception = z.strictObject({
  ...proposalLines,
  kind: z.literal('exception'),
  // Checked against `brewery` and the Brewery's repositories by `learningListOutDocOf`.
  repo: z.string(),
  rule: PathSafeId,
  case: lineOf(MAX_PROPOSAL_LINE),
  sources: ProposalSources,
});

/** A rule, a guidance change or an exception, as its cropper writes it: it cites its sources. */
export type LearningProposal =
  z.infer<typeof Rule> | z.infer<typeof Guidance> | z.infer<typeof Exception>;

const curationLines = {
  ...proposalLines,
  // The layer whose rules it is about, checked as a rule's `repo` is.
  repo: z.string(),
};

/**
 * A curation: it names a layer in `repo` and that layer's rules it is about, by id, and cites no
 * attempt. A combine writes a new rule to the layer, so it names that rule's scope, kind and reason.
 */
const Curation = z.discriminatedUnion('kind', [
  z.strictObject({
    ...curationLines,
    scope: scopeLine,
    kind: z.literal('merge'),
    rules: z.array(PathSafeId).min(2).max(MOST_CURATION_RULES),
  }),
  z.strictObject({
    ...curationLines,
    scope: RuleScope,
    ruleKind: RuleKind,
    kind: z.literal('combine'),
    rules: z.array(PathSafeId).min(2).max(MOST_CURATION_RULES),
    because: Because,
  }),
  z.strictObject({
    ...curationLines,
    scope: scopeLine,
    kind: z.literal('retire'),
    rules: z.array(PathSafeId).min(1).max(MOST_CURATION_RULES),
  }),
]);

/** Any proposal of a learning list. */
export type Proposed = LearningProposal | z.infer<typeof Curation>;
const Proposal = z.discriminatedUnion('kind', [Rule, Guidance, Exception, ...Curation.options]);

// The contract's needs_input without the questions the engine builds, then its blocked and failed.
const [, listing, blocked, failed] = OutDocFrontmatter.options;
const { questions: _, ...listingFields } = listing.shape;
/** A learning list's out doc as its cropper writes it; `learningListOutDocOf` reads it. */
export const Listed = z.discriminatedUnion('status', [
  z.strictObject({
    ...listingFields,
    proposals: z.array(Proposal).min(1).max(MOST_PROPOSALS),
  }),
  blocked,
  failed,
]);
