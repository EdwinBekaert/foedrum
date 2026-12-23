// What a batch leaves to do on a target repository: each acceptance item left built in part or
// missing, and each capability a brewer reported missing. Each is an item of the batch's section in
// that repository's leftovers issue (docs/design/recipes/follow-on-issues.md).

import { flatLine } from '../brewers/input-text.ts';
import type { OrderRef } from '../schemas/events.ts';
import { type KeptFinding, lensFirst, placeOf } from '../schemas/out-doc.ts';
import type { IssueMarks } from './claim-effects.ts';
import { longest } from './comment-text.ts';
import type { Batch, Step } from './fold.ts';
import type { LaneLabelHost } from './lane-labels.ts';
import { lensRounds, roundFindings, withDispositions } from './lens-rounds.ts';
import { ranIn } from './ran-in.ts';
import { sameRepo } from './task-tree.ts';

/** The most follow-ons for the unmet items of one step, and for the capabilities of one batch. */
const MOST_ITEMS_PER_STEP = 10;
const MOST_CAPABILITIES = 10;

/** Where the issues open: the issues and labels of a repository. */
export interface FollowOnHost
  extends Pick<IssueMarks, 'findIssue' | 'openIssue'>,
    Pick<LaneLabelHost, 'createLabel'> {
  /** The number of the milestone of the issue; none when it has none, or a person deleted it. */
  milestone(repo: string, issue: number, signal?: AbortSignal): Promise<number | undefined>;
}

/**
 * The milestone an issue opening in `repo` for a batch of `order` takes: that of the target issue
 * the order came from. A milestone's number belongs to its repository, so an issue elsewhere takes
 * none.
 */
export const milestoneFor = async (
  host: Pick<FollowOnHost, 'milestone'>,
  order: OrderRef,
  repo: string,
  signal: AbortSignal | undefined,
): Promise<number | undefined> =>
  order.repo !== undefined && sameRepo(order.repo, repo)
    ? host.milestone(order.repo, order.issue, signal)
    : undefined;

/** What a batch left to do, and the step that said so. */
export interface FollowOn {
  /** The repository the attempt worked in. */
  repo: string;
  stepId: string;
  /** The Taster's `why` of an unmet item, or the capability reported missing. */
  asked: string;
  file?: string | undefined;
  line?: number | undefined;
  /** How an item of the order was judged; none for a capability. */
  unmet?: KeptFinding['unmet'];
  /** An unmet item's; a capability has none. */
  severity?: KeptFinding['severity'];
}

/**
 * What makes two rounds' findings one item: its place, or with none its words, on one line and cut
 * shorter than a blocked round records them, so both kinds of round read the same.
 */
const itemOf = (finding: KeptFinding): string =>
  JSON.stringify([
    lensFirst(finding),
    finding.file === undefined ? flatLine(finding.why).slice(0, longest) : placeOf(finding),
  ]);

/**
 * The unmet items of `step`. The latest round says what still stands, less what a disposition
 * fixed or dismissed. An item of an earlier round that no later one raised stands only when it was
 * left as pre-existing: otherwise the later review found it done.
 */
const unmetItems = (batch: Batch, step: Step): FollowOn[] => {
  const stepId = step.id;
  const rounds = lensRounds(batch, stepId);
  const raised = rounds.map(({ ran }) => roundFindings(ran).map(itemOf));
  return rounds
    .flatMap(({ ran, dispositions }, nth) => {
      const repo = ranIn(step, ran)?.worktree.repo;
      if (repo === undefined) return [];
      const latest = nth === rounds.length - 1;
      return withDispositions(roundFindings(ran), dispositions).flatMap(
        ({ finding, disposition }): FollowOn[] => {
          const { unmet, why, file, line, severity } = finding;
          if (unmet === undefined) return [];
          const left = disposition?.disposition;
          const stands = latest
            ? left !== 'fixed' && left !== 'dismissed'
            : left === 'pre-existing' &&
              !raised.slice(nth + 1).some((later) => later.includes(itemOf(finding)));
          return stands ? [{ repo, stepId, asked: why, file, line, unmet, severity }] : [];
        },
      );
    })
    .slice(0, MOST_ITEMS_PER_STEP);
};

/** Each capability the batch's attempts reported missing, once per repository, as first reported. */
const capabilities = (batch: Batch): FollowOn[] => {
  const found = new Map<string, FollowOn>();
  for (const step of batch.steps.values()) {
    const stepId = step.id;
    for (const ran of step.attempts.values()) {
      const repo = ranIn(step, ran)?.worktree.repo;
      if (ran.phase !== 'finished' || repo === undefined) continue;
      for (const { capability, file, line } of ran.missing ?? []) {
        const same = JSON.stringify([repo.toLowerCase(), capability]);
        if (!found.has(same)) found.set(same, { repo, stepId, asked: capability, file, line });
      }
    }
  }
  return [...found.values()].slice(0, MOST_CAPABILITIES);
};

/** What `batch` leaves to do, merged or not. */
export const followOnsOf = (batch: Batch): FollowOn[] => [
  ...[...batch.steps.values()].flatMap((step) => unmetItems(batch, step)),
  ...capabilities(batch),
];
