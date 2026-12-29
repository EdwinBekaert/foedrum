// The message of a verdict on a pull request: one comment through the ledger per verdict,
// `[batch, "verdict.<n>"]`, once its head is checked: who found it ready, what was reviewed, and
// what the recorded reviews of that head show (docs/design/humans/github.md). Every text in it was
// read for secrets as it was recorded.

import { flatLine } from '../formats/input-text.ts';
import type { RepositoryVisibilities } from '../github/repository-visibility.ts';
import { pullRequestOf } from '../schemas/events.ts';
import type { ReviewDone } from '../schemas/review.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { commentId, markedComment } from './claim-effects.ts';
import { cutForComment } from './comment-revisions.ts';
import { code } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import { type Fix, pushedFixes } from './fixes.ts';
import type { Batch, Verdict } from './fold.ts';
import { standingWaits } from './merge-after.ts';
import type { MergeBriefHost } from './merge-brief-post.ts';
import { plainWithin, withoutClosingKeywords } from './plain-within.ts';
import type { Recipes } from './recipes.ts';
import { finishedReviews, leftProblems, undecidedProblems } from './review-follow-up.ts';
import { checkedHead, verdictOn } from './review-verdict.ts';
import { type Repositories, recipesFor } from './shelf.ts';
import { mayName } from './sibling-pull-requests.ts';
import { shortSha } from './status-comment.ts';

/** The most unread files and commands a message names, and the longest of one. */
const MOST_UNREAD = 30;
const MOST_RUN = 20;
const LONGEST = 200;
/** The most problems left, or without an outcome, that a message names. */
const MOST_PROBLEMS = 20;
/** What stands for a text that names a repository the pull request may not name. */
const NOT_NAMEABLE = '[left out: it names a repository this pull request may not name]';
/** The longest what a person says was reviewed or left out is shown. */
export const LONGEST_SAID = 2_000;

/** Whether a message may hold `text`, by the repositories it names. */
type May = (text: string) => boolean;

/** `text` in a code span, on one line and cut: GitHub acts on nothing in one. */
const span = (text: string): string => {
  const line = flatLine(text).replaceAll('`', "'");
  return code(line.length > LONGEST ? `${line.slice(0, LONGEST)}…` : line);
};

/** The first `most` of `shown` in one line, and how many more of `total`. */
const listed = (shown: readonly string[], most: number, total: number): string => {
  const first = shown.slice(0, most);
  const more = total - first.length;
  return [...first, ...(more > 0 ? [`and ${more} more`] : [])].join(', ');
};

/** The reviews of `head` of `url` that ended with a record, in the order asked. */
const reviewsDone = (
  batch: Batch,
  url: string,
  head: string,
): (ReviewDone & { named: boolean; since: string | undefined })[] =>
  finishedReviews(batch, url)
    .filter((review) => review.head === head)
    .map((review) => ({ ...review.end, named: review.files !== undefined, since: review.since }));

/** The commands `reviews` ran by their events, once each. */
const commandsRun = (reviews: readonly ReviewDone[]): string[] => [
  ...new Set(
    reviews.flatMap(({ runs, rules }) => [
      ...runs.flatMap(({ command, notShown }) => (notShown ? [] : [command])),
      ...rules.flatMap(({ main, mainNotShown, branch, branchNotShown }) => [
        ...(mainNotShown ? [] : [main]),
        ...(branchNotShown ? [] : [branch]),
      ]),
    ]),
  ),
];

/** What the recorded reviews of a head show: how many changed files were read, and what was run. */
const shownLines = (reviews: ReturnType<typeof reviewsDone>, may: May): string[] => {
  const latest = reviews.at(-1);
  if (latest === undefined) {
    return [
      '- No review of this head is recorded, so no changed file is shown as read, and nothing was run.',
    ];
  }
  const read = new Set(reviews.flatMap((review) => review.read));
  const total = latest.changed.length + (latest.more ?? 0);
  const count = latest.changed.filter((path) => read.has(path)).length;
  const unread = latest.changed.filter((path) => !read.has(path));
  // Why a file was not read, as the latest review that says so has it.
  const why = new Map(
    reviews.flatMap(({ files }) =>
      files.flatMap((file) => (file.why === undefined ? [] : [[file.path, file.why] as const])),
    ),
  );
  const named = unread.filter((path) => may(`${path} ${why.get(path) ?? ''}`));
  const unreadShown = named.map((path) => {
    const said = why.get(path);
    return said === undefined ? span(path) : `${span(path)} (${plainWithin(said, LONGEST)})`;
  });
  const ran = commandsRun(reviews);
  const commands = ran.filter(may).map(span);
  const { since } = latest;
  // A follow-up's changed files are those changed since the commit it starts from.
  const files = since === undefined ? 'changed files' : 'files changed since then';
  return [
    ...(since === undefined
      ? []
      : [
          `- The last review was a follow-up from ${code(shortSha(since))}: the rest of the change was not read again.`,
        ]),
    `- ${count} of ${total} ${files} read.${reviews.every((review) => review.named) ? ' The reviews were of named files only.' : ''}`,
    ran.length === 0 ? '- Nothing was run.' : `- Ran: ${listed(commands, MOST_RUN, ran.length)}`,
    ...(total === count ? [] : [`- Not read: ${listed(unreadShown, MOST_UNREAD, total - count)}`]),
  ];
};

