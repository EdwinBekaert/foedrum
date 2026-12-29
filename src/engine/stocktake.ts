// A stocktake recipe's own rules (docs/design/recipes/defaults.md): what a Brewery issue's body
// orders, and the report of what the Stocktakers found and the sceptic left standing. Pure.

import { parseJson } from '../formats/json.ts';
import type { IsCommit } from '../formats/secrets.ts';
import { Repo } from '../schemas/ids.ts';
import { RefutationOutDoc, StocktakingOutDoc } from '../schemas/out-doc.ts';
import { isCommitSha, isShortCommit } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import type { AttemptRef } from './attempt-key.ts';
import { type Batch, latestAttempt, type State } from './fold.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWithin } from './plain-within.ts';
import { recipeVersion } from './recipes.ts';
import {
  type EarlierRecorded,
  FiledFinding,
  REFUTE_STEP,
  recordedStocktake,
  STOCKTAKE_RECIPE,
} from './stocktake-record.ts';
import { sameRepo } from './task-tree.ts';

/**
 * The Brewery's branch the findings files are committed to: two segments after `foedrum/`, since
 * the branch push refuses any other name (`FOEDRUM_BRANCH`, `src/workspace/branch-push-git.ts`).
 */
export const AUDITS_BRANCH = 'foedrum/audits/stocktake';

/**
 * How much of the commit the findings file names: the push's secret scan reads a full 40-character
 * sha as a key, and the Brewery's clone holds no commit of the repository read.
 */
export const shortCommit = (commit: string): string => commit.slice(0, 12);

const folderOf = (repo: string): string => repo.replace('/', '.');

/** Where the findings file of `repo` is on the audits branch: one path per repository, whatever the commit and the recipe. */
export const findingsPathOf = (repo: string): string => `${folderOf(repo)}/findings.json`;

/** The Stocktaker steps of the general stocktake recipe, in its order: those of a caller that gives none. */
const GENERAL_STEPS: readonly string[] = [
  'correctness',
  'security',
  'design-conformance',
  'test-design',
  'necessity',
  'cross-platform',
];

/** What a stocktake issue's body orders, or the one line that stops the batch. */
export type StocktakeOrder =
  | {
      kind: 'order';
      /** The repository, as the Brewery lists it. */
      repo: string;
      /** The ids of the Stocktaker steps to run, in the recipe's order. */
      lenses: readonly string[];
    }
  | { kind: 'refused'; reason: string };

const LENSES_LINE = /^lenses[ \t]*:(.*)$/i;

/** The longest text of the order that a reason shows. */
const LONGEST_SHOWN = 100;

/**
 * The repository the first line of `body` names, as `owner/name`, which must be one of
 * `repositories`, and which of the recipe's Stocktaker `steps` its `lenses:` line names; every one
 * with none. The body is text anyone who may open an issue wrote, so a reason shows none of it but a
 * repository name or a name of that line, on one line.
 */
export const readStocktakeOrder = (
  body: string,
  repositories: readonly string[],
  steps = GENERAL_STEPS,
): StocktakeOrder => {
  const [first = '', ...rest] = body.replace(/^\u{FEFF}/u, '').split(/\r\n|[\r\n]/);
  const named = first.trim();
  if (!Repo.safeParse(named).success) {
    return {
      kind: 'refused',
      reason: 'the first line of the order must name one repository of the Brewery as owner/name',
    };
  }
  const repo = repositories.find((each) => sameRepo(each, named));
  if (repo === undefined) {
    const reason = `the Brewery does not list the repository ${named.slice(0, LONGEST_SHOWN)}`;
    return { kind: 'refused', reason };
  }
  const line = rest
    .map((text) => LENSES_LINE.exec(text.trim())?.[1])
    .find((names) => names !== undefined);
  if (line === undefined) return { kind: 'order', repo, lenses: steps };
  const chosen = line.split(',').map((name) => name.trim().toLowerCase());
  const unknown = chosen.find((name) => !steps.includes(name));
  if (unknown !== undefined) {
    const reason = `the stocktake has no lens ${plainWithin(unknown, LONGEST_SHOWN)}`;
    return { kind: 'refused', reason };
  }
  return { kind: 'order', repo, lenses: steps.filter((step) => chosen.includes(step)) };
};

