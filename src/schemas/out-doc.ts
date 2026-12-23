// Out-doc frontmatter: how a brewer reports its outcome (docs/brewers-and-recipes.md, §2), and the
// fields each built-in brewer's out doc schema adds to it.

import { flatLine } from '../brewers/input-text.ts';
import { findSecrets } from '../formats/secrets.ts';
import type { FieldDeclaration, FieldDeclarations } from './brewer.ts';
import { LensName, PathSafeId } from './ids.ts';
import { type DocResult, readDoc } from './read.ts';
import { BrewerQuestion, NonEmpty, type Question } from './step-outcome.ts';
import { z } from './zod.ts';

// `unchanged`: a brewer held to a commit has nothing to change, and its summary says why.
export const BlockerKind = z.enum(['findings', 'environment', 'divergence', 'unchanged']);
export type BlockerKind = z.infer<typeof BlockerKind>;

/** The most dispositions an out doc lists, and the longest file and `why` of one. */
export const MOST_DISPOSITIONS = 100;
export const MAX_DISPOSITION_FILE = 1_000;
export const MAX_DISPOSITION_WHY = 2_000;

/** The most lines a handover keeps, and the longest one. */
export const MOST_HANDOVER_LINES = 3;
export const MAX_HANDOVER_LINE = 300;

const onePath = NonEmpty.max(MAX_DISPOSITION_FILE).regex(/^[^\r\n]*$/, 'Must be one line');
const place = {
  // The step whose finding it is, when another step of the group found it; else the step whose
  // route brought the brewer back.
  step: PathSafeId.exactOptional(),
  file: onePath.exactOptional(),
  line: z.int().positive().exactOptional(),
};
const said = NonEmpty.max(MAX_DISPOSITION_WHY);

/**
 * What the brewer a findings route brought back did with one finding of its route input,
 * at the finding's place as the Taster wrote it, or the change as a whole without a file: fixed, or
 * with a `why` that names the evidence a later round checks, dismissed as not a defect or left as
 * there before the change. A failing check on the pull request may also be `not-this-changes`. A
 * `fixed` answer to a survivor may name the `test` file that catches the mutant.
 */
export const Disposition = z.discriminatedUnion('disposition', [
  z.strictObject({
    ...place,
    disposition: z.literal('fixed'),
    why: said.exactOptional(),
    test: onePath.exactOptional(),
  }),
  z.strictObject({ ...place, disposition: z.literal('dismissed'), why: said }),
  z.strictObject({ ...place, disposition: z.literal('pre-existing'), why: said }),
  z.strictObject({ ...place, disposition: z.literal('not-this-changes'), why: said }),
]);
export type Disposition = z.infer<typeof Disposition>;

/** One line of any length. */
const OneLine = NonEmpty.regex(/^[^\r\n]*$/, 'Must be one line');

/** One line of at most `max` characters; `tooLong` replaces what a longer one is told. */
export const lineOf = (max: number, tooLong?: string) =>
  NonEmpty.max(max, tooLong).regex(/^[^\r\n]*$/, 'Must be one line');

/** The most capabilities an out doc reports missing, and the longest one. */
export const MOST_MISSING = 3;
export const MAX_CAPABILITY = 300;

/** A capability a brewer found missing, and the file and line that show it is absent. */
export const MissingCapability = z.strictObject({
  capability: lineOf(MAX_CAPABILITY),
  file: onePath,
  line: z.int().positive(),
});
export type MissingCapability = z.infer<typeof MissingCapability>;

/** An entry of a `missing` list as written: made one line, its other keys dropped, cut later. */
export const ReportedCapability = z.object({
  ...MissingCapability.shape,
  capability: z.string().transform(flatLine).pipe(NonEmpty),
});

/** What a declared field holds: text, a number or yes/no, never free-form data. */
const FieldValue = z.union([z.string(), z.number(), z.boolean()]);

const shared = {
  summary: OneLine,
  assumptions: z.array(NonEmpty).default([]),
  // Optional: only a brewer a findings route brought back writes them.
  dispositions: z.array(Disposition).max(MOST_DISPOSITIONS).exactOptional(),
  // What a brewer may write, and what the JSON Schema shows. `readOutDoc` takes both out before any
  // schema reads them, so they fail no attempt, and no `output` holds them.
  handover: z.array(lineOf(MAX_HANDOVER_LINE)).max(MOST_HANDOVER_LINES).exactOptional(),
  missing: z.array(MissingCapability).max(MOST_MISSING).exactOptional(),
  // The brewer's own values. This reads their shape only: `declaredOutDoc` checks them against what
  // the brewer file declares, and the runner refuses them for a brewer that declares none.
  fields: z.record(z.string(), FieldValue).exactOptional(),
};

// `questions` only with needs_input and `blockerKind` only with blocked: strict objects reject them elsewhere.
const variants = [
  z.strictObject({ status: z.literal('done'), ...shared }),
  z.strictObject({
    status: z.literal('needs_input'),
    ...shared,
    questions: z.array(BrewerQuestion).min(1),
  }),
  z.strictObject({
    status: z.literal('blocked'),
    ...shared,
    blockerKind: BlockerKind,
    // Blocked on findings only: what answers them needs what the base gained since the batch
    // started, so the round they go to merges it at its start.
    needsBase: z.boolean().exactOptional(),
  }),
  z.strictObject({ status: z.literal('failed'), ...shared }),
] as const;

