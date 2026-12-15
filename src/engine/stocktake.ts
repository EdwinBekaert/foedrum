// The stocktake recipe's own rules (docs/design/recipes/defaults.md): what a Brewery issue's body
// orders, and the report of what the Stocktakers found and the sceptic left standing. Pure.

import type { IsCommit } from '../formats/secrets.ts';

/** What a `recipe:stocktake` issue's body orders, or the one line that stops the batch. */
export type StocktakeOrder =
  | {
      kind: 'order';
      /** The repository, as the Brewery lists it. */
      repo: string;
      /** The `diff/` lenses to run, in the recipe's order. */
      lenses: readonly string[];
    }
  | { kind: 'refused'; reason: string };

/**
 * The repository the first line of `body` names, as `owner/name`, which must be one of
 * `repositories`, and the lenses its `lenses:` line names; every lens of the recipe with none.
 */
export const readStocktakeOrder = (
  _body: string,
  _repositories: readonly string[],
): StocktakeOrder => {
  throw new Error('not implemented');
};

/** Where a driver reads a stocktake batch's order text from. */
export interface StocktakeSource {
  orderText(batchId: string): Promise<string>;
}

/** A finding of a Stocktaker's out doc, as the sceptic gave it back: with whether it is refuted and why. */
export interface ReportFinding {
  /** The `diff/` lens of the Stocktaker's step it was found through. */
  lens: string;
  file: string;
  line: number;
  severity: 'blocker' | 'major' | 'minor';
  what: string;
  example: string;
  confidence: number;
  refuted: boolean;
  reason: string;
}

/** A finding as a Stocktaker wrote it: where, how bad, what is wrong, an example and how sure. */
export type StockFinding = Omit<ReportFinding, 'lens' | 'refuted' | 'reason'>;

/** A finding as the sceptic gave it back: whole, with whether it is refuted and why. */
export type AnsweredFinding = StockFinding & Pick<ReportFinding, 'refuted' | 'reason'>;

/**
 * What the sceptic answered to each Stocktaker's findings, as the report's findings: each of the
 * Stocktakers' findings once, in their order, with the lens of its Stocktaker and the answer the
 * sceptic gave it. The sceptic's out doc names no lens, so an answer is matched to the finding it
 * repeats, in order, one answer to one finding.
 */
export const answeredFindings = (
  _stocktakers: readonly { lens: string; findings: readonly StockFinding[] }[],
  _answers: readonly AnsweredFinding[],
): ReportFinding[] => {
  throw new Error('not implemented');
};

export interface StocktakeReportInput {
  repo: string;
  /** The commit every step read, in full. */
  commit: string;
  lenses: readonly string[];
  findings: readonly ReportFinding[];
  isCommit: IsCommit;
}

/** What a stocktake leaves: the comment on the Brewery issue, and the findings file with its place. */
export interface StocktakeReport {
  comment: string;
  /** The folder of the Brewery's `foedrum/audits` branch the findings file is in. */
  folder: string;
  /** The path of the findings file in that branch. */
  findingsPath: string;
  /** The findings file: every finding, kept and refuted, each with its reason. */
  findingsText: string;
}

/** The report of a stocktake: kept findings ranked worst first, and every finding in the file. */
export const stocktakeReport = (_input: StocktakeReportInput): StocktakeReport => {
  throw new Error('not implemented');
};

/** What the report action writes, as the batch recorded it. */
export interface StocktakePlan {
  /** The Brewery issue the report is commented on. */
  issue: number;
  repo: string;
  commit: string;
  lenses: readonly string[];
  findings: readonly ReportFinding[];
}