/** Where a driver reads a stocktake batch's order text from. */
export interface StocktakeSource {
  orderText(batchId: string): Promise<string>;
  /**
   * The text of the findings file the last stocktake of `repo` left on the audits branch, or
   * `undefined` when there is none or the shell has no clone of the Brewery to read it in.
   */
  earlierText(repo: string): Promise<string | undefined>;
}

/** A finding of a Stocktaker's out doc, as the sceptic gave it back: with whether it is refuted and why. */
export interface ReportFinding {
  /** The stocktake recipe that found it. */
  recipe: string;
  /** The id of the Stocktaker step that found it, which a later stocktake has recheck it. */
  step: string;
  /** The `diff/` lens of the Stocktaker's step it was found through. */
  lens: string;
  file: string;
  line: number;
  severity: 'blocker' | 'major' | 'minor';
  what: string;
  example: string;
  confidence: number;
  refuted: boolean;
  /**
   * Whether a later stocktake found the finding fixed, and the sceptic confirmed it: a
   * fixed finding leaves the comment and the findings the next stocktake rechecks.
   */
  fixed: boolean;
  reason: string;
  /**
   * The fact that would settle a finding the sceptic could neither refute nor confirm from the
   * source; the report then gives it no severity.
   */
  needsValidation?: string;
}

/** A finding as a Stocktaker wrote it: where, how bad, what is wrong, an example and how sure. */
export type StockFinding = Pick<
  ReportFinding,
  'file' | 'line' | 'severity' | 'what' | 'example' | 'confidence'
>;

/** A finding as the sceptic gave it back: whole, with what the sceptic says of it. */
export type AnsweredFinding = StockFinding &
  Pick<ReportFinding, 'refuted' | 'reason' | 'needsValidation'>;

/** Whether a finding is still open: neither the sceptic refuted it nor a recheck found it fixed. */
export const stands = ({ refuted, fixed }: ReportFinding): boolean => !refuted && !fixed;

/**
 * What a finding's line shows of its rank, and what it ends with: its severity, or, for one nobody
 * confirmed, no severity and the fact that would settle it, as `shown` makes it.
 */
export const rankOf = (
  { severity, needsValidation }: ReportFinding,
  shown: (text: string) => string,
): [rank: string, needs: string] =>
  needsValidation === undefined
    ? [severity, '']
    : ['needs validation', ` Needs: ${shown(needsValidation)}`];

const SEVERITIES = ['blocker', 'major', 'minor'];

/** The order of findings worst first: a blocker before a major before a minor, the surest first among those of a severity. */
export const worstFirst = (a: ReportFinding, b: ReportFinding): number =>
  SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || b.confidence - a.confidence;

/**
 * The last stocktake of a repository as its findings file left it: the commit it read,
 * as the file names it, and the findings that were still open.
 */
export interface EarlierStocktake {
  /** The commit, as the file names it: 12 hexadecimal characters, never a longer sha. */
  commit: string;
  /** The findings neither refuted nor fixed, in the file's order. */
  findings: ReportFinding[];
}

/**
 * The earlier stocktake of `repo` by `recipe` that the text of a findings file holds, or `undefined`
 * when the text is no findings file of this repository's, holds no header for the recipe, or names a
 * commit that is not 12 hexadecimal characters: the file is read from a branch anyone with write
 * access may have changed, and its commit goes to git.
 */
export const readEarlierFindings = (
  text: string,
  repo: string,
  recipe: string,
): EarlierStocktake | undefined => {
  const file = findingsFileOf(text, repo);
  if (file === undefined) return undefined;
  const header = RecipeHeader.safeParse(file.recipes[recipe]);
  const own = z
    .array(FiledFinding)
    .safeParse(file.findings.filter((finding) => finding.recipe === recipe));
  if (!header.success || !own.success) return undefined;
  return { commit: header.data.commit, findings: own.data.filter(stands) };
};