const contractFields = new Set(variants.flatMap((variant) => Object.keys(variant.shape)));

/** The out-doc frontmatter with a brewer's own keys (for example a review verdict) added to every status. */
export const outDocFrontmatter = <Keys extends z.ZodRawShape>(keys: Keys) => {
  const replaced = Object.keys(keys).filter((key) => contractFields.has(key));
  if (replaced.length > 0) {
    throw new Error(`Brewer-specific fields cannot replace the out-doc contract: ${replaced}`);
  }
  return z.discriminatedUnion('status', [
    variants[0].extend(keys),
    variants[1].extend(keys),
    variants[2].extend(keys),
    variants[3].extend(keys),
  ]);
};

export const OutDocFrontmatter = z.discriminatedUnion('status', [...variants]);
export type OutDocFrontmatter = z.infer<typeof OutDocFrontmatter>;

/**
 * The envelope every out doc has, whatever else its brewer's schema adds: what a reader of the common
 * part (a step's summary and assumptions, the pull request's sections) reads once, instead of one
 * schema per brewer.
 */
export const OutDocEnvelope = z.looseObject({
  status: z.enum(['done', 'needs_input', 'blocked', 'failed']),
  summary: shared.summary,
  assumptions: shared.assumptions,
  fields: shared.fields,
});

/** The `fields` of a stored output, whatever else it holds. */
export const OutDocFields = OutDocEnvelope.pick({ fields: true });

const baseOf = (field: FieldDeclaration): z.ZodType<string | number | boolean> => {
  switch (field.type) {
    case 'enum':
      return z.enum(field.values);
    case 'number':
      return z.number();
    case 'boolean':
      return z.boolean();
  }
};

/** A declared field as a `done` out doc holds it: with its default when it has one, else required. */
const requiredOf = (field: FieldDeclaration) =>
  field.default === undefined ? baseOf(field) : baseOf(field).default(field.default);

const fieldsOf = (
  declared: FieldDeclarations,
  of: (field: FieldDeclaration) => z.ZodType<string | number | boolean>,
) => z.strictObject(Object.fromEntries(Object.entries(declared).map(([name, f]) => [name, of(f)])));

/**
 * The out doc of a brewer whose file declares `output.fields`: its `fields` hold exactly the
 * declared ones. A value outside its declaration, or a missing required one in a `done` doc, makes
 * the doc invalid, naming the field, and a missing one with a default gets it. Another status
 * (blocked, asking, failed) ends the step without the brewer's values, so it needs none of them.
 */
export const declaredOutDoc = (declared: FieldDeclarations) => {
  const optional = fieldsOf(declared, (field) => baseOf(field).exactOptional()).exactOptional();
  return z.discriminatedUnion('status', [
    variants[0].extend({ fields: fieldsOf(declared, requiredOf).prefault({}) }),
    variants[1].extend({ fields: optional }),
    variants[2].extend({ fields: optional }),
    variants[3].extend({ fields: optional }),
  ]);
};

/**
 * An out doc as a step reads it: the contract's, whose question may also hold the lessons the engine
 * adds to a learning list's (a brewer's own never does).
 */
export type ReadOutDoc =
  | Exclude<OutDocFrontmatter, { status: 'needs_input' }>
  | (Omit<Extract<OutDocFrontmatter, { status: 'needs_input' }>, 'questions'> & {
      questions: Question[];
    });

/** A frontmatter, always an object, without its handover and missing list. */
const withoutNoteFields = (data: unknown): unknown => {
  const { handover: _, missing: _missing, ...rest } = z.record(z.string(), z.unknown()).parse(data);
  return rest;
};

/**
 * Reads an out doc; a syntax error or a frontmatter that breaks `schema` makes it invalid, with the
 * reason. Its handover and missing list are not read here: `handoverOf` and `missingOf` read those,
 * and neither makes one invalid.
 */
export function readOutDoc<T>(text: string, schema: z.ZodType<T>): DocResult<T> {
  return readDoc(text, z.preprocess(withoutNoteFields, schema));
}

/**
 * The name of a Taster's out doc schema (`output.schema`): what makes a brewer a Taster
 * (docs/design/recipes/tasting.md).
 */
export const TASTING = 'tasting';

/** A Taster's verdict: `changes` holds a blocking step up. */
export const Verdict = z.enum(['approve', 'changes']);

/**
 * One finding of a Taster: where, how bad, and why; `introduced` is false for a defect that was
 * there before the change; `confidence` is how sure the Taster is that it is a real problem, from 0
 * to 1, and moves no verdict. A finding about the change as a whole has no file.
 */
export const TastingFinding = z.strictObject({
  file: OneLine.optional(),
  line: z.int().positive().optional(),
  severity: z.enum(['blocker', 'major', 'minor']),
  why: NonEmpty,
  introduced: z.boolean(),
  confidence: z.number().min(0).max(1),
  // Optional: a one-lens step's findings are its lens's.
  lens: LensName.optional(),
  // Optional: only a finding that judges an item of the order built in part or missing has it.
  unmet: z.enum(['part', 'missing']).optional(),
  // The engine's, never the Taster's: its file, or its line, does not exist at the head the
  // Taster reviewed.
  missing: z.enum(['file', 'line']).optional(),
});
export type TastingFinding = z.infer<typeof TastingFinding>;

