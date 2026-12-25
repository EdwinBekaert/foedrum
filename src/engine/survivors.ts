// Brett's confirmed survivors as the status comment, the pull request and the merge brief list
// them, and as a blocking Brett step's findings: each on one line, with its edit as a
// one-line diff, and a count of the other verdicts.

import { keptName } from '../checks/gravity.ts';
import { MAX_MUTANT_TEXT, type MutantRecord, type MutantVerdict } from '../schemas/events.ts';
import type { TastingFinding } from '../schemas/out-doc.ts';
import type { Attempt } from './fold.ts';
import type { DismissedSurvivor } from './mutant-rounds.ts';
import { counted } from './receipt.ts';

/** The mutants the tests let survive, in the order the mutants ran in. */
export const survivorsOf = (mutants: readonly MutantRecord[] = []): MutantRecord[] =>
  mutants.filter(({ verdict }) => verdict.kind === 'survived');

/**
 * What is said of an attempt whose survivors the batch only recorded, so it reads as no failure;
 * none of another attempt.
 */
export const notedSurvivors = (
  attempt: Extract<Attempt, { phase: 'finished' }>,
): string | undefined =>
  attempt.survivorsNoted
    ? `went on, noted ${counted(survivorsOf(attempt.mutants).length, 'survivor')}`
    : undefined;

/** A mutant's place and edit, as its record holds them. */
type MutantEdit = Pick<MutantRecord, 'file' | 'line' | 'original' | 'replacement'>;

/**
 * What makes two records one mutant: the file and the edit, whatever line it moved to. A record
 * with no edit is told apart by its line.
 */
export const editOf = <M extends MutantEdit>({ file, line, original, replacement }: M): string =>
  JSON.stringify([file, original ?? line, replacement]);

/**
 * The mutants no test covers, in Brett's order: they never ran, so they are no survivors
 * and block nothing, and the reports list them beside the survivors.
 */
export const notCoveredOf = (mutants: readonly MutantRecord[] = []): MutantRecord[] =>
  mutants.filter(({ verdict }) => verdict.kind === 'notCovered');

export type { SurvivorAnswer } from '../schemas/events.ts';

/** The most unjudged mutants of a Brett step the status comment and the merge brief name. */
const MOST_UNJUDGED = 10;

/**
 * The mutants left unjudged, each as `not judged: file:line original → replacement: why`, at most
 * `MOST_UNJUDGED` and then a count of the rest: they never block, but a reader sees each.
 */
export const unjudgedTexts = (mutants: readonly MutantRecord[] = [], told: Told): string[] =>
  mutantTexts(
    mutants.flatMap((mutant) =>
      mutant.verdict.kind === 'notJudged' ? [{ mutant, why: mutant.verdict.why }] : [],
    ),
    'not judged: ',
    told,
  );

/**
 * Each of `all` as `<start>file:line original → replacement: why`, at most `MOST_UNJUDGED` and then
 * a count of the rest, which ends as `start` does without its colon.
 */
const mutantTexts = (
  all: readonly { mutant: MutantEdit; why: string }[],
  start: string,
  told: Told,
): string[] => {
  const shown = all.slice(0, MOST_UNJUDGED).map(({ mutant, why }) => {
    const edit =
      mutant.original === undefined
        ? ''
        : ` ${told(mutant.original)} → ${told(mutant.replacement ?? '')}`;
    return `${start}${told(mutant.file)}:${mutant.line}${edit}: ${told(why)}`;
  });
  const more = all.length - shown.length;
  return more > 0 ? [...shown, `and ${more} more ${start.slice(0, -2)}`] : shown;
};

/** How the reason of a mutant a Gauger's round dismissed as equivalent starts, as the mutant step records it. */
export const DISMISSED_AS_EQUIVALENT = 'dismissed as equivalent: ';

/**
 * The mutants a round dismissed as equivalent, each as `dismissed as equivalent: file:line original
 * → replacement: why`, at most `MOST_UNJUDGED` and then a count of the rest: red takes the reason on
 * trust, so a reader sees each. A mutant with no edit is named by its place and reason alone. The
 * `dismissed` survivors come from the dismissals themselves, which a later attempt that proposes
 * other mutants records nowhere; one the attempt records again is named once.
 */