/**
 * The findings file to commit: the report's own, `own`, with the header and findings of every other
 * recipe as `held`, the file the branch holds, has them. A held file that is no findings file of
 * this repository's is replaced.
 */
export const sharedFindingsText = (own: string, held: string | undefined): string => {
  // The report's own text, so it parses.
  const mine = JSON.parse(own) as z.infer<typeof FindingsFile>;
  const file = findingsFileOf(held ?? '', mine.repo);
  if (file === undefined) return own;
  const others = file.findings.filter(({ recipe }) => !Object.hasOwn(mine.recipes, recipe));
  return fileTextOf({
    repo: mine.repo,
    recipes: { ...file.recipes, ...mine.recipes },
    findings: [...others, ...mine.findings],
  });
};

/**
 * The last stocktake of `repo` by `recipe` as a batch records it: what its findings file holds, with its commit
 * in full as `resolveCommit` gives it for the file's 12 characters, which reach it only after
 * `readEarlierFindings` checked them. `null` when there is nothing to recheck: no file, a file that
 * is not this repository's findings, a commit the clone does not hold, or any failure of the
 * reads. A stocktake that cannot recheck takes stock in full. `ran` is told the steps that file
 * says ran.
 */
export const earlierStocktake = async (
  source: StocktakeSource,
  repo: string,
  resolveCommit: (prefix: string) => Promise<string | undefined>,
  recipe: string,
  ran: (steps: readonly string[]) => void = () => {},
): Promise<EarlierRecorded | null> => {
  try {
    const text = (await source.earlierText(repo)) ?? '';
    const read = readEarlierFindings(text, repo, recipe);
    if (read === undefined) return null;
    ran(RanHeader.parse(findingsFileOf(text, repo)?.recipes[recipe]).lenses);
    const commit = await resolveCommit(read.commit);
    return commit !== undefined && isCommitSha(commit) ? { commit, findings: read.findings } : null;
  } catch {
    return null;
  }
};

/**
 * The findings file as read back: each recipe's header and findings stay as written until the recipe
 * itself reads its own.
 */
const FindingsFile = z.object({
  repo: z.string(),
  recipes: z.record(z.string(), z.unknown()),
  findings: z.array(z.looseObject({ recipe: z.string() })),
});

/** `text` read as a findings file, or `undefined` when it is none of `repo`'s. */
const findingsFileOf = (text: string, repo: string) => {
  const read = FindingsFile.safeParse(parseJson(text));
  return read.success && sameRepo(read.data.repo, repo) ? read.data : undefined;
};

/** A findings file as its text. */
const fileTextOf = (body: object): string => `${JSON.stringify(body, null, 2)}\n`;

/** What the file keeps of one recipe's last stocktake; the commit is the 12 characters it names. */
const RecipeHeader = z.object({
  commit: z.string().refine(isShortCommit, 'Must be 12 lowercase hex characters'),
});

/** The steps a recipe's header says ran; none where it names none, so that each reads in full. */
const RanHeader = z.object({ lenses: z.array(z.string()) }).catch({ lenses: [] });

const NOT_RECHECKED = 'no Stocktaker rechecked this finding';
const NOT_ANSWERED = 'the sceptic gave no answer to this finding';

/** `items` by their `id`, each id's items in the order given. */
const byId = <T extends { id: number }>(items: readonly T[]): Map<number, T[]> => {
  const grouped = new Map<number, T[]>();
  for (const item of items) {
    const same = grouped.get(item.id);
    if (same === undefined) grouped.set(item.id, [item]);
    else same.push(item);
  }
  return grouped;
};

/** What a Stocktaker found of one earlier finding when it rechecked it. */
export interface EarlierClaim {
  /** The finding's number among the earlier findings, from 1 in the order the input gives them. */
  id: number;
  /** `fixed`, or `standing`: it stands, at the file and line given. */
  state: 'fixed' | 'standing';
  file: string;
  line: number;
  reason: string;
}