/**
 * A finding as the engine keeps and shows it: a Taster's without its confidence, which only the
 * measurement reads.
 */
export const KeptFinding = TastingFinding.omit({ confidence: true });
export type KeptFinding = z.infer<typeof KeptFinding>;

/** A finding in an out doc as the engine reads it back: one stored without a confidence has none. */
const StoredFinding = TastingFinding.extend({
  confidence: TastingFinding.shape.confidence.optional(),
});
export type StoredFinding = z.infer<typeof StoredFinding>;

/**
 * The name of the prompt audit's out doc schema (`output.schema`): the default Tallyman's. One
 * blocked on findings lists them in the frontmatter, where a later round's dismissal matches them:
 * without them, a round that dismisses them all has nothing to match and would need a commit.
 */
export const AUDIT = 'audit';

export const AuditOutDoc = outDocFrontmatter({
  findings: z
    .array(
      TastingFinding.pick({ file: true, line: true, severity: true, why: true, introduced: true }),
    )
    .exactOptional(),
}).superRefine((doc, ctx) => {
  if (doc.status !== 'blocked' || doc.blockerKind !== 'findings' || doc.findings?.length) return;
  const message = 'An audit blocked on findings lists them';
  ctx.addIssue({ code: 'custom', message, path: ['findings'] });
});

/** The findings an audit's out doc lists; undefined for one with none, and any other brewer's. */
export const auditFindingsOf = (output: unknown): readonly StoredFinding[] | undefined => {
  const read = AuditOutDoc.safeParse(output);
  const findings = read.success ? (read.data.findings ?? []) : [];
  return findings.length === 0 ? undefined : findings;
};

/** The most items a Taster's `riskLeft` lists, and the longest one. */
export const MOST_RISKS_LEFT = 10;
export const MAX_RISK_LEFT = 300;

const SCANNED_PAST_LIMIT = 1_000;

/**
 * A `field` line within `max` characters: as it is, or its start with a mark that says it was cut.
 * A finished run is not worth failing over it. It is read for a secret first, since a cut can break
 * one in two and hide the rest from `withoutSecrets`: what the cut keeps and room for a match that
 * runs past it, as the renderers read, since an out doc may hold 1 MiB. No commit is known here, so
 * a full commit hash in that part of the line is left out too.
 */
export const withinLimit = (line: string, max: number, field: string): string => {
  if (line.length <= max) return line;
  if (findSecrets(line.slice(0, SCANNED_PAST_LIMIT), () => false).length > 0) {
    return `[left out: a ${field} line past its limit that looks like a secret]`;
  }
  const cut = ` [cut: the rest is past the limit of ${max} characters]`;
  const kept = line.slice(0, max - cut.length);
  return `${kept.isWellFormed() ? kept : kept.slice(0, -1)}${cut}`;
};

/**
 * What a later guest round's Taster says of one finding an earlier round left open: its number in
 * the Taster's input, what became of it at this head, and why.
 */
const Judgement = z.strictObject({
  id: z.int().positive(),
  state: z.enum(['fixed', 'argued', 'open']),
  reason: NonEmpty,
});
export type Judgement = z.infer<typeof Judgement>;

/**
 * A Taster's out doc as the engine keeps it: the contract's, with its findings, a verdict when it is
 * done, and, when there is any, the risk its review leaves. A finding may carry the engine's mark of
 * a place that does not exist.
 */
export const StoredTastingOutDoc = outDocFrontmatter({
  verdict: Verdict.optional(),
  findings: z.array(StoredFinding).default([]),
  // Only a Taster given earlier findings of a guest round writes it.
  earlier: z.array(Judgement).exactOptional(),
  riskLeft: z
    .array(OneLine.transform((line) => withinLimit(line, MAX_RISK_LEFT, 'riskLeft')))
    .max(MOST_RISKS_LEFT)
    .exactOptional(),
}).superRefine((doc, ctx) => {
  if (doc.status !== 'done') return;
  if (doc.verdict === undefined) {
    ctx.addIssue({ code: 'custom', message: 'A done Taster gives a verdict', path: ['verdict'] });
    return;
  }
  // The verdict follows from the findings, so the engine, not the model, decides what holds a
  // blocking step up.
  const holds = doc.findings.some(
    ({ severity, introduced }) => introduced && (severity === 'blocker' || severity === 'major'),
  );
  if ((doc.verdict === 'changes') !== holds) {
    ctx.addIssue({
      code: 'custom',
      message:
        'Must be "changes" exactly when a finding the change introduced is a blocker or major',
      path: ['verdict'],
    });
  }
});

