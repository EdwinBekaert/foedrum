// Measuring a change to text a model reads, for the split-batch recipe: which of the
// changed files are text, which escaped cases and planted samples the change steers, how the old and
// the new text are measured on them, which cases the new text still misses, the report the pull
// request shows, and how the recipe's check step ends. The files the batch changed and the tasting
// comparison are injected, so nothing here starts a process. The set and the comparison:
// docs/design/evaluation.md.

import { posix } from 'node:path';
import type { Ending } from '../engine/decide.ts';
import { EVALUATION_RECIPE } from '../engine/roles.ts';
import { messageOf } from '../platform/errors.ts';
import type { Usage } from '../schemas/events.ts';
import type { KeptFinding } from '../schemas/out-doc.ts';
import { foundIn, isAt, type Key, ofRun } from './escaped-defects.ts';

/** Which text a case is measured with: the file as the base has it, or as the batch changed it. */
export type TextVersion = 'old' | 'new';

/** What a run of the tasting comparison recorded, as far as the measuring reads it. */
export interface TextRun {
  /** The name of the escaped case. */
  setup: string;
  run: number;
  attempts: readonly {
    /** The lenses its Taster tasted through. */
    lenses: readonly string[];
    findings: readonly Pick<KeptFinding, 'file' | 'line' | 'severity'>[];
    usage: Usage | undefined;
  }[];
}

/** One call of the tasting comparison: `runs` runs of each of `cases` with one version of the text. */
export interface TextComparisonCall {
  version: TextVersion;
  /** The names of the escaped cases, which are the records' setups. */
  cases: readonly string[];
  runs: number;
}

/** The tasting comparison: one record per case and run, its `setup` the case's name. */
export type TextComparison = (call: TextComparisonCall) => Promise<readonly TextRun[]>;

/** The defects found in each run of one version, all measured cases together. */
interface FoundPerRun {
  /** The defects found in run 1, 2, … of the version. */
  perRun: readonly number[];
  lowest: number;
  highest: number;
}

/** A change to text that was measured on the cases it steers. */
export interface MeasuredText {
  kind: 'measured';
  /** The measured cases, in the order of the keys, the samples after them. */
  cases: readonly string[];
  /** The cases with a defect that no run of the new text found. */
  missed: readonly string[];
  /** What each version's runs recorded, per case and run. */
  records: { old: readonly TextRun[]; new: readonly TextRun[] };
  /** The defects of the steered cases. */
  defects: number;
  old: FoundPerRun;
  new: FoundPerRun;
  /** Whether the new text found more in all the runs together than the old. */
  better: boolean;
  /** The measurement report the pull request shows. */
  report: string;
}

/** What measuring a change ends with. */
type TextMeasuring =
  | MeasuredText
  /** The change steers no case, or its runs left no defect to measure. */
  | { kind: 'skipped'; reason: string }
  /** The change touches a file that is not text a model reads: the batch stops before its pull request. */
  | { kind: 'stopped'; outside: readonly string[]; reason: string };

interface TextMeasureInput {
  /** The files the batch changed, as git writes them: relative to the root, with `/`. */
  changed: readonly string[];
  /** The key of every escaped case, by the case's name. */
  keys: Readonly<Record<string, Key>>;
  /** The key of each planted sample the change adds or names, measured whatever lens it names. */
  samples?: Readonly<Record<string, Key>>;
  /** How many runs of each case a version gets. */
  runs: number;
  /** The first measuring, when this is the round after the brewer tightened the text. */
  before?: MeasuredText;
}

/** The files whose text a model reads, by path in the repository. */
const TEXT_FILES = [
  /^defaults\/lenses\/.+\.md$/,
  /^defaults\/brewers\/[^/]+\.md$/,
  /^defaults\/recipes\/[^/]+\.jsonc$/,
  /^defaults\/models\.jsonc$/,
  /^\.foedrum\/house-yeast\/[^/]+\.md$/,
  /^\.claude\/(?:skills|rules)\/.+\.md$/,
];

/** A path as git writes it counts only when it is already normal: `a/../b` is no file of `a/`. */
export const isText = (file: string): boolean =>
  posix.normalize(file) === file && TEXT_FILES.some((pattern) => pattern.test(file));

/** Whether a change of text may hold the file: a text a model reads, or a planted sample's. */
export const isOfTextChange = (file: string): boolean =>
  isText(file) || (posix.normalize(file) === file && file.startsWith('tasting-room/lenses/'));

