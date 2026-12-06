// Out-doc frontmatter: how a brewer reports its outcome (brewers-and-recipes §2, ADR 0005).

import { findSecrets } from '../formats/secrets.ts';
import { LensName, PathSafeId } from './ids.ts';
import { type DocResult, readDoc } from './read.ts';
import { NonEmpty, Question } from './step-outcome.ts';
import { z } from './zod.ts';

export const BlockerKind = z.enum(['findings', 'environment', 'divergence']);
export type BlockerKind = z.infer<typeof BlockerKind>;

/** The most dispositions an out doc lists, and the longest file and `why` of one (ADR 0191). */
export const MOST_DISPOSITIONS = 100;
export const MAX_DISPOSITION_FILE = 1_000;
export const MAX_DISPOSITION_WHY = 2_000;

/** The most lines a handover keeps, and the longest one (ADR 0340). */
export const MOST_HANDOVER_LINES = 3;
export const MAX_HANDOVER_LINE = 300;

const place = {
  // The step whose finding it is, when another step of the group found it; else the step whose
  // route brought the brewer back (ADR 0349).
  step: PathSafeId.exactOptional(),
  file: NonEmpty.max(MAX_DISPOSITION_FILE)
    .regex(/^[^\r\n]*$/, 'Must be one line')
    .exactOptional(),
  line: z.int().positive().exactOptional(),
};
const said = NonEmpty.max(MAX_DISPOSITION_WHY);

/**
 * What the brewer a findings route brought back did with one finding of its route input
 * (ADR 0191), of the step that found it (ADR 0349), at the finding's place as the Taster wrote it, or the change as a whole without a
 * file: fixed, or with a `why`, dismissed as not a defect or left as there before the change
 * (ADR 0094), a `why` that names the evidence a later round checks (ADR 0204). A failing check on
 * the pull request may also be `not-this-changes`, with the evidence in its `why` (ADR 0432).
 */
export const Disposition = z.discriminatedUnion('disposition', [
  z.strictObject({ ...place, disposition: z.literal('fixed'), why: said.exactOptional() }),
  z.strictObject({ ...place, disposition: z.literal('dismissed'), why: said }),
  z.strictObject({ ...place, disposition: z.literal('pre-existing'), why: said }),
  z.strictObject({ ...place, disposition: z.literal('not-this-changes'), why: said }),
]);
export type Disposition = z.infer<typeof Disposition>;

/** One line of any length. */
const OneLine = NonEmpty.regex(/^[^\r\n]*$/, 'Must be one line');

/** One line of at most `max` characters. */
export const lineOf = (max: number) => NonEmpty.max(max).regex(/^[^\r\n]*$/, 'Must be one line');

const shared = {
  summary: OneLine,
  assumptions: z.array(NonEmpty).default([]),
  // Optional, so an out doc without them reads as before; an older Foedrum cannot read one with
  // them (ADR 0191).
  dispositions: z.array(Disposition).max(MOST_DISPOSITIONS).exactOptional(),
  // What a brewer may write, and what the JSON Schema shows. `readOutDoc` takes it out before any
  // schema reads it (ADR 0340), so it fails no attempt, and no `output` holds it.
  handover: z.array(lineOf(MAX_HANDOVER_LINE)).max(MOST_HANDOVER_LINES).exactOptional(),
};

// `questions` only with needs_input and `blockerKind` only with blocked: strict objects reject them elsewhere.
const variants = [
  z.strictObject({ status: z.literal('done'), ...shared }),
  z.strictObject({
    status: z.literal('needs_input'),
    ...shared,
    questions: z.array(Question).min(1),
  }),
  z.strictObject({ status: z.literal('blocked'), ...shared, blockerKind: BlockerKind }),
  z.strictObject({ status: z.literal('failed'), ...shared }),
] as const;

const contractFields = new Set(variants.flatMap((variant) => Object.keys(variant.shape)));

/** The out-doc frontmatter with a brewer's own fields (for example a review verdict) added to every status. */
export const outDocFrontmatter = <Fields extends z.ZodRawShape>(fields: Fields) => {
  const replaced = Object.keys(fields).filter((key) => contractFields.has(key));
  if (replaced.length > 0) {
    throw new Error(`Brewer-specific fields cannot replace the out-doc contract: ${replaced}`);
  }
  return z.discriminatedUnion('status', [
    variants[0].extend(fields),
    variants[1].extend(fields),
    variants[2].extend(fields),
    variants[3].extend(fields),
  ]);
};

export const OutDocFrontmatter = z.discriminatedUnion('status', [...variants]);
export type OutDocFrontmatter = z.infer<typeof OutDocFrontmatter>;

/** A frontmatter, always an object, without its handover (ADR 0340). */
const withoutHandoverField = (data: unknown): unknown => {
  const { handover: _, ...rest } = z.record(z.string(), z.unknown()).parse(data);
  return rest;
};