/** A Taster's out doc as it writes it: each finding has a confidence, none the engine's mark. */
export const TastingOutDoc = StoredTastingOutDoc.superRefine((doc, ctx) => {
  for (const [at, { missing, confidence }] of doc.findings.entries()) {
    if (confidence === undefined) {
      ctx.addIssue({ code: 'custom', message: 'Required', path: ['findings', at, 'confidence'] });
    }
    if (missing === undefined) continue;
    ctx.addIssue({
      code: 'custom',
      message: "Is the engine's to set: leave it out",
      path: ['findings', at, 'missing'],
    });
  }
});

/**
 * The out doc of a Taster's step that reviews through `lenses`: on a step of several together, each
 * finding names the lens it was found through, one of the step's; on a one-lens step, a finding
 * that names one names the step's, so no Taster labels its findings with lenses it was not given.
 */
export const tastingOutDocOf = (lenses: readonly string[]): typeof TastingOutDoc =>
  TastingOutDoc.superRefine((doc, ctx) => {
    const [one, ...more] = lenses;
    for (const [at, { lens }] of doc.findings.entries()) {
      if (lens === undefined ? more.length === 0 : lenses.includes(lens)) continue;
      ctx.addIssue({
        code: 'custom',
        message:
          more.length === 0
            ? `Must be the step's lens, ${one}, or left out`
            : `Must name the lens it was found through: ${lenses.slice(0, -1).join(', ')} or ${lenses.at(-1)}`,
        path: ['findings', at, 'lens'],
      });
    }
  });

/**
 * The names of a Stocktaker's and of its sceptic's out doc schema (`output.schema`): a Stocktaker
 * reads the code as it stands, not a change, so it gives no verdict and holds nothing up
 * (docs/design/recipes/tasting.md).
 */
export const STOCKTAKING = 'stocktaking';
export const REFUTATION = 'refutation';

/**
 * The name of a Watchman's out doc schema: the contract's keys and `fields`, one yes/no for each
 * hunter step of its recipe. The recipe gives the fields, so no brewer file declares them.
 */
export const THREAT_MODEL = 'threat-model';

/** One finding of a Stocktaker: where, how bad, what is wrong, an example of it going wrong, and how sure. */
const StocktakingFinding = z.strictObject({
  file: OneLine,
  line: z.int().positive(),
  severity: z.enum(['blocker', 'major', 'minor']),
  what: NonEmpty,
  example: NonEmpty,
  confidence: z.number().min(0).max(1),
});

/**
 * What a Stocktaker found of one earlier finding it rechecked: its number among the
 * earlier findings, whether it is fixed or still stands, and where it stands now.
 */
const EarlierClaim = z.strictObject({
  id: z.int().positive(),
  state: z.enum(['fixed', 'standing']),
  file: OneLine,
  line: z.int().positive(),
  reason: NonEmpty,
});

/** A Stocktaker's out doc: the contract's, with its findings and no verdict. */
export const StocktakingOutDoc = outDocFrontmatter({
  findings: z.array(StocktakingFinding).default([]),
  // Only a Stocktaker given earlier findings writes it.
  earlier: z.array(EarlierClaim).exactOptional(),
});

/**
 * A finding as the sceptic gives it back. One it can neither refute nor confirm from the source
 * says in `needsValidation` which fact would settle it.
 */
const RefutedFinding = StocktakingFinding.extend({
  refuted: z.boolean(),
  reason: NonEmpty,
  needsValidation: NonEmpty.exactOptional(),
}).refine(({ refuted, needsValidation }) => !refuted || needsValidation === undefined, {
  message: 'Only a finding that is not refuted needs validation',
  path: ['needsValidation'],
});

/**
 * What the sceptic answers on a Stocktaker's claim about an earlier finding: whether it confirms
 * the finding fixed, and the fact one it can neither refute nor confirm still needs.
 */
const EarlierFindingAnswer = z.strictObject({
  id: z.int().positive(),
  fixed: z.boolean(),
  reason: NonEmpty,
  needsValidation: NonEmpty.exactOptional(),
});

/**
 * The out doc of the sceptic that tries to refute a Stocktaker's findings: each finding as the
 * Stocktaker wrote it, with whether it is refuted and why, and an answer for each claim on an
 * earlier finding.
 */
export const RefutationOutDoc = outDocFrontmatter({
  findings: z.array(RefutedFinding).default([]),
  earlier: z.array(EarlierFindingAnswer).exactOptional(),
});

/** The lens a finding was found through: its own, or else its step's. */
export const lensOfFinding = (
  finding: KeptFinding,
  stepLens: string | undefined,
): string | undefined => finding.lens ?? stepLens;

/** A finding's lens before the rest of its line, when it names one. */
export const lensFirst = ({ lens }: { lens?: string | undefined }): string =>
  lens === undefined ? '' : `${lens}, `;

/** What a Taster reported in the out doc of an attempt that succeeded. */
export interface TastingReport {
  verdict: z.infer<typeof Verdict>;
  findings: readonly StoredFinding[];
  /** The risk left after its review and what it could not verify; none when empty. */
  riskLeft?: readonly string[];
  /** Its judgements of a guest round's earlier findings, when it wrote any. */
  earlier?: readonly Judgement[];
}

/**
 * The verdict and findings of an attempt's `output` when a Taster wrote it, with its risk left when
 * it wrote any; undefined for any other brewer's out doc, and for a check's success, which has none.
 */