export const dismissedTexts = (
  mutants: readonly MutantRecord[] = [],
  told: Told,
  dismissed: readonly DismissedSurvivor[] = [],
): string[] => {
  const recorded = mutants.flatMap((mutant) =>
    mutant.verdict.kind === 'invalid' && mutant.verdict.reason.startsWith(DISMISSED_AS_EQUIVALENT)
      ? [{ mutant, why: mutant.verdict.reason.slice(DISMISSED_AS_EQUIVALENT.length) }]
      : [],
  );
  // A record keeps the reason as keptName cuts it, so a dismissal's is compared in that form.
  const recordedWhy = (why: string): string => {
    const kept = keptName(`${DISMISSED_AS_EQUIVALENT}${why}`, MAX_MUTANT_TEXT);
    return kept.startsWith(DISMISSED_AS_EQUIVALENT)
      ? kept.slice(DISMISSED_AS_EQUIVALENT.length)
      : kept;
  };
  const all = [
    ...dismissed.map((mutant) => ({ mutant, why: recordedWhy(mutant.why) })),
    ...recorded,
  ];
  const key = ({ mutant, why }: (typeof all)[number]) =>
    JSON.stringify([mutant.file, mutant.line, mutant.original, mutant.replacement, why]);
  return mutantTexts(
    all.filter((each, at) => all.findIndex((other) => key(other) === key(each)) === at),
    DISMISSED_AS_EQUIVALENT,
    told,
  );
};

/** What the engine adds to a Brett step's summary before the test files Brett named that no run used. */
export const LEFT_OUT_SAYS = ' Test files Brett named that no run used: ';

/**
 * The sentence naming the test files Brett named that no run used, as the engine wrote
 * it at the end of the step's summary; none when the output has no summary or it holds no such
 * sentence. The last one counts, as the engine appends its own after Brett's text.
 */
export const leftOutOf = (output: unknown): string | undefined => {
  if (typeof output !== 'object' || output === null || !('summary' in output)) return undefined;
  const { summary } = output;
  if (typeof summary !== 'string') return undefined;
  const at = summary.lastIndexOf(LEFT_OUT_SAYS);
  return at < 0 ? undefined : summary.slice(at).trim();
};

type Told = (text: string) => string;

/** A survivor's edit as a one-line diff, and the bug it plants; an older record carries no edit. */
const plantedText = (
  { original, replacement, description }: MutantRecord,
  told: Told = (text) => text,
): string =>
  [
    ...(original === undefined ? [] : [`- ${told(original)} / + ${told(replacement ?? '')}`]),
    told(description),
  ].join(': ');

/** How a verdict a later round kept is marked, with the round that decided it. */
export const keptText = (keptFrom: number): string => `kept from round ${keptFrom}`;

/**
 * A survivor where it is, its edit and the bug it plants, each text told by `told`; a kept one
 * with the round that decided it.
 */
export const survivorText = (survivor: MutantRecord, told: Told = (text) => text): string =>
  `${told(survivor.file)}:${survivor.line}: ${plantedText(survivor, told)}${
    survivor.keptFrom === undefined ? '' : ` (${keptText(survivor.keptFrom)})`
  }`;

const verdictWords: Readonly<Record<MutantVerdict['kind'], string>> = {
  survived: 'survived',
  killed: 'killed',
  timedOut: 'timed out',
  invalid: 'invalid',
  notJudged: 'not judged',
  notCovered: 'not covered',
};

/**
 * How many mutants there were, and had each verdict, those none had left out, and how many of
 * them a later round kept, by the round that decided each:
 * `3 mutants: 1 survived, 2 killed (2 kept from round 1)`.
 */
const mutantCounts = (mutants: readonly MutantRecord[]): string => {
  const counts = Object.entries(verdictWords).flatMap(([kind, words]) => {
    const count = mutants.filter(({ verdict }) => verdict.kind === kind).length;
    return count === 0 ? [] : [`${count} ${words}`];
  });
  const rounds = [...new Set(mutants.flatMap(({ keptFrom }) => keptFrom ?? []))].sort(
    (one, other) => one - other,
  );
  const kept = rounds.map(
    (round) => `${mutants.filter(({ keptFrom }) => keptFrom === round).length} ${keptText(round)}`,
  );
  const total = `${mutants.length} mutant${mutants.length === 1 ? '' : 's'}: ${counts.join(', ')}`;
  return kept.length === 0 ? total : `${total} (${kept.join(', ')})`;
};

/**
 * A step's mutants as report lines: each survivor with its edit, each mutant no test covers, then
 * the count by verdict; none for a step without mutants.
 */
export const mutantLines = (mutants: readonly MutantRecord[], told: Told): string[] =>
  mutants.length === 0
    ? []
    : [
        ...survivorsOf(mutants).map((survivor) => `survived: ${survivorText(survivor, told)}`),
        ...notCoveredOf(mutants).map((each) => `not covered: ${survivorText(each, told)}`),
        mutantCounts(mutants),
      ];

/**
 * A survivor as a blocking Brett step's finding: on a line the change added, so
 * introduced, and major, as a gap in the change's tests holds a blocking step up. No model is behind
 * it: the tests ran and the mutant lived, so its confidence is 1.
 */
export const survivorFinding = (survivor: MutantRecord): TastingFinding => ({
  file: survivor.file,
  line: survivor.line,
  severity: 'major',
  why: `the tests let a mutant survive: ${plantedText(survivor)}`,
  introduced: true,
  confidence: 1,
});