const LENS_FILE = /^defaults\/lenses\/(.+)\.md$/;

/** Whether the file is text split-batch can measure: only a lens has escaped cases. */
export const isMeasured = (file: string): boolean => isText(file) && LENS_FILE.test(file);

/** An escaped case with its key, in the keys' order. */
type Steered = readonly (readonly [name: string, key: Key])[];

/** The cases with a defect of a lens in `lenses`, and with any such lens every sample. */
const casesOf = (
  keys: TextMeasureInput['keys'],
  samples: TextMeasureInput['keys'],
  lenses: ReadonlySet<string>,
): Steered => {
  const steered = Object.entries(keys).filter(([, key]) =>
    key.defects.some(({ lens }) => lenses.has(lens)),
  );
  return Object.entries({
    ...Object.fromEntries(steered),
    ...(lenses.size === 0 ? {} : samples),
  });
};

/** The lenses the defects of `steered` name, each once. */
const lensesNamed = (steered: Steered): ReadonlySet<string> =>
  new Set(steered.flatMap(([, key]) => key.defects.map(({ lens }) => lens)));

/** The lenses some attempt of `records` tasted through. */
const lensesRead = (records: readonly TextRun[]): ReadonlySet<string> =>
  new Set(records.flatMap(({ attempts }) => attempts.flatMap(({ lenses }) => lenses)));

/** Whether a defect of `lens` is left out of the case `name`: no run of it read the lens. */
type LeftOut = (name: string, lens: string) => boolean;

/**
 * `steered` without the defects left out, which say nothing of their lens's text; nothing when no
 * changed lens (`lenses`) was read at all.
 */
const readBy = (
  steered: Steered,
  lenses: ReadonlySet<string>,
  unread: readonly string[],
  leftOut: LeftOut,
): Steered =>
  [...lenses].every((lens) => unread.includes(lens))
    ? []
    : steered
        .map(([name, key]): Steered[number] => [
          name,
          { ...key, defects: key.defects.filter(({ lens }) => !leftOut(name, lens)) },
        ])
        .filter(([, key]) => key.defects.length > 0);

/** The lines of the key's `noFinding` that a finding of `records` is on, each once, by its case. */
const unwantedIn = (records: readonly TextRun[], steered: Steered): string[] => {
  const places = steered.flatMap(([name, key]) => {
    const findings = records
      .filter(({ setup }) => setup === name)
      .flatMap(({ attempts }) => attempts)
      .flatMap((attempt) => attempt.findings);
    return (key.noFinding ?? []).flatMap((place) =>
      findings
        .filter((finding) => isAt(finding, place))
        // The key's file, never the Taster's text; one line, whatever the key holds.
        .map(({ line }) => `${place.file.replace(/\s+/g, ' ')}:${line}`),
    );
  });
  return [...new Set(places)];
};

/** What one version found in its runs of `steered`. */
const foundPerRun = (records: readonly TextRun[], steered: Steered, runs: number): FoundPerRun => {
  const perRun = Array.from({ length: runs }, (_, n) => {
    const record = ofRun(records, n + 1);
    return steered.reduce(
      (sum, [name, key]) => sum + foundIn(record.get(name)?.attempts ?? [], key).length,
      0,
    );
  });
  return { perRun, lowest: Math.min(...perRun), highest: Math.max(...perRun) };
};

/** The names of the cases with a defect that no run of `records` found. */
const missedIn = (records: readonly TextRun[], steered: Steered): string[] =>
  steered
    .filter(([name, key]) => {
      const attempts = records.filter(({ setup }) => setup === name).flatMap((r) => r.attempts);
      return foundIn(attempts, key).length < key.defects.length;
    })
    .map(([name]) => name);

/** The tokens of every attempt of `records`, the cost of one version's runs. */
const tokensIn = (records: readonly TextRun[]): number =>
  records
    .flatMap(({ attempts }) => attempts)
    .reduce(
      (sum, { usage }) =>
        usage === undefined
          ? sum
          : sum +
            usage.inputTokens +
            usage.outputTokens +
            usage.cacheReadTokens +
            usage.cacheWriteTokens,
      0,
    );

const versionLine = (
  version: TextVersion,
  found: FoundPerRun,
  records: readonly TextRun[],
  defects: number,
): string =>
  `${version}: found ${found.perRun.join(', ')} of ${defects} defects in runs 1 to ${found.perRun.length} (lowest ${found.lowest}, highest ${found.highest}; ${tokensIn(records).toLocaleString('en-US')} tokens)`;