export const tastingOf = (output: unknown): TastingReport | undefined => {
  const read = StoredTastingOutDoc.safeParse(output);
  if (!read.success || read.data.status !== 'done' || read.data.verdict === undefined) {
    return undefined;
  }
  const { verdict, findings, riskLeft = [], earlier } = read.data;
  return {
    verdict,
    findings,
    ...(riskLeft.length === 0 ? {} : { riskLeft }),
    ...(earlier === undefined ? {} : { earlier }),
  };
};

/** Where a finding or a disposition is: its file and line, or the change as a whole. */
export const placeOf = ({
  file,
  line,
}: {
  file?: string | undefined;
  line?: number | undefined;
}) =>
  file === undefined ? 'the change as a whole' : `${file}${line === undefined ? '' : `:${line}`}`;

/** What a person reads after a finding's place when the engine found it missing. */
export const missingNote = ({ missing }: { missing?: 'file' | 'line' | undefined }): string =>
  missing === undefined ? '' : ` (that ${missing} does not exist in the reviewed code)`;

/** Any out doc's dispositions, read leniently: none when it lists none, or none it can read. */
const Disposed = z.object({ dispositions: z.array(Disposition) });

/** The dispositions of any out doc's output that lists them; none for one without. */
export const dispositionsOf = (output: unknown): Disposition[] => {
  const read = Disposed.safeParse(output);
  return read.success ? read.data.dispositions : [];
};

const Listed = z.object({ dispositions: z.array(z.unknown()) });
const Dismissed = z.object({ disposition: z.literal('dismissed'), why: z.string() });

/**
 * The `why` of each finding any out doc's output dismissed, of any length: what shows one cuts it, so
 * a long one hides neither itself nor the others.
 */
export const dismissedWhysOf = (output: unknown): string[] => {
  const read = Listed.safeParse(output);
  return (read.success ? read.data.dispositions : []).flatMap((each) => {
    const dismissed = Dismissed.safeParse(each);
    return dismissed.success ? [dismissed.data.why] : [];
  });
};

/**
 * The assumptions of an out doc that succeeded, beside whatever else it holds (a brewer's own
 * fields): what the status comment shows.
 */
export const OutDocAssumptions = z.object({ assumptions: z.array(z.string()) });

/** The summary of an out doc that succeeded, beside whatever else it holds. */
export const OutDocSummary = z.object({ summary: z.string() });

/**
 * The name of the out doc schema of a brewer that writes the pull request's sections
 * (`output.schema`): the default Cellarman's.
 */
export const PULL_REQUEST = 'pullRequest';

/** The longest How it works and See it, the most before/after rows, and their longest value. */
export const MAX_HOW_IT_WORKS = 10_000;
export const MAX_SEE_IT = 1_000;
export const MOST_BEFORE_AFTER = 20;
export const MAX_BEFORE_AFTER = 200;

/** One row of the pull request's before/after table. */
const BeforeAfterRow = z.strictObject({
  case: lineOf(MAX_BEFORE_AFTER),
  before: lineOf(MAX_BEFORE_AFTER),
  after: lineOf(MAX_BEFORE_AFTER),
});
type BeforeAfterRow = z.infer<typeof BeforeAfterRow>;

/** The pull request's sections a brewer wrote: model text, untrusted. */
export interface PullRequestSections {
  howItWorks?: string;
  seeIt?: string;
  beforeAfter: readonly BeforeAfterRow[];
}

/**
 * The pull request's sections as out doc fields, which the Cellarman's and the polish's out docs
 * share. They are optional, since a retry for a missing one would redo the whole run; the limits
 * keep the body within GitHub's without cutting its Markdown.
 */
const pullRequestSections = {
  howItWorks: NonEmpty.max(MAX_HOW_IT_WORKS).optional(),
  seeIt: lineOf(MAX_SEE_IT).optional(),
  beforeAfter: z.array(BeforeAfterRow).max(MOST_BEFORE_AFTER).default([]),
};

/** The out doc of a brewer whose schema is `pullRequest`: the contract's, with the sections. */
export const PullRequestOutDoc = outDocFrontmatter(pullRequestSections);

/**
 * The sections of an attempt's `output` when a brewer that writes them (`pullRequest`, `polishing`)
 * wrote any and was done; undefined for any other out doc.
 */
export const pullRequestSectionsOf = (output: unknown): PullRequestSections | undefined => {
  const read = OutDocEnvelope.extend(pullRequestSections).safeParse(output);
  if (!read.success || read.data.status !== 'done') return undefined;
  const { howItWorks, seeIt, beforeAfter } = read.data;
  if (howItWorks === undefined && seeIt === undefined && beforeAfter.length === 0) return undefined;
  return {
    ...(howItWorks === undefined ? {} : { howItWorks }),
    ...(seeIt === undefined ? {} : { seeIt }),
    beforeAfter,
  };
};

/**
 * The name of the out doc schema of a brewer that reviews its own change once and leaves some
 * findings unfixed (`output.schema`): the default Nipper's. The pull request body lists them.
 */
export const NIP = 'nip';

/** The most findings a nip lists as not fixed, and the longest line of one's text and why. */
export const MOST_UNFIXED = 100;
export const MAX_UNFIXED_LINE = 1_000;

