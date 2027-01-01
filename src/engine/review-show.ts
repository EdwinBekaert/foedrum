// What `foedrum review <pull-request> --show` prints: the reviews of the head last asked about,
// and how that head merges with main and with the other open pull requests. Pure. A record's
// texts are a model's, so each stays on its line.

import { placeOf } from '../schemas/out-doc.ts';
import type { ReviewDone } from '../schemas/review.ts';
import {
  type Batch,
  baseChecksOn,
  type HeadReview,
  type ProblemOutcome,
  type State,
} from './fold.ts';
import { pairsWith } from './pull-request-pairs.ts';
import { outcomeOf } from './review-follow-up.ts';
import { presentHead } from './review-verdict.ts';
import { shortSha } from './status-comment.ts';
import { decider } from './typed-by.ts';

const line = (text: string): string => text.replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();

const section = (title: string, lines: readonly string[]): string[] =>
  lines.length === 0 ? [] : ['', `${title}:`, ...lines.map((each) => `- ${each}`)];

const marked = (command: string, notShown: boolean | undefined): string =>
  `${line(command)}${notShown ? ' (not shown)' : ''}`;

/** How sure the review is of a problem, and whether it ran its case; nothing of an older record. */
const scored = ({ confidence, checked, command, notShown }: ReviewDone['problems'][number]) => {
  if (confidence === undefined || checked === undefined) return '';
  const named = command === undefined ? '' : `: ${line(command)}`;
  const how =
    checked === 'read' ? 'read' : `${notShown ? 'said to be run, not shown' : 'run'}${named}`;
  return `; score ${confidence}, ${how}`;
};

const decided = (said: ProblemOutcome | undefined): string => {
  if (said === undefined) return '';
  const by = decider(said.by, said.via);
  const why = said.why === undefined ? '' : `: ${line(said.why)}`;
  return `; ${said.outcome === 'leave' ? 'left' : 'marked fix'} by ${by}${why}`;
};

type OutcomeOfProblem = (number: number) => ProblemOutcome | undefined;

const recordLines = (end: ReviewDone, outcome: OutcomeOfProblem): string[] => {
  const claimed = new Set(end.files.map(({ path }) => path));
  const files = [
    ...end.files.map(({ path, read, why, notShown }) => {
      const said = why === undefined ? '' : `: ${line(why)}`;
      if (!read) return `${line(path)}: not read${said}`;
      return `${line(path)}: read${notShown ? ', not shown' : ''}`;
    }),
    ...end.changed.filter((path) => !claimed.has(path)).map((path) => `${line(path)}: not read`),
    ...(end.more === undefined ? [] : [`and ${end.more} more changed files`]),
  ];
  const rules = end.rules.flatMap((each) => [
    `${line(each.rule)}, on main: ${marked(each.main, each.mainNotShown)}`,
    `${line(each.rule)}, on the branch: ${marked(each.branch, each.branchNotShown)}`,
  ]);
  const { ran } = end;
  return [
    ...(ran === undefined ? [] : [`Ran at model level ${ran.level}, effort ${ran.effort}`]),
    ...section('Earlier problems', [
      ...(end.answers ?? []).map(
        ({ number, answer, evidence }) => `Problem ${number}: ${answer} (${line(evidence)})`,
      ),
      ...(end.unanswered ?? []).map((number) => `Problem ${number}: not answered`),
    ]),
    ...section(
      'Items',
      end.items.map(({ item, found }) => `${line(item)}: ${line(found)}`),
    ),
    ...section('Files', files),
    ...section(
      'Ran',
      end.runs.map((run) => `${marked(run.command, run.notShown)}: ${line(run.result)}`),
    ),
    ...section(
      'Problems',
      end.problems.map((problem) => {
        const where = placeOf({ file: line(problem.path), line: problem.line });
        const said = `${line(problem.what)} (${line(problem.evidence)})`;
        return `Problem ${problem.number}, ${where}: ${said}${scored(problem)}${decided(outcome(problem.number))}`;
      }),
    ),
    ...section(
      'Not reviewed or not run',
      end.notDone.map(({ what, why }) => `${line(what)}: ${line(why)}`),
    ),
    ...(rules.length === 0 ? ['', 'No rule changed.'] : section('Rules', rules)),
  ];
};

const reviewedOf = ({ files, since, head }: HeadReview): string => {
  if (since !== undefined) {
    return `Follow-up review, from ${shortSha(since)} to ${shortSha(head)}: the rest of the change was not read again`;
  }
  return files === undefined
    ? 'Review of every changed file'
    : `Review of named files only: ${files.map(line).join(', ')}`;
};

const reviewLines = (review: HeadReview, outcome: OutcomeOfProblem): string[] => {
  const { started, end } = review;
  const of = reviewedOf(review);
  if (end === undefined) {
    return ['', of, started ? 'It runs.' : 'It waits for `foedrum serve` to start it.'];
  }
  if (end.kind === 'failed') return ['', of, `It failed: ${line(end.reason)}`];
  return ['', of, ...recordLines(end, outcome)];
};

const mergeLine = (conflicts: readonly string[] | undefined): string =>
  conflicts === undefined ? 'clean' : `conflicts in ${conflicts.map(line).join(', ')}`;

const mergeLines = (state: State, batch: Batch, url: string, head: string): string[] => {
  const main = baseChecksOn(batch, url, head).at(-1);
  const found =
    main === undefined || main.branchMoved !== undefined
      ? 'not checked'
      : `${mergeLine(main.conflicts)}${main.failed === undefined ? '' : ', but its checks fail'}`;
  return [
    '',
    `Merge with main: ${found}`,
    ...pairsWith(state, batch, url, head).map(
      ({ other, checked, conflicts }) =>
        `Merge with the open pull request ${other}: ${checked ? mergeLine(conflicts) : 'not checked'}`,
    ),
  ];
};

/** What the reviews of `url`, the pull request of `batch`, show; a line that none was asked. */
export const reviewShown = (state: State, batch: Batch, url: string): string => {
  const asked = (batch.headReviews ?? []).filter((review) => review.pullRequest === url);
  const head = asked.at(-1)?.head;
  if (head === undefined) return `No review of ${url} was asked for.\n`;
  return [
    `Reviews of ${url} at ${head}`,
    ...(presentHead(state, batch, url) === head
      ? []
      : ['The pull request has another head now: this counts for none of it.']),
    ...asked
      .filter((review) => review.head === head)
      .flatMap((review) => reviewLines(review, (number) => outcomeOf(batch, url, number))),
    ...mergeLines(state, batch, url, head),
    '',
  ].join('\n');
};