/**
 * Reads an out doc; a syntax error or a frontmatter that breaks `schema` makes it invalid, with the
 * reason. Its handover is not read here: `handoverOf` reads that, and it never makes one invalid.
 */
export function readOutDoc<T>(text: string, schema: z.ZodType<T>): DocResult<T> {
  return readDoc(text, z.preprocess(withoutHandoverField, schema));
}

/** The name of a Taster's out doc schema (`output.schema`): what makes a brewer a Taster (ADR 0161). */
export const TASTING = 'tasting';

/** A Taster's verdict: `changes` holds a blocking step up (ADR 0161). */
export const Verdict = z.enum(['approve', 'changes']);

/**
 * One finding of a Taster (ADR 0161): where, how bad, and why; `introduced` is false for a defect
 * that was there before the change (ADR 0094). A finding about the change as a whole has no file.
 */
export const TastingFinding = z.strictObject({
  file: OneLine.optional(),
  line: z.int().positive().optional(),
  severity: z.enum(['blocker', 'major', 'minor']),
  why: NonEmpty,
  introduced: z.boolean(),
  // Optional, so a one-lens out doc reads as before; an older Foedrum cannot read a finding with
  // it (ADR 0220, as ADR 0191 records for dispositions).
  lens: LensName.optional(),
  // The engine's, never the Taster's: its file, or its line, does not exist at the head the
  // Taster reviewed (ADR 0421).
  missing: z.enum(['file', 'line']).optional(),
});
export type TastingFinding = z.infer<typeof TastingFinding>;

/** The most items a Taster's `riskLeft` lists, and the longest one (ADR 0214). */
export const MOST_RISKS_LEFT = 10;
export const MAX_RISK_LEFT = 300;

const SCANNED_PAST_LIMIT = 1_000;

/**
 * A `field` line within `max` characters (ADR 0337): as it is, or its start with a mark that says it
 * was cut. A finished run is not worth failing over it. It is read for a secret first, since a cut
 * can break one in two and hide the rest from `withoutSecrets`: what the cut keeps and room for a
 * match that runs past it, as the renderers read (ADR 0088), since an out doc may hold 1 MiB. No
 * commit is known here, so a full commit hash in that part of the line is left out too.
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
 * A Taster's out doc as the engine keeps it: the contract's, with its findings, a verdict when it is
 * done, and the risk its review leaves (ADR 0214), optional, so an out doc without it reads as
 * before. A finding may carry the engine's mark of a place that does not exist (ADR 0421).
 */