/** One finding a nip's review raised and its brewer did not fix, with one line on why. */
const UnfixedFinding = z.strictObject({
  file: lineOf(MAX_UNFIXED_LINE).exactOptional(),
  line: z.int().positive().exactOptional(),
  severity: z.enum(['major', 'minor']),
  finding: lineOf(MAX_UNFIXED_LINE),
  why: lineOf(MAX_UNFIXED_LINE),
});
export type UnfixedFinding = z.infer<typeof UnfixedFinding>;

/**
 * The out doc of a brewer whose schema is `nip`: the contract's, with the pull request's sections
 * and the findings its one review raised that it did not fix. A nip that fixed every finding lists
 * none.
 */
export const NipOutDoc = outDocFrontmatter({
  ...pullRequestSections,
  unfixed: z.array(UnfixedFinding).max(MOST_UNFIXED).default([]),
});

/**
 * The findings of an attempt's `output` that a nip brewer did not fix, each with its why, when it
 * wrote the nip out doc and was done; empty for any other out doc.
 */
export const unfixedOf = (output: unknown): readonly UnfixedFinding[] => {
  const read = NipOutDoc.safeParse(output);
  return read.success && read.data.status === 'done' ? read.data.unfixed : [];
};

/**
 * The name of the out doc schema of a brewer that does an order which keeps what the code does
 * (`output.schema`): the Finer's polish, in the dry-hop recipe.
 */
export const POLISHING = 'polishing';

/** The most changes and removed checks a polish lists, and the longest line of one. */
export const MOST_POLISHING_LINES = 100;
export const MAX_POLISHING_LINE = 1_000;

/** One change a polish made: where, and what; `removed` when it took away a check a test made. */
const PolishingChange = z.strictObject({
  file: lineOf(MAX_POLISHING_LINE),
  line: z.int().positive().optional(),
  why: NonEmpty,
  removed: z.literal(true).optional(),
});

/** A check a polish took away, and the test that holds it now. */
const RemovedCheck = z.strictObject({
  check: lineOf(MAX_POLISHING_LINE),
  heldBy: lineOf(MAX_POLISHING_LINE),
  why: NonEmpty.optional(),
});
export type RemovedCheck = z.infer<typeof RemovedCheck>;

/**
 * The out doc of a brewer whose schema is `polishing`: the contract's, with its changes, the
 * checks it took away and the pull request's sections, since no Cellarman writes them in its
 * recipe. A `done` lists at least one change, and a done whose change took away a check lists
 * every check it took away with the test that holds it now, which the test-design Taster and the
 * pull request read.
 */
export const PolishingOutDoc = outDocFrontmatter({
  changes: z.array(PolishingChange).max(MOST_POLISHING_LINES).default([]),
  removed: z.array(RemovedCheck).max(MOST_POLISHING_LINES).default([]),
  ...pullRequestSections,
}).superRefine((doc, ctx) => {
  if (doc.status !== 'done') return;
  if (doc.changes.length === 0) {
    ctx.addIssue({
      code: 'custom',
      message: 'A done polish lists what it changed: an order with nothing to do is not done',
      path: ['changes'],
    });
  }
  if (doc.changes.some(({ removed }) => removed === true) && doc.removed.length === 0) {
    ctx.addIssue({
      code: 'custom',
      message:
        'A done polish whose change took away a check lists each one and the test that holds it',
      path: ['removed'],
    });
  }
});

/** The checks a done polish took away, each with the test that holds it now; empty for any other out doc. */
export const removedChecksOf = (output: unknown): readonly RemovedCheck[] => {
  const read = PolishingOutDoc.safeParse(output);
  return read.success && read.data.status === 'done' ? read.data.removed : [];
};

/**
 * The name of the out doc schema of a brewer that simplifies a batch's change (`output.schema`):
 * the default Finer's fine.
 */
export const FINING = 'fining';

/**
 * The most changes, and the most test findings, a Finer lists, the longest file of one, and the
 * longest line of why it changed nothing.
 */
export const MOST_FINING_CHANGES = 50;
export const MAX_FINING_FILE = 1_000;
export const MAX_UNCHANGED = 1_000;

/** One change a Finer made, or one defect of a test it found: where, and why; `line` when it is about one. */
const FiningChange = z.strictObject({
  file: lineOf(MAX_FINING_FILE),
  line: z.int().positive().optional(),
  why: NonEmpty,
});
export type FiningChange = z.infer<typeof FiningChange>;

/** What a Finer reported: its changes, or why there was nothing to simplify. */
export interface FiningReport {
  changes: readonly FiningChange[];
  unchanged?: string;
}

/**
 * The out doc of a brewer whose schema is `fining`: the contract's, with its changes and the
 * defects of tests it found. A `done` lists its changes, or says why there was nothing to simplify,
 * never both: the engine reads which, to take a done without a commit.
 */