/**
 * What the report says was not measured: the lenses no run read, then each other lens with the cases
 * whose own runs did not read it.
 */
const unreadLines = (steered: Steered, unread: readonly string[], leftOut: LeftOut): string[] => {
  const all =
    unread.length === 0
      ? []
      : [
          `Not measured: ${unread.join(', ')} was read in no run of the new text, so nothing is said of its text.`,
        ];
  const perCase = [...lensesNamed(steered)]
    .filter((lens) => !unread.includes(lens))
    .flatMap((lens) => {
      const cases = steered
        .filter(([name, key]) => key.defects.some((d) => d.lens === lens) && leftOut(name, lens))
        .map(([name]) => name);
      return cases.length === 0
        ? []
        : [
            `Not measured: ${lens} was read in no run of the new text of ${cases.join(', ')}, so its defects there are left out.`,
          ];
    });
  return [...all, ...perCase];
};

/** The measuring of `records` over `steered`, with its report. */
const measuredOf = (
  steered: Steered,
  records: MeasuredText['records'],
  runs: number,
  notMeasured: readonly string[],
): MeasuredText => {
  const cases = steered.map(([name]) => name);
  const defects = steered.reduce((sum, [, key]) => sum + key.defects.length, 0);
  const old = foundPerRun(records.old, steered, runs);
  const found = foundPerRun(records.new, steered, runs);
  const total = (each: FoundPerRun) => each.perRun.reduce((sum, n) => sum + n, 0);
  const better = total(found) > total(old);
  const missed = missedIn(records.new, steered);
  const report = [
    `Measured ${cases.join(', ')}: ${runs} runs of each, the findings blinded to the version.`,
    versionLine('old', old, records.old, defects),
    versionLine('new', found, records.new, defects),
    better
      ? ''
      : 'The new text is not better than the old: it found no more defects in all the runs together.',
    missed.length === 0
      ? ''
      : `No run of the new text found every defect of: ${missed.join(', ')}.`,
    ...(['old', 'new'] as const).map((version) => {
      const places = unwantedIn(records[version], steered);
      return places.length === 0
        ? ''
        : `${version}: findings on lines that must get none: ${places.join(', ')}.`;
    }),
    ...notMeasured,
  ]
    .filter((line) => line !== '')
    .join('\n');
  return { kind: 'measured', cases, missed, records, defects, old, new: found, better, report };
};

/**
 * Measures the change: stops on a file that is no text a model reads and no planted sample, skips
 * when no case is steered, and otherwise runs the old and the new text on the steered cases and
 * reports, leaving out of each case the defects of a lens no run of the new text of that case tasted
 * through. With `before`, only the cases it missed are measured again, with the new text, and the
 * cases it did not measure with both.
 */
export const measureText = async (
  { changed, keys, samples = {}, runs, before }: TextMeasureInput,
  compare: TextComparison,
): Promise<TextMeasuring> => {
  const outside = changed.filter((file) => !isOfTextChange(file));
  if (outside.length > 0) {
    return {
      kind: 'stopped',
      outside,
      reason: 'the batch changed files that are no text a model reads, so it is no batch of text',
    };
  }
  const lenses = new Set(changed.filter(isMeasured).map((file) => file.replace(LENS_FILE, '$1')));
  const steered = casesOf(keys, samples, lenses);
  if (steered.length === 0) {
    return { kind: 'skipped', reason: 'no cases: the changed text steers no escaped case' };
  }
  // The brewer's round may have edited another lens: the cases of one the first round did not
  // measure get both versions, and the others the new text only, where the first round missed them.
  const names = steered.map(([name]) => name);
  const added = names.filter((name) => !before?.cases.includes(name));
  const again =
    before === undefined
      ? names
      : names.filter((name) => before.missed.includes(name) || added.includes(name));
  const old = added.length === 0 ? [] : await compare({ version: 'old', cases: added, runs });
  const text = again.length === 0 ? [] : await compare({ version: 'new', cases: again, runs });
  const kept = (before?.records.new ?? []).filter(({ setup }) => !again.includes(setup));
  const keptOld = (before?.records.old ?? []).filter(({ setup }) => !added.includes(setup));
  const records = { old: [...keptOld, ...old], new: [...kept, ...text] };
  const ran = lensesRead(records.new);
  // A sample, or a case's other defect, may name a lens that no change touched and no Taster has.
  const named = lensesNamed(steered);
  // With no run at all there is nothing to say which lenses ran.
  const silent = records.new.length === 0;
  const unread = silent ? [] : [...new Set([...lenses, ...named])].filter((l) => !ran.has(l));
  const leftOut: LeftOut = (name, lens) =>
    !silent && !lensesRead(records.new.filter(({ setup }) => setup === name)).has(lens);
  const measured = readBy(steered, lenses, unread, leftOut);
  const notMeasured = unreadLines(steered, unread, leftOut);
  return measured.length === 0
    ? { kind: 'skipped', reason: notMeasured.join(' ') }
    : measuredOf(measured, records, runs, notMeasured);
};