/** What the sceptic answered to one earlier finding: whether it confirms the finding is fixed. */
export interface EarlierAnswer {
  id: number;
  fixed: boolean;
  reason: string;
  /** The fact still needed, when the sceptic can neither refute nor confirm the finding. */
  needsValidation?: string;
}

/**
 * The earlier findings as this stocktake leaves them, each once in the order it was given: a finding
 * is fixed only when a Stocktaker claims it and the sceptic confirms it; one a Stocktaker found
 * standing at another file and line keeps that place; any other stays open where it was. The
 * sceptic's answer on a claimed finding that stays open says whether it needs validation. A claim or
 * an answer that names no earlier finding changes nothing.
 */
export const recheckedFindings = (
  earlier: readonly ReportFinding[],
  claims: readonly EarlierClaim[],
  answers: readonly EarlierAnswer[],
): ReportFinding[] => {
  const claimed = byId(claims);
  const answered = byId(answers);
  return earlier.map((finding, at) => {
    const mine = claimed.get(at + 1) ?? [];
    const said = answered.get(at + 1) ?? [];
    const [answer] = said;
    const closed =
      mine.length > 0 &&
      mine.every(({ state }) => state === 'fixed') &&
      answer !== undefined &&
      said.every(({ fixed }) => fixed);
    if (closed) return { ...finding, fixed: true, reason: answer.reason };
    const standing = mine.find(({ state }) => state === 'standing');
    const open = {
      ...finding,
      file: standing?.file ?? finding.file,
      line: standing?.line ?? finding.line,
      reason: mine.length === 0 ? NOT_RECHECKED : (answer?.reason ?? NOT_ANSWERED),
    };
    if (mine.length === 0 || answer === undefined) return open;
    const { needsValidation: _earlier, ...settled } = open;
    const needs = answer.needsValidation;
    return needs === undefined ? settled : { ...settled, needsValidation: needs };
  });
};

/** What a finding repeats of itself: the text its answer is matched by. */
const repeated = ({ file, line, severity, what, example, confidence }: StockFinding): string =>
  JSON.stringify([file, line, severity, what, example, confidence]);

/**
 * What the sceptic answered to each Stocktaker's findings, as the report's findings: each of the
 * Stocktakers' findings once, in their order, with the step and lens of its Stocktaker and the answer
 * the sceptic gave it. The sceptic's out doc names no step, so an answer is matched to the finding it
 * repeats, in order, one answer to one finding. The sceptic is a model: a finding it left out or
 * changed stays, not refuted, and one it made up is dropped.
 */
export const answeredFindings = (
  stocktakers: readonly { step: string; lens: string; findings: readonly StockFinding[] }[],
  answers: readonly AnsweredFinding[],
): Omit<ReportFinding, 'recipe'>[] => {
  const waiting = new Map<string, AnsweredFinding[]>();
  for (const answer of answers) {
    const key = repeated(answer);
    waiting.set(key, [...(waiting.get(key) ?? []), answer]);
  }
  const taken = new Map<string, number>();
  return stocktakers.flatMap(({ step, lens, findings }) =>
    findings.map((finding) => {
      const key = repeated(finding);
      const at = taken.get(key) ?? 0;
      taken.set(key, at + 1);
      const answer = waiting.get(key)?.[at];
      const needs = answer?.needsValidation;
      return {
        ...finding,
        step,
        lens,
        refuted: answer?.refuted ?? false,
        fixed: false,
        reason: answer?.reason ?? NOT_ANSWERED,
        ...(needs === undefined ? {} : { needsValidation: needs }),
      };
    }),
  );
};

export interface StocktakeReportInput {
  /** The stocktake recipe whose header the findings file gets; the general one when not given. */
  recipe?: string;
  repo: string;
  /** The commit every step read, in full. */
  commit: string;
  /** The ids of the Stocktaker steps that ran. */
  lenses: readonly string[];
  findings: readonly ReportFinding[];
  isCommit: IsCommit;
}