export const FiningOutDoc = outDocFrontmatter({
  changes: z.array(FiningChange).max(MOST_FINING_CHANGES).default([]),
  unchanged: lineOf(MAX_UNCHANGED).optional(),
  // No default: a Finer that found none leaves it out, and so does its stored output.
  testFindings: z.array(FiningChange).max(MOST_FINING_CHANGES).exactOptional(),
}).superRefine((doc, ctx) => {
  if (doc.status !== 'done' || doc.changes.length > 0 !== (doc.unchanged !== undefined)) return;
  ctx.addIssue({
    code: 'custom',
    message: 'A done Finer gives exactly one of a non-empty changes or unchanged',
    path: ['unchanged'],
  });
});

/** An attempt's `output` as a Finer's out doc, when it is one and was done; else undefined. */
const doneFiningOf = (output: unknown) => {
  const read = FiningOutDoc.safeParse(output);
  return read.success && read.data.status === 'done' ? read.data : undefined;
};

/** The changes of an attempt's `output` when a Finer wrote it and was done; else undefined. */
export const finingOf = (output: unknown): FiningReport | undefined => {
  const done = doneFiningOf(output);
  if (done === undefined) return undefined;
  const { changes, unchanged } = done;
  return unchanged === undefined ? { changes } : { changes, unchanged };
};

/** The test findings of an attempt's `output` when a Finer wrote it and was done; else none. */
export const testFindingsOf = (output: unknown): readonly FiningChange[] =>
  doneFiningOf(output)?.testFindings ?? [];

/** The name of the Gauger's out doc schema (`output.schema`): the default Gauger's. */
export const GAUGE = 'gauge';

/** The most names a Gauger gives in each list, and the longest name: the red proof's. */
export const MOST_TESTS = 200;
export const MAX_TEST_NAME = 1_000;
const TestNames = z.array(lineOf(MAX_TEST_NAME)).max(MOST_TESTS).default([]);

/**
 * The out doc of a brewer whose schema is `gauge`: the contract's, with its new tests and its
 * regression tests, by the names the runner reports.
 */
export const GaugeOutDoc = outDocFrontmatter({ tests: TestNames, regressionTests: TestNames });

/** The tests a Gauger named, by the names the runner reports: model text, untrusted. */
export interface GaugeReport {
  tests: readonly string[];
  regressionTests: readonly string[];
}

/** Any out doc's lists of tests, read leniently: a Brewery's own brewer may name them too. */
const NamedTests = z.object({
  tests: z.array(z.string()).max(MOST_TESTS).default([]),
  regressionTests: z.array(z.string()).max(MOST_TESTS).default([]),
});

/**
 * The tests of an attempt's `output` when it names any; undefined for an out doc without them,
 * and for a check's success, which has none.
 */
export const gaugeOf = (output: unknown): GaugeReport | undefined => {
  const read = NamedTests.safeParse(output);
  if (!read.success) return undefined;
  const { tests, regressionTests } = read.data;
  return tests.length === 0 && regressionTests.length === 0
    ? undefined
    : { tests, regressionTests };
};

/** The name of the Maltster's out doc schema (`output.schema`): the default Maltster's. */
export const SURVEY = 'survey';

/** The most stale paths a survey names, as a stale map's record keeps. */
export const MOST_SURVEY_PATHS = 10;
export const MAX_SURVEY_PATH = 1_000;

/**
 * Why a survey's map is as it is: `new` where the base had none, or one that could not
 * be read, and `stale` where its manifests changed, which the Maltster writes; `fresh` and
 * `brewery`, which the engine writes when the survey needs no session.
 */
export const SurveyMap = z.enum(['new', 'stale', 'fresh', 'brewery']);
export type SurveyMap = z.infer<typeof SurveyMap>;

/** The out doc of a brewer whose schema is `survey`: the contract's, with why its map changed. */
export const SurveyOutDoc = outDocFrontmatter({
  map: SurveyMap.exactOptional(),
  stale: z.array(lineOf(MAX_SURVEY_PATH)).max(MOST_SURVEY_PATHS).exactOptional(),
}).superRefine((doc, ctx) => {
  if (doc.status !== 'done' || doc.map !== undefined) return;
  ctx.addIssue({ code: 'custom', message: 'A done survey says which map it left', path: ['map'] });
});

/** What a survey reported: its map, and the stale paths it refreshed. */
export interface SurveyReport {
  map: SurveyMap;
  stale: readonly string[];
}

/** The map of an attempt's `output` when a survey wrote it and was done; else undefined. */
export const surveyOf = (output: unknown): SurveyReport | undefined => {
  const read = SurveyOutDoc.safeParse(output);
  if (!read.success || read.data.status !== 'done' || read.data.map === undefined) return undefined;
  return { map: read.data.map, stale: read.data.stale ?? [] };
};

/** The name of Brett's out doc schema (`output.schema`): the default Brett's. */
export const MUTANTS = 'mutants';

/** The most mutants one out doc proposes, and the longest file, line and description of one. */
export const MOST_MUTANTS = 5;
export const MAX_MUTANT_FILE = 1_000;
export const MAX_MUTANT_LINE = 2_000;
export const MAX_MUTANT_DESCRIPTION = 1_000;
export const MOST_MUTANT_TESTS = 10;

/**
 * One mutant as Brett proposes it: the line at HEAD it replaces, by its number and its whole text,
 * the one line that replaces it (empty to delete it), the bug it plants, and the test files that
 * should catch it, as paths from the repository root, none when no test does.
 */