interface TextMeasureDeps {
  /** The files the batch changed, as git writes them. */
  changed: () => Promise<readonly string[]>;
  /** The key of every escaped case, by the case's name. */
  keys: () => Promise<Readonly<Record<string, Key>>>;
  /** The key of each planted sample that the `changed` files add or name; none without it. */
  samples?: (changed: readonly string[]) => Promise<Readonly<Record<string, Key>>>;
  compare: TextComparison;
  /** How many runs of each case a version gets. */
  runs: number;
}

/** What one attempt of the measuring step ends with. */
export interface TextMeasureEnd {
  ending: Ending;
  /** What was measured, skipped or stopped; absent when the files or the comparison failed. */
  measuring?: TextMeasuring;
  /** The report the pull request shows (`StepReport.measurement`); absent when nothing was reported. */
  measurement?: string;
  /**
   * What the next attempt of the step starts from: a measuring that missed a case, or one that
   * passed with every case open again; absent for text with no cases, a stopped batch and an
   * attempt that read no result.
   */
  next?: MeasuredText;
}

/** The most files a stopped step names in its summary, which stays one bounded line. */
const MOST_NAMED = 5;
const MAX_NAME = 200;

/** The step's end for a batch that changed more than text: it has no route, so it stops the batch. */
const stoppedEnd = (outside: readonly string[], recipe: string): Ending => {
  const named = outside
    .slice(0, MOST_NAMED)
    .map((file) => file.replace(/\s+/g, ' ').slice(0, MAX_NAME))
    .join(', ');
  const more = outside.length - MOST_NAMED;
  return {
    kind: 'blocked',
    blockerKind: 'divergence',
    summary: `the batch changed ${outside.length} files that are no text a model reads, which the recipe ${recipe} is not for: ${named}${more > 0 ? ` and ${more} more` : ''}`,
  };
};

/**
 * One attempt of the measuring step. `before` is the measuring of the attempt before it, when the
 * brewer tightened the text after it.
 */
export const runTextMeasure = async (
  deps: TextMeasureDeps,
  {
    before,
    recipe = EVALUATION_RECIPE,
  }: { before?: MeasuredText; recipe?: string | undefined } = {},
): Promise<TextMeasureEnd> => {
  let measuring: TextMeasuring;
  try {
    const changed = await deps.changed();
    const keys = await deps.keys();
    const samples = (await deps.samples?.(changed)) ?? {};
    measuring = await measureText(
      { changed, keys, samples, runs: deps.runs, ...(before === undefined ? {} : { before }) },
      deps.compare,
    );
  } catch (error) {
    // The text is not at fault: the step is tried again, and the brewer is not asked to change it.
    return { ending: { kind: 'failed', retryable: true, reason: messageOf(error) } };
  }
  if (measuring.kind === 'stopped') {
    return { ending: stoppedEnd(measuring.outside, recipe), measuring };
  }
  // The first measuring that misses a case goes back to the brewer once; the second ends the step
  // as it is, for the pull request to say what was still missed.
  if (measuring.kind === 'measured' && measuring.missed.length > 0 && before === undefined) {
    const reason = `The new text found no defect of ${measuring.missed.join(', ')} in any of ${deps.runs} runs. Tighten the wording once; only those cases are measured again.`;
    return { ending: { kind: 'failed', retryable: false, reason }, measuring, next: measuring };
  }
  const measurement = measuring.kind === 'measured' ? measuring.report : measuring.reason;
  const summary =
    measuring.kind === 'measured' ? `measured ${measuring.cases.join(', ')}` : measuring.reason;
  const output = { status: 'done', summary, assumptions: [], measurement };
  const ended: TextMeasureEnd = { ending: { kind: 'succeeded', output }, measuring, measurement };
  // A Taster or the audit may send the batch back after a pass: every case is open again then.
  return measuring.kind === 'measured'
    ? { ...ended, next: { ...measuring, missed: measuring.cases } }
    : ended;
};