export const StoredTastingOutDoc = outDocFrontmatter({
  verdict: Verdict.optional(),
  findings: z.array(TastingFinding).default([]),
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
  // blocking step up (ADR 0161).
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

/** A Taster's out doc as it writes it: no finding carries the engine's mark (ADR 0421). */
export const TastingOutDoc = StoredTastingOutDoc.superRefine((doc, ctx) => {
  for (const [at, { missing }] of doc.findings.entries()) {
    if (missing === undefined) continue;
    ctx.addIssue({
      code: 'custom',
      message: "Is the engine's to set: leave it out",
      path: ['findings', at, 'missing'],
    });
  }
});

/**
 * The out doc of a Taster's step that reviews through `lenses` (ADR 0220): on a step of several
 * together, each finding names the lens it was found through, one of the step's; on a one-lens step,
 * a finding that names one names the step's, so no Taster labels its findings with lenses it was not
 * given.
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

/** The lens a finding was found through: its own, or else its step's (ADR 0220). */
export const lensOfFinding = (
  finding: TastingFinding,
  stepLens: string | undefined,
): string | undefined => finding.lens ?? stepLens;

/** A finding's lens before the rest of its line, when it names one (ADR 0220). */
export const lensFirst = ({ lens }: { lens?: string | undefined }): string =>
  lens === undefined ? '' : `${lens}, `;

/** What a Taster reported in the out doc of an attempt that succeeded. */
export interface TastingReport {
  verdict: z.infer<typeof Verdict>;
  findings: readonly TastingFinding[];
  /** The risk left after its review and what it could not verify (ADR 0214); none when empty. */
  riskLeft?: readonly string[];
}

/**
 * The verdict and findings of an attempt's `output` when a Taster wrote it (ADR 0161), with its
 * risk left when it wrote any (ADR 0214); undefined for any other brewer's out doc, and for a
 * check's success, which has none.
 */
export const tastingOf = (output: unknown): TastingReport | undefined => {
  const read = StoredTastingOutDoc.safeParse(output);
  if (!read.success || read.data.status !== 'done' || read.data.verdict === undefined) {
    return undefined;
  }
  const { verdict, findings, riskLeft = [] } = read.data;
  return { verdict, findings, ...(riskLeft.length === 0 ? {} : { riskLeft }) };
};

/** Where a finding or a disposition is: its file and line, or the change as a whole (ADR 0191). */
export const placeOf = ({
  file,
  line,
}: {
  file?: string | undefined;
  line?: number | undefined;
}) =>
  file === undefined ? 'the change as a whole' : `${file}${line === undefined ? '' : `:${line}`}`;

/** What a person reads after a finding's place when the engine found it missing (ADR 0421). */
export const missingNote = ({ missing }: { missing?: 'file' | 'line' | undefined }): string =>
  missing === undefined ? '' : ` (that ${missing} does not exist in the reviewed code)`;

/** Any out doc's dispositions, read leniently: none when it lists none, or none it can read. */
const Disposed = z.object({ dispositions: z.array(Disposition) });

/** The dispositions of any out doc's output that lists them (ADR 0191); none for one without. */
export const dispositionsOf = (output: unknown): Disposition[] => {
  const read = Disposed.safeParse(output);
  return read.success ? read.data.dispositions : [];
};

/**
 * The assumptions of an out doc that succeeded, beside whatever else it holds (a brewer's own
 * fields): what the status comment shows (ADR 0072).
 */
export const OutDocAssumptions = z.object({ assumptions: z.array(z.string()) });

/**
 * The name of the out doc schema of a brewer that writes the pull request's sections
 * (`output.schema`, ADR 0167): the default Cellarman's.
 */
export const PULL_REQUEST = 'pullRequest';

/** The longest How it works and See it, the most before/after rows, and their longest value. */
export const MAX_HOW_IT_WORKS = 10_000;
export const MAX_SEE_IT = 1_000;
export const MOST_BEFORE_AFTER = 20;
export const MAX_BEFORE_AFTER = 200;

/** One row of the pull request's before/after table (ADR 0167). */
const BeforeAfterRow = z.strictObject({
  case: lineOf(MAX_BEFORE_AFTER),
  before: lineOf(MAX_BEFORE_AFTER),
  after: lineOf(MAX_BEFORE_AFTER),
});
type BeforeAfterRow = z.infer<typeof BeforeAfterRow>;

/** The pull request's sections a brewer wrote (ADR 0167): model text, untrusted. */
export interface PullRequestSections {
  howItWorks?: string;
  seeIt?: string;
  beforeAfter: readonly BeforeAfterRow[];
}

/**
 * The out doc of a brewer whose schema is `pullRequest`: the contract's, with the sections. They
 * are optional, since a retry for a missing one would redo the whole run; the limits keep the body
 * within GitHub's without cutting its Markdown.
 */
export const PullRequestOutDoc = outDocFrontmatter({
  howItWorks: NonEmpty.max(MAX_HOW_IT_WORKS).optional(),
  seeIt: lineOf(MAX_SEE_IT).optional(),
  beforeAfter: z.array(BeforeAfterRow).max(MOST_BEFORE_AFTER).default([]),
});

/**
 * The sections of an attempt's `output` when a `pullRequest` brewer wrote any and was done;
 * undefined for any other out doc.
 */
export const pullRequestSectionsOf = (output: unknown): PullRequestSections | undefined => {
  const read = PullRequestOutDoc.safeParse(output);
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
 * The name of the out doc schema of a brewer that does an order which keeps what the code does
 * (`output.schema`, ADR 1510): the Finer's polish, in the dry-hop recipe.
 */
export const POLISHING = 'polishing';

/** The most changes and removed checks a polish lists, and the longest line of one. */
export const MOST_POLISHING_LINES = 100;
export const MAX_POLISHING_LINE = 1_000;

/** One change a polish made (ADR 1510): where, and what; `removed` when it deleted a test or a test file. */
const PolishingChange = z.strictObject({
  file: lineOf(MAX_POLISHING_LINE),
  line: z.int().positive().optional(),
  why: NonEmpty,
  removed: z.literal(true).optional(),
});

/** A check a polish took away, and the test that holds it now (ADR 1510). */
const RemovedCheck = z.strictObject({
  check: lineOf(MAX_POLISHING_LINE),
  heldBy: lineOf(MAX_POLISHING_LINE),
  why: NonEmpty.optional(),
});
export type RemovedCheck = z.infer<typeof RemovedCheck>;

/**
 * The out doc of a brewer whose schema is `polishing`: the contract's, with its changes and the
 * checks it took away. A `done` lists at least one change, and a done that deleted a test lists
 * every check it took away with the test that holds it now, which the test-design Taster reads
 * (ADR 1510).
 */
export const PolishingOutDoc = outDocFrontmatter({
  changes: z.array(PolishingChange).max(MOST_POLISHING_LINES).default([]),
  removed: z.array(RemovedCheck).max(MOST_POLISHING_LINES).default([]),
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
      message: 'A done polish that deleted a test lists each check it took away and its holder',
      path: ['removed'],
    });
  }
});

