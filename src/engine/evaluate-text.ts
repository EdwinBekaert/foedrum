// Evaluating the text of a mixed change (ADR 1896): a batch whose change holds text a model reads
// and also code stops before its pull request and asks whether to evaluate that text, and whether
// the order waits for the result. On `evaluate` the text goes off the batch's branch and into an
// issue of the recipe split-batch, which is claimed before any other waiting issue.

import type { Question } from '../schemas/step-outcome.ts';
import type { CommandLog } from './command-log.ts';
import type { BreweryIssue, SubIssues } from './sub-issues.ts';

/** One text file of the batch's change: as the base has it, and as the batch changed it. */
export interface TextChange {
  path: string;
  /** The text at the base; undefined for a file the batch added. */
  old: string | undefined;
  new: string;
}

/** The issue that asks for the evaluation of a change to text. */
export interface Evaluation {
  title: string;
  body: string;
  labels: string[];
}

/** An answer to a question the stop asked, as the batch's step records it. */
export interface StopAnswer {
  q: string;
  answer: string;
}

/** What the openPullRequest action does about a change, given what a person answered so far. */
export type EvaluateStep =
  /** No mixed change, or the person said `no`: the pull request goes on as it always did. */
  | { kind: 'proceed' }
  /** A mixed change nobody answered for: the batch stops with these two questions. */
  | { kind: 'ask'; questions: Question[] }
  /** The person said `evaluate`: the text files go to an issue of their own. */
  | { kind: 'evaluate'; wait: boolean; textFiles: string[] };

/** What the action hands to the Brewery when the answer is `evaluate`. */
export interface EvaluationRequest {
  batchId: string;
  /** The changed text files, as git writes them. */
  textFiles: readonly string[];
  /** Whether the person said the order waits for the result. */
  wait: boolean;
}

/** What the openPullRequest action needs of the Brewery to evaluate the text of a mixed change. */
export interface EvaluationHost {
  /** Takes the text off the batch's branch and opens the evaluation issue; its number. */
  run(request: EvaluationRequest, signal?: AbortSignal): Promise<{ issue: number }>;
  /** Whether the evaluation issue `issue` is still open. */
  open(issue: number, signal?: AbortSignal): Promise<boolean>;
}

/** What `evaluateText` acts on. Every call stops when `signal` aborts. */
export interface EvaluateDeps {
  issues: SubIssues;
  /** Commits the files back as the base has them (a file the base lacks is removed). */
  restore(paths: readonly string[], signal?: AbortSignal): Promise<void>;
  /** The log the rank "finish first" of the evaluation issue is written to, as a person's rank is. */
  log: Pick<CommandLog, 'issue'>;
  now: () => Date;
}

/** What `evaluateText` is asked to do for one batch. */
export interface EvaluateInput {
  /** The Brewery issue of the order the batch brews. */
  original: number;
  /** The text the evaluation issue's body ends with, by which a repeat finds that issue. */
  marker: string;
  changes: readonly TextChange[];
  /** Whether the original is marked as blocked by the evaluation issue. */
  wait: boolean;
}

/**
 * What the action does for a change of `changed` files and the `answers` the person gave to the
 * questions of the same files, or none.
 */
export const evaluateStep = (
  _changed: readonly string[],
  _answers: readonly StopAnswer[] | undefined,
): EvaluateStep => {
  throw new Error('not implemented');
};

/** The issue that asks to change each file into its new text, evaluate it and make it better. */
export const evaluationOf = (_changes: readonly TextChange[], _original: number): Evaluation => {
  throw new Error('not implemented');
};

/**
 * Opens the evaluation issue (once, found again by its marker), puts the files back as the base
 * has them, ranks the issue "finish first" in the log, and with `wait` marks the original as
 * blocked by it.
 */
export const evaluateText = async (
  _deps: EvaluateDeps,
  _input: EvaluateInput,
  _signal?: AbortSignal,
): Promise<{ issue: BreweryIssue }> => {
  throw new Error('not implemented');
};

/** Whether the original still waits: the evaluation issue is among its blockers and open. */
export const evaluationHolds = (
  _blockers: readonly { number: number; state: 'open' | 'closed' }[],
  _evaluation: number,
): boolean => {
  throw new Error('not implemented');
};
