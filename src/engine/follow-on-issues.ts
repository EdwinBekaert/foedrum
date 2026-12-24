// What a batch leaves to do on a target repository: each acceptance item left built in part or
// missing, and each capability a brewer reported missing. Each is an item of the batch's section in
// that repository's leftovers issue (docs/design/recipes/follow-on-issues.md).

import { flatLine } from '../brewers/input-text.ts';
import { type KeptFinding, lensFirst, placeOf } from '../schemas/out-doc.ts';
import { longest } from './comment-text.ts';
import { cutFindingText, sameFinding } from './finding-text.ts';
import type { Batch, Step } from './fold.ts';
import { type LensRound, lensRounds, roundFindings, withDispositions } from './lens-rounds.ts';
import { ranIn } from './ran-in.ts';

/** The most follow-ons for the unmet items of one step, and for the capabilities of one batch. */
const MOST_ITEMS_PER_STEP = 10;
const MOST_CAPABILITIES = 10;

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
 * Whether a person ignored `finding` of the `nth` of `rounds`, the rounds of `stepId`, which makes
 * it no open work. An ignore covers the finding's lens and place, or with no file its words, up to
 * the latest round that raised it as the person read it: a later round there raises it anew. In
 * that round the words must match too, since it can hold another finding at the same place; an
 * earlier round may have worded it differently.
 */
export const ignoredIn = (batch: Batch, stepId: string, rounds: readonly LensRound[]) => {
  const ignores = (batch.ignored ?? [])
    .filter((each) => each.stepId === stepId)
    .map(({ finding }) => ({
      item: itemOf(finding),
      why: finding.why,
      until: rounds.findLastIndex(({ ran }) =>
        roundFindings(ran).some((each) => sameFinding(finding, each)),
      ),
    }));
  return (nth: number, finding: KeptFinding): boolean =>
    ignores.some(
      ({ item, why, until }) =>
        nth <= until &&
        item === itemOf(finding) &&
        (nth < until || why === cutFindingText(finding.why)),
    );
};

/**
 * The unmet items of `step`, but those a person ignored. The latest round says what still stands,
 * less what a disposition fixed or dismissed. An item of an earlier round that no later one raised
 * stands only when it was left as pre-existing: otherwise the later review found it done.
 */
const unmetItems = (batch: Batch, step: Step): FollowOn[] => {
  const stepId = step.id;
  const rounds = lensRounds(batch, stepId);
  const raised = rounds.map(({ ran }) => roundFindings(ran).map(itemOf));
  const ignored = ignoredIn(batch, stepId, rounds);
  return rounds
    .flatMap(({ ran, dispositions }, nth) => {
      const repo = ranIn(step, ran)?.worktree.repo;
      if (repo === undefined) return [];
      const latest = nth === rounds.length - 1;
      return withDispositions(roundFindings(ran), dispositions).flatMap(
        ({ finding, disposition }): FollowOn[] => {
          const { unmet, why, file, line, severity } = finding;
          if (unmet === undefined || ignored(nth, finding)) return [];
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