export const MutantEdit = z.strictObject({
  file: lineOf(MAX_MUTANT_FILE),
  line: z.int().positive(),
  original: lineOf(MAX_MUTANT_LINE),
  replacement: z.string().max(MAX_MUTANT_LINE),
  description: lineOf(MAX_MUTANT_DESCRIPTION),
  tests: z.array(lineOf(MAX_MUTANT_FILE)).max(MOST_MUTANT_TESTS),
});
export type MutantEdit = z.infer<typeof MutantEdit>;

/**
 * The out doc of a brewer whose schema is `mutants`: the contract's, with the mutants it proposes.
 * A done with none is valid: there was nothing worth mutating, which its body says.
 */
export const MutantsOutDoc = outDocFrontmatter({
  mutants: z.array(MutantEdit).max(MOST_MUTANTS).default([]),
});

/**
 * What a measuring check step succeeds with: the contract's, with the report of the measuring the
 * pull request shows.
 */
export const MeasurementOutDoc = outDocFrontmatter({ measurement: NonEmpty });

/** The measurement report of an attempt's `output` when a measuring step wrote it; else undefined. */
export const measurementOf = (output: unknown): string | undefined => {
  const read = MeasurementOutDoc.safeParse(output);
  return read.success && read.data.status === 'done' ? read.data.measurement : undefined;
};

/** The mutants of an attempt's `output` when Brett wrote it and was done; else undefined. */
export const mutantsOf = (output: unknown): readonly MutantEdit[] | undefined => {
  const read = MutantsOutDoc.safeParse(output);
  return read.success && read.data.status === 'done' ? read.data.mutants : undefined;
};

/** The name of the Lab tech's out doc schema (`output.schema`): the default Lab tech's. */
export const LAB_TECH = 'labTech';

/** The most claims a walk-through lists, and the longest claim, note and file path of one. */
export const MOST_CLAIMS = 20;
export const MAX_CLAIM = 300;
export const MAX_PROOF_PATH = 300;
/** The longest a walk-through's video runs, in seconds. */
export const MOST_VIDEO_SECONDS = 60;

/**
 * Whether `file`, a path the Lab tech names, stays inside its walk-through's folder: relative, with
 * no `.` or `..` part, no backslash, no drive and no control character. A path is model text that
 * reaches the proof branch.
 */
export const insideProofFolder = (file: string): boolean =>
  !/^[A-Za-z]:|[\\\p{Cc}]/u.test(file) &&
  file.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

const ProofPath = lineOf(MAX_PROOF_PATH).refine(insideProofFolder, {
  message: "Must stay inside the walk-through's folder: no parent, no absolute or drive path",
});

/** What the Lab tech saw of one claim of the change's description. */
const LabTechClaim = z
  .strictObject({
    claim: lineOf(MAX_CLAIM),
    verdict: z.enum(['seen', 'not-seen']),
    before: ProofPath.optional(),
    after: ProofPath.optional(),
    note: lineOf(MAX_CLAIM).optional(),
  })
  .superRefine((claim, ctx) => {
    if (claim.verdict === 'seen' && claim.after === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'A claim that is seen shows the head: it names its after file',
        path: ['after'],
      });
    }
  });
type LabTechClaim = z.infer<typeof LabTechClaim>;

/** What a Lab tech reported: model text, untrusted. */
export interface LabTechReport {
  mode: 'browser' | 'text';
  claims: readonly LabTechClaim[];
  video?: { file: string; seconds: number };
}

/**
 * The out doc of a brewer whose schema is `labTech`: the contract's, with how the walk-through ran,
 * its claims and, for a browser, one video. A done one has a mode and at least one claim.
 */
export const LabTechOutDoc = outDocFrontmatter({
  mode: z.enum(['browser', 'text']).exactOptional(),
  claims: z.array(LabTechClaim).max(MOST_CLAIMS).exactOptional(),
  video: z
    .strictObject({ file: ProofPath, seconds: z.number().gt(0).max(MOST_VIDEO_SECONDS) })
    .exactOptional(),
}).superRefine((doc, ctx) => {
  if (doc.status !== 'done') return;
  if (doc.mode === undefined) {
    ctx.addIssue({ code: 'custom', message: 'A done Lab tech says its mode', path: ['mode'] });
  }
  if (doc.claims === undefined || doc.claims.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'A done Lab tech lists a claim', path: ['claims'] });
  }
  if (doc.mode === 'text' && doc.video !== undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'Only a browser walk-through has a video',
      path: ['video'],
    });
  }
});

/** The report of an attempt's `output` when a Lab tech wrote it and was done; else undefined. */
export const labTechOf = (output: unknown): LabTechReport | undefined => {
  const read = LabTechOutDoc.safeParse(output);
  // A done doc that lacks a mode or claims never parses, so the two last tests only narrow the type.
  if (
    !read.success ||
    read.data.status !== 'done' ||
    read.data.mode === undefined ||
    read.data.claims === undefined
  ) {
    return undefined;
  }
  const { mode, claims, video } = read.data;
  return { mode, claims, ...(video === undefined ? {} : { video }) };
};