/** What a stocktake leaves: the comment on the Brewery issue, and the findings file with its place. */
export interface StocktakeReport {
  comment: string;
  /** The folder of the Brewery's `foedrum/audits` branch the findings file is in: one per repository. */
  folder: string;
  /** The path of the findings file in that branch, the one the next stocktake of the repository reads. */
  findingsPath: string;
  /** The findings file: every finding, kept, refuted and fixed, each with its reason. */
  findingsText: string;
}

/** What GitHub takes of a comment, in characters. */
const COMMENT_LIMIT = 65_536;

/** What the action adds to the comment after the report: the marker of its effect key. */
const MARKER_ROOM = 256;

/** What the line that names the findings left out takes. */
const FOOTER_ROOM = 512;

/** The longest text of one field of a finding that the comment shows. */
const FIELD_LIMIT = 600;

/** One kept finding as a line of the comment; a field that looks like a secret is a fixed line. */
const entryOf = (finding: ReportFinding, number: number, isCommit: IsCommit): string => {
  const { step, file, line, what, example, confidence } = finding;
  const shown = (text: string): string =>
    plainWithin(withoutSecrets(text, '', isCommit), FIELD_LIMIT);
  const who = `${shown(step)}, confidence ${confidence}`;
  const [rank, needs] = rankOf(finding, shown);
  return `${number}. **${rank}** ${shown(file)}:${line} (${who}): ${shown(what)} Example: ${shown(example)}${needs}`;
};

/**
 * A finding as the findings file holds it: each text a model wrote is a fixed line when it looks
 * like a secret, as written or as JSON writes it (a line break becomes a backslash and a letter,
 * which can join the run after it), since the push's scan of the commit reads the file and knows no
 * commit of the repository the stocktake read.
 */
const filed = (finding: ReportFinding): ReportFinding => {
  const left = (text: string): string => withoutSecrets(text, '', () => false);
  const clean = (text: string): string => {
    const asWritten = left(text);
    if (asWritten !== text) return asWritten;
    const escaped = JSON.stringify(text).slice(1, -1);
    const asEscaped = left(escaped);
    return asEscaped === escaped ? text : asEscaped;
  };
  const { file, what, example, reason, needsValidation } = finding;
  return {
    ...finding,
    file: clean(file),
    what: clean(what),
    example: clean(example),
    reason: clean(reason),
    ...(needsValidation === undefined ? {} : { needsValidation: clean(needsValidation) }),
  };
};

/**
 * The report of a stocktake: the kept findings ranked worst first, a blocker before a major before a
 * minor and the surest first among those of a severity, for the comment on the Brewery issue; and
 * every finding, kept, refuted and fixed, in the findings file, in the folder of the repository,
 * which the next stocktake of it reads back. The findings are a model's text: the comment shows each
 * as one line of plain text, with a fixed line for a field that looks like a secret, and never more
 * than GitHub takes, the rest being in the file. Where the findings file is not written (`written`
 * false: the shell gives no clone of the Brewery), the comment says so and names neither the file
 * nor its branch.
 */
