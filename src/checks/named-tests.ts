// The tests a Gauger named that a run's reports hold under no name. A name says less than a
// report's place, so this judges no step: it only says so. Pure. The rules are
// docs/design/checks/red-proof.md's.

import type { TestReport } from '../formats/test-report.ts';
import type { DiffFile } from '../formats/unified-diff.ts';
import { MOST_FAILING_TESTS, type UnreportedTests } from '../schemas/events.ts';
import type { GaugeReport } from '../schemas/out-doc.ts';
import { keptName } from './gravity.ts';

const oneLine = (name: string): string => name.replace(/\s+/g, ' ').trim();

/** Whether `char` carries on a word, so a name beside it is only part of that word. */
const inWord = (char: string | undefined): boolean =>
  char !== undefined && /[\p{L}\p{N}_]/u.test(char);

/**
 * The most characters one reading compares, about a second's work: a name that repeats inside a
 * report's name is tried at each place, and a brewer writes both.
 */
const MOST_COMPARED = 2 ** 28;

/** What trying a place costs beside the characters it compares, which a short name makes few. */
const TRY_COST = 64;

/** Whether `text` ends with `part` as whole words: a name a brewer wrote with its suite or path. */
const endsWhole = (text: string, part: string): boolean =>
  text.endsWith(part) && !inWord(text[text.length - part.length - 1]);

/**
 * The names of `named` that `reports` hold under no name of theirs, whatever its result, as whole
 * words. Undefined past `MOST_COMPARED`: then it says nothing, as of a report it could not read.
 */
export function unreportedNames(
  named: GaugeReport,
  reports: readonly TestReport[],
): readonly string[] | undefined {
  const held = reports
    .flatMap(({ tests }) => tests.map(({ name }) => oneLine(name)))
    .filter(Boolean);
  const exact = new Set(held);
  let compared = 0;
  /** Whether `text` holds `part` as whole words: after a suite or a class, before a case's values. */
  const holdsWhole = (text: string, part: string): boolean => {
    compared += text.length;
    for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) {
      compared += part.length + TRY_COST;
      if (compared > MOST_COMPARED) return false;
      if (!inWord(text[at - 1]) && !inWord(text[at + part.length])) return true;
    }
    return false;
  };
  const missing: string[] = [];
  for (const name of [...named.tests, ...named.regressionTests]) {
    const line = oneLine(name);
    if (line === '' || exact.has(line)) continue;
    if (!held.some((each) => holdsWhole(each, line) || endsWhole(line, each))) missing.push(name);
    if (compared > MOST_COMPARED) return undefined;
  }
  return missing;
}

/**
 * The names of `named` that a line `diff` added to a file in `ran` holds: the tests a run of those
 * files can report.
 */
export function namedInFiles(
  named: GaugeReport,
  diff: readonly DiffFile[],
  ran: ReadonlySet<string>,
  foldCase: boolean,
): string[] {
  const lines = diff.flatMap(({ newPath, added }) =>
    newPath !== undefined && ran.has(foldCase ? newPath.toLowerCase() : newPath) ? added : [],
  );
  return [...named.tests, ...named.regressionTests].filter((name) =>
    lines.some((line) => line.includes(oneLine(name))),
  );
}

/** `names`, which a brewer wrote, as a step's record keeps them: as a failing test's name is kept. */
export function unreportedRecord(names: readonly string[]): UnreportedTests {
  const kept = [...new Set(names.map((name) => keptName(name)))];
  const tests = kept.slice(0, MOST_FAILING_TESTS);
  return { tests, more: kept.length - tests.length };
}