/**
 * The name of the out doc schema of a brewer that simplifies a batch's change (`output.schema`,
 * ADR 0166): the default Finer's fine.
 */
export const FINING = 'fining';

/** The most changes a Finer lists, the longest file of one, and the longest line of why it changed nothing. */
export const MOST_FINING_CHANGES = 50;
export const MAX_FINING_FILE = 1_000;
export const MAX_UNCHANGED = 1_000;

/** One change a Finer made (ADR 0166): where, and why; `line` when it is about one. */
const FiningChange = z.strictObject({
  file: lineOf(MAX_FINING_FILE),
  line: z.int().positive().optional(),
  why: NonEmpty,
});
export type FiningChange = z.infer<typeof FiningChange>;

/** What a Finer reported: its changes, or why there was nothing to simplify (ADR 0166). */
export interface FiningReport {
  changes: readonly FiningChange[];
  unchanged?: string;
}

/**
 * The out doc of a brewer whose schema is `fining`: the contract's, with its changes. A `done`
 * lists them, or says why there was nothing to simplify, never both: the engine reads which, to
 * take a done without a commit (ADR 0166).
 */
export const FiningOutDoc = outDocFrontmatter({
  changes: z.array(FiningChange).max(MOST_FINING_CHANGES).default([]),
  unchanged: lineOf(MAX_UNCHANGED).optional(),
}).superRefine((doc, ctx) => {
  if (doc.status !== 'done' || doc.changes.length > 0 !== (doc.unchanged !== undefined)) return;
  ctx.addIssue({
    code: 'custom',
    message: 'A done Finer gives exactly one of a non-empty changes or unchanged',
    path: ['unchanged'],
  });
});

/** The changes of an attempt's `output` when a Finer wrote it and was done; else undefined. */
export const finingOf = (output: unknown): FiningReport | undefined => {
  const read = FiningOutDoc.safeParse(output);
  if (!read.success || read.data.status !== 'done') return undefined;
  const { changes, unchanged } = read.data;
  return unchanged === undefined ? { changes } : { changes, unchanged };
};

/** The name of the Gauger's out doc schema (`output.schema`, ADR 0170): the default Gauger's. */
export const GAUGE = 'gauge';

/** The most names a Gauger gives in each list, and the longest name: the red proof's (ADR 0170). */
export const MOST_TESTS = 200;
export const MAX_TEST_NAME = 1_000;
const TestNames = z.array(lineOf(MAX_TEST_NAME)).max(MOST_TESTS).default([]);

/**
 * The out doc of a brewer whose schema is `gauge`: the contract's, with its new tests and its
 * regression tests, by the names the runner reports (ADR 0170).
 */
export const GaugeOutDoc = outDocFrontmatter({ tests: TestNames, regressionTests: TestNames });

/** The tests a Gauger named (ADR 0170), by the names the runner reports: model text, untrusted. */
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

/** The name of the Maltster's out doc schema (`output.schema`, ADR 0298): the default Maltster's. */
export const SURVEY = 'survey';

/** The most stale paths a survey names, as a stale map's record keeps (ADR 0282). */
export const MOST_SURVEY_PATHS = 10;
export const MAX_SURVEY_PATH = 1_000;

/**
 * Why a survey's map is as it is (ADR 0298): `new` where the base had none, or one that could not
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

/** The name of Brett's out doc schema (`output.schema`, ADR 0311): the default Brett's. */
export const MUTANTS = 'mutants';

/** The most mutants one out doc proposes, and the longest file, line and description of one (ADR 0311). */
export const MOST_MUTANTS = 5;
export const MAX_MUTANT_FILE = 1_000;
export const MAX_MUTANT_LINE = 2_000;
export const MAX_MUTANT_DESCRIPTION = 1_000;
export const MOST_MUTANT_TESTS = 10;

/**
 * One mutant as Brett proposes it (ADR 0034): the line at HEAD it replaces, by its number and
 * its whole text, the one line that replaces it (empty to delete it), the bug it plants, and the
 * test files that should catch it, as paths from the repository root, none when no test does
 * (ADR 0489).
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
 * A done with none is valid: there was nothing worth mutating, which its body says (ADR 0311).
 */
export const MutantsOutDoc = outDocFrontmatter({
  mutants: z.array(MutantEdit).max(MOST_MUTANTS).default([]),
});

/** The mutants of an attempt's `output` when Brett wrote it and was done; else undefined. */
export const mutantsOf = (output: unknown): readonly MutantEdit[] | undefined => {
  const read = MutantsOutDoc.safeParse(output);
  return read.success && read.data.status === 'done' ? read.data.mutants : undefined;
};