export const stocktakeReport = (input: StocktakeReportInput, written = true): StocktakeReport => {
  const { recipe = STOCKTAKE_RECIPE, repo, commit, lenses, findings, isCommit } = input;
  const short = shortCommit(commit);
  const findingsPath = findingsPathOf(repo);
  const kept = findings.filter(stands).sort(worstFirst);
  const fixed = findings.filter((finding) => finding.fixed).length;
  const tally = `${findings.length - kept.length - fixed} refuted by the sceptic, ${fixed} found fixed`;
  const says =
    findings.length === 0
      ? 'No findings were made: no Stocktaker gave one.'
      : kept.length === 0
        ? `No findings stand: ${tally}.`
        : `Findings that stand, worst first: ${kept.length}, and ${tally}.`;
  const where = written
    ? `Every finding, with the sceptic's reason, is in \`${findingsPath}\` on the branch \`${AUDITS_BRANCH}\`.`
    : 'The findings file is not written: the shell gives no clone of the Brewery.';
  const through = lenses.map((step) => `\`${step}\``).join(', ');
  const head = [
    `## Stocktake of \`${repo}\``,
    `Commit \`${commit}\`, through ${through === '' ? 'no lens: every hunter was skipped' : through}.`,
    `${says} ${where}`,
  ].join('\n\n');
  const room = COMMENT_LIMIT - MARKER_ROOM - FOOTER_ROOM;
  let comment = head;
  let shown = 0;
  for (const finding of kept) {
    const entry = entryOf(finding, shown + 1, isCommit);
    if (comment.length + entry.length + 2 > room) break;
    comment += `${shown === 0 ? '\n\n' : '\n'}${entry}`;
    shown++;
  }
  const more = kept.length - shown;
  if (more > 0) {
    const rest = written ? `are in \`${findingsPath}\`` : 'are left out';
    comment += `\n\n${more} more findings, the less severe, ${rest}.`;
  }
  const recipes = { [recipe]: { commit: short, lenses } };
  const body = { repo, recipes, findings: findings.map(filed) };
  return { comment, folder: folderOf(repo), findingsPath, findingsText: fileTextOf(body) };
};

/** What the report action writes, as the batch recorded it. */
export interface StocktakePlan {
  /** The Brewery issue the report is commented on. */
  issue: number;
  recipe: string;
  repo: string;
  commit: string;
  /** The ids of the Stocktaker steps that ran: those the order names, but the skipped ones. */
  lenses: readonly string[];
  findings: readonly ReportFinding[];
}

/** The out doc of `stepId` that succeeded last, as `schema` reads it, or why there is none. */
const outDocOf = <T>(batch: Batch, stepId: string, schema: z.ZodType<T>, who: string): T => {
  const step = batch.steps.get(stepId);
  const latest = step === undefined ? undefined : latestAttempt(step);
  const read =
    latest?.phase === 'finished' && latest.outcome.kind === 'succeeded'
      ? schema.safeParse(latest.outcome.output)
      : undefined;
  if (read?.success !== true) throw new Error(`${who} has no out doc`);
  return read.data;
};

/**
 * What the report says of the stocktake of `ref`'s batch: the findings of each Stocktaker that
 * ran, as the sceptic answered them. Throws, naming the step, when one of them has no out doc.
 */
export const stocktakePlan = (state: State, ref: AttemptRef): StocktakePlan => {
  const batch = state.batches.get(ref.batchId);
  const recorded = recordedStocktake(state, ref.batchId);
  const chosen = batch?.recipe?.name;
  if (batch === undefined || chosen === undefined || recorded === undefined) {
    throw new Error(`the batch ${ref.batchId} recorded no stocktake`);
  }
  // Without its version, so the next stocktake of the recipe finds these however it was labelled.
  const { name: recipe } = recipeVersion(chosen);
  const stocktakers = recorded.steps.map(({ step, lens }) => ({
    step,
    lens,
    ...outDocOf(batch, step, StocktakingOutDoc, `the Stocktaker of ${step}`),
  }));
  const sceptic = outDocOf(batch, REFUTE_STEP, RefutationOutDoc, "the stocktake's sceptic");
  const { repo, commit, earlier } = recorded;
  const lenses = recorded.steps
    .map(({ step }) => step)
    .filter((step) => batch.skipped?.has(step) !== true);
  // A Stocktaker rechecks its own step's findings alone, so its claim on another's counts for nothing.
  const claims = stocktakers.flatMap(({ step, earlier: claimed = [] }) =>
    claimed.filter(({ id }) => earlier?.findings[id - 1]?.step === step),
  );
  // The earlier findings come first, each once, settled by what the Stocktakers and the sceptic said.
  const findings = [
    ...recheckedFindings(earlier?.findings ?? [], claims, sceptic.earlier ?? []),
    ...answeredFindings(stocktakers, sceptic.findings).map((finding) => ({ recipe, ...finding })),
  ];
  return { issue: batch.issue, recipe, repo, commit, lenses, findings };
};
