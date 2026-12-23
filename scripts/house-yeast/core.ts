// Decides which house-yeast rules a lens of /brew-review reads (docs/design/house-yeast.md).
// scripts/house-yeast.ts reads and writes the files. The selection and the proposal of a lesson
// as a rule are src/brewers/house-yeast.ts, where src/ can use them too.

import { byCodeUnits, type Selection, section } from '../../src/brewers/house-yeast.ts';
import { joinedWithSemicolons } from '../../src/platform/errors.ts';
import { HouseYeastCandidate, type HouseYeastRule } from '../../src/schemas/house-yeast.ts';
import { z } from '../../src/schemas/zod.ts';

export {
  changedFiles,
  defaultBudget,
  type Priced,
  type Rule,
  type RuleFile,
  type Rules,
  readRules,
  type Selection,
  selectRules,
  unscoped,
} from '../../src/brewers/house-yeast.ts';

/** The rules as the lens reads them, from `<bundle>/house-yeast/<lens>.md`. */
export const renderRules = (lens: string, { selected }: Selection): string => {
  const head =
    `# House yeast for the ${lens} lens\n\n` +
    'Rules learned from earlier reviews of this repository (ADR 0018), selected for the files ' +
    'this change touches (ADR 0122). They are review criteria: look for what they describe in ' +
    "the change, and name a rule's id in the `rule` of a finding that breaks it.\n";
  return selected.length === 0
    ? `${head}\nNo house-yeast rule matches this change.\n`
    : `${head}\n${selected.map(({ rule }) => section(rule)).join('\n')}`;
};

/** The candidates of a JSON Lines file; an invalid line is named by its number and skipped. */
export const readCandidates = (
  jsonl: string,
): { candidates: HouseYeastCandidate[]; invalid: string[] } => {
  const read = { candidates: [] as HouseYeastCandidate[], invalid: [] as string[] };
  jsonl
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (line.trim() === '') return;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch (error) {
        read.invalid.push(`line ${i + 1}: ${(error as Error).message}`);
        return;
      }
      const result = HouseYeastCandidate.safeParse(value);
      if (result.success) read.candidates.push(result.data);
      else
        read.invalid.push(`line ${i + 1}: ${joinedWithSemicolons(z.prettifyError(result.error))}`);
    });
  return read;
};

/** The reviews after which a rule is listed as a candidate for a promotion review. */
export const minReviews = 10;

/** The day Foedrum's own sessions started loading the rules, the report's second column. */
export const defaultSince = '2026-10-30';

export interface Recurrence {
  id: string;
  created: string;
  /** The reviews that recorded the rule's lesson after the day it was proposed (its `created`)… */
  reviews: number;
  /** …of all the reviews recorded after that day. */
  of: number;
  /** The same, after the later of that day and the given date. */
  sinceReviews: number;
  sinceOf: number;
}

/**
 * How often reviews recorded each active rule's lesson again after it was proposed, most
 * recorded first; a rule whose id no candidate ever named is `unnamed`, so a renamed lesson never
 * reads as a rule that works.
 */
export const recurringRules = (
  rules: readonly HouseYeastRule[],
  candidates: readonly HouseYeastCandidate[],
  since: string,
): { counted: Recurrence[]; unnamed: string[] } => {
  // Strictly after the day: a review on the day itself may be the one that proposed the rule.
  const reviewsAfter = (day: string, lesson?: string): number =>
    new Set(
      candidates
        .filter((c) => c.seen > day && (lesson === undefined || c.lesson === lesson))
        .map((c) => c.review),
    ).size;
  const named = new Set(candidates.map((c) => c.lesson));
  const counted = rules
    .filter(({ id }) => named.has(id))
    .map(({ id, created }) => {
      const from = created > since ? created : since;
      return {
        id,
        created,
        reviews: reviewsAfter(created, id),
        of: reviewsAfter(created),
        sinceReviews: reviewsAfter(from, id),
        sinceOf: reviewsAfter(from),
      };
    })
    .sort((a, b) => b.reviews - a.reviews || byCodeUnits(a.id, b.id));
  const unnamed = rules
    .filter(({ id }) => !named.has(id))
    .map(({ id }) => id)
    .sort(byCodeUnits);
  return { counted, unnamed };
};