/** A section that names `problems` of the reviews, each with why it was left when it was. */
const problemLines = (
  title: string,
  problems: readonly { number: number; what: string; why?: string }[],
  may: May,
): string[] => {
  const line = (text: string) => plainWithin(withoutClosingKeywords(text), LONGEST);
  const named = problems.slice(0, MOST_PROBLEMS).map(({ number, what, why }) => {
    if (!may(`${what} ${why ?? ''}`)) {
      return `- Problem ${number}: ${NOT_NAMEABLE}`;
    }
    const because = why === undefined ? '' : `, left because: ${line(why)}`;
    return `- Problem ${number}: ${line(what)}${because}`;
  });
  const more = problems.length - named.length;
  if (more > 0) named.push(`- and ${more} more`);
  return named.length === 0 ? [] : ['', `**${title}**`, ...named];
};

/**
 * The message of `verdict`, on the pull request of `batch` it was given on; `fixed` are the small
 * fixes pushed on it.
 */
export const verdictText = (
  batch: Batch,
  verdict: Verdict,
  may: May,
  fixed: readonly Pick<Fix, 'order' | 'brewer'>[] = [],
): string => {
  const said = (text: string): string =>
    may(text) ? plainWithin(withoutClosingKeywords(text), LONGEST_SAID) : NOT_NAMEABLE;
  const { pullRequest, head, name, reviewed, leftOut } = verdict;
  return cutForComment(
    [
      `${said(name)}: ready to merge`,
      '',
      `Reviewed: ${said(reviewed)}`,
      ...(leftOut === undefined ? [] : [`Not reviewed: ${said(leftOut)}`]),
      ...fixed.map(({ order, brewer }) => `Fixed: ${said(order)}, by ${said(brewer)}`),
      '',
      `**What the recorded reviews of ${code(shortSha(head))} show**`,
      ...shownLines(reviewsDone(batch, pullRequest, head), may),
      // Of every head's reviews: neither holds the pull request back, so the message says them.
      ...problemLines('Problems that were left', leftProblems(batch, pullRequest), may),
      ...problemLines('Problems without an outcome', undecidedProblems(batch, pullRequest), may),
    ].join('\n'),
  );
};

export interface VerdictEffectsOptions {
  host: Pick<MergeBriefHost, 'find' | 'create'>;
  recipes: Recipes;
  repositories?: Repositories | undefined;
  /** Who can read each of `named`, read as a message is written. */
  visibility: RepositoryVisibilities;
  /** The Brewery's repositories, `owner/name`, which a message names only where `mayName` does. */
  named: readonly string[];
}

/** A message that is due: its batch and verdict, and where it goes. */
interface DueVerdict {
  batch: Batch;
  verdict: Verdict;
  fixed: Fix[];
  repo: string;
  number: number;
}

/**
 * The message of each verdict that stands, for the driver: due once its head is checked, found
 * among the Brewery's own comments by its marker, else posted.
 */
export const verdictEffects = (options: VerdictEffectsOptions): DriverEffects => {
  const { host, recipes, visibility, named } = options;
  // The message behind each key `due` gave; the driver asks `due` before it applies a key.
  const dues = new Map<string, DueVerdict>();
  const dueFor = (key: string): DueVerdict => {
    const due = dues.get(key);
    if (due === undefined) throw new Error(`No verdict ${key} is due`);
    return due;
  };
  const target: EffectTarget = {
    find: async (key, signal) => {
      const { repo, number } = dueFor(key);
      const found = await host.find(repo, number, markedComment('', key, '\n'), signal);
      return found === undefined ? undefined : { result: { comment: commentId(found.id) } };
    },
    apply: async (key, signal) => {
      const { batch, verdict, fixed, repo, number } = dueFor(key);
      await visibility.read(signal);
      const own = repo.toLowerCase();
      const may: May = (text) =>
        named.every(
          (other) =>
            other.toLowerCase() === own ||
            !text.toLowerCase().includes(other.toLowerCase()) ||
            mayName(visibility.of, repo, other),
        );
      const body = markedComment(verdictText(batch, verdict, may, fixed), key);
      return { comment: commentId(await host.create(repo, number, body, signal)) };
    },
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch?.verdicts === undefined) return [];
      const bound = recipesFor(recipes, state, batchId, options.repositories);
      return batch.verdicts.flatMap((verdict, i): BatchEffectKey[] => {
        const key = { batchId, effect: `verdict.${i + 1}` };
        const encoded = effectKey.encode(key);
        const { pullRequest, head } = verdict;
        const waits =
          !state.effects.has(encoded) &&
          batch.pullRequestEnds?.[pullRequest] === undefined &&
          // It says ready to merge, which a pull request that waits for another is not.
          standingWaits(batch, pullRequest).length === 0 &&
          verdictOn(batch, pullRequest, head) === verdict &&
          checkedHead(state, batch, pullRequest, bound) === head;
        if (!waits) return [];
        const fixed = pushedFixes(state, batchId).filter((fix) => fix.pullRequest === pullRequest);
        dues.set(encoded, { batch, verdict, fixed, ...pullRequestOf(pullRequest) });
        return [key];
      });
    },
    target,
  };
};
