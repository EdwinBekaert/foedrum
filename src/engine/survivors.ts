// Brett's confirmed survivors as the status comment, the pull request and the merge brief list
// them, and as a blocking Brett step's findings (ADR 0319): each on one line, with its edit as a
// one-line diff, and a count of the other verdicts.

import type { MutantRecord, MutantVerdict } from '../schemas/events.ts';
import type { TastingFinding } from '../schemas/out-doc.ts';

/** The mutants the tests let survive, in Brett's order. */
export const survivorsOf = (mutants: readonly MutantRecord[] = []): MutantRecord[] =>
  mutants.filter(({ verdict }) => verdict.kind === 'survived');

/**
 * The mutants no test covers, in Brett's order (ADR 0489): they never ran, so they are no survivors
 * and block nothing, and the reports list them beside the survivors.
 */
export const notCoveredOf = (mutants: readonly MutantRecord[] = []): MutantRecord[] =>
  mutants.filter(({ verdict }) => verdict.kind === 'notCovered');

/** The most unjudged mutants of a Brett step the status comment and the merge brief name (ADR 0531). */
export const MOST_UNJUDGED = 10;

/**
 * The mutants left unjudged, each as `not judged: file:line original → replacement: why`, at most
 * `MOST_UNJUDGED` and then a count of the rest (ADR 0531): they never block, but a reader sees each.
 * A record without its edit says its description in the edit's place.
 */
export const unjudgedTexts = (
  mutants: readonly MutantRecord[] = [],
  told: (text: string) => string,
): string[] => {
  const all = mutants.flatMap((mutant) =>
    mutant.verdict.kind === 'notJudged' ? [{ mutant, why: mutant.verdict.why }] : [],
  );
  const shown = all.slice(0, MOST_UNJUDGED).map(({ mutant, why }) => {
    const edit =
      mutant.original === undefined
        ? told(mutant.description)
        : `${told(mutant.original)} → ${told(mutant.replacement ?? '')}`;
    return `not judged: ${told(mutant.file)}:${mutant.line} ${edit}: ${told(why)}`;
  });
  const more = all.length - shown.length;
  return more > 0 ? [...shown, `and ${more} more not judged`] : shown;
};

/** What the engine adds to a Brett step's summary before the test files Brett named that no run used. */
export const LEFT_OUT_SAYS = ' Test files Brett named that no run used: ';

/**
 * The sentence naming the test files Brett named that no run used (ADR 0489), as the engine wrote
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

/** A survivor's edit as a one-line diff, and the bug it plants; a record from before ADR 0319 has no edit. */
const plantedText = (
  { original, replacement, description }: MutantRecord,
  told: Told = (text) => text,
): string =>
  [
    ...(original === undefined ? [] : [`- ${told(original)} / + ${told(replacement ?? '')}`]),
    told(description),
  ].join(': ');

/** How a verdict a later round kept is marked, with the round that decided it (ADR 0441). */
export const keptText = (keptFrom: number): string => `kept from round ${keptFrom}`;

/**
 * A survivor where it is, its edit and the bug it plants, each text told by `told`; a kept one
 * with the round that decided it (ADR 0441).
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
 * them a later round kept, by the round that decided each (ADR 0441):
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
 * A survivor as a blocking Brett step's finding (ADR 0319): on a line the change added, so
 * introduced, and major, as a gap in the change's tests holds a blocking step up.
 */
export const survivorFinding = (survivor: MutantRecord): TastingFinding => ({
  file: survivor.file,
  line: survivor.line,
  severity: 'major',
  why: `the tests let a mutant survive: ${plantedText(survivor)}`,
  introduced: true,
});
