// The record a review's session answered with, as the log keeps it: each file and command its
// events do not show is marked, and each text is read for secrets before it is cut and kept, since
// the state branch publishes the log. Pure.

import { shownBy } from '../brewers/claude/review.ts';
import type { IsCommit } from '../formats/secrets.ts';
import {
  MOST_REVIEW_FILES,
  MOST_REVIEW_LINES,
  type ReviewAnswer,
  type ReviewDone,
  type ReviewEnd,
  type ReviewRan,
} from '../schemas/review.ts';
import { withoutSecrets } from './out-doc-text.ts';
import type { ReviewResult } from './review-session.ts';

/** The longest one text of a record is. */
const MAX_RECORD_TEXT = 1_000;

/** `text` as the log keeps it: a fixed line when it looks like a secret, else cut. */
export const keptText = (text: string, isCommit: IsCommit): string => {
  // A secret that starts within the cut is known from far less than what is read here.
  const read = withoutSecrets(text.slice(0, 4 * MAX_RECORD_TEXT), '', isCommit);
  return read.length > MAX_RECORD_TEXT ? `${read.slice(0, MAX_RECORD_TEXT)}…` : read;
};

/** Each earlier problem asked about, as the session answered it, and those it left out. */
const answersTo = (
  asked: readonly number[],
  given: NonNullable<ReviewAnswer['answers']>,
  kept: (text: string) => string,
): Pick<ReviewDone, 'answers' | 'unanswered'> => {
  const found = asked.map((number) => ({
    number,
    said: given.find((each) => each.number === number),
  }));
  return {
    answers: found
      .flatMap(({ number, said }) =>
        said === undefined ? [] : [{ number, answer: said.answer, evidence: kept(said.evidence) }],
      )
      .slice(0, MOST_REVIEW_FILES),
    unanswered: found
      .flatMap(({ number, said }) => (said === undefined ? [number] : []))
      .slice(0, MOST_REVIEW_FILES),
  };
};

/**
 * How a review ended, as the log keeps it. `files`: those it was asked for, all without them.
 * `asked`: the numbers of the earlier problems a follow-up was given. `ran`: the level and effort
 * the session named.
 */
export const reviewEnd = (
  result: ReviewResult,
  files: readonly string[] | undefined,
  isCommit: IsCommit,
  asked?: readonly number[],
  ran?: ReviewRan,
): ReviewEnd => {
  const kept = (text: string) => keptText(text, isCommit);
  if (result.kind === 'failed') return { kind: 'failed', reason: kept(result.reason) };
  const { changed, record, stream } = result;
  const shown = shownBy(stream);
  const claimed = new Set(record.files.filter(({ read }) => read).map(({ path }) => path));
  const named = files === undefined ? undefined : new Set(files);
  const read = changed.filter(
    (path) => claimed.has(path) && shown.read.has(path) && named?.has(path) !== false,
  );
  const unless = <K extends string>(found: boolean, key: K) =>
    (found ? {} : { [key]: true }) as { [key in K]?: true };
  const more = changed.length - MOST_REVIEW_FILES;
  return {
    kind: 'done',
    changed: changed.slice(0, MOST_REVIEW_FILES).map(kept),
    ...(more > 0 ? { more } : {}),
    read: read.slice(0, MOST_REVIEW_FILES).map(kept),
    items: record.items
      .slice(0, MOST_REVIEW_LINES)
      .map(({ item, found }) => ({ item: kept(item), found: kept(found) })),
    files: record.files.slice(0, MOST_REVIEW_FILES).map(({ path, read: was, why }) => ({
      path: kept(path),
      read: was,
      ...(why === undefined ? {} : { why: kept(why) }),
      ...unless(!was || shown.read.has(path), 'notShown'),
    })),
    runs: record.runs.slice(0, MOST_REVIEW_LINES).map(({ command, result: said }) => ({
      command: kept(command),
      result: kept(said),
      ...unless(shown.ran.has(command.trim()), 'notShown'),
    })),
    problems: record.problems.slice(0, MOST_REVIEW_LINES).map(({ command, ...problem }) => ({
      ...problem,
      path: kept(problem.path),
      what: kept(problem.what),
      evidence: kept(problem.evidence),
      ...(command === undefined ? {} : { command: kept(command) }),
      ...unless(problem.checked === 'read' || shown.ran.has(command?.trim() ?? ''), 'notShown'),
    })),
    notDone: record.notDone
      .slice(0, MOST_REVIEW_LINES)
      .map(({ what, why }) => ({ what: kept(what), why: kept(why) })),
    rules: record.rules.slice(0, MOST_REVIEW_LINES).map(({ rule, main, branch }) => ({
      rule: kept(rule),
      main: kept(main),
      branch: kept(branch),
      ...unless(shown.ran.has(main.trim()), 'mainNotShown'),
      ...unless(shown.ran.has(branch.trim()), 'branchNotShown'),
    })),
    ...(asked === undefined ? {} : answersTo(asked, record.answers ?? [], kept)),
    ...(ran === undefined ? {} : { ran }),
  };
};
