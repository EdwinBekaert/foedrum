// The survivors a blocking Brett step left when its send-backs ran out, or that a sent-back round
// did not kill: a note of them on the batch's pull request once that is open, and, once the
// batch's pull requests merged, a section of the batch in the open mutants issue of the repository the
// step tested, each through the ledger and found by its key before it is applied. The batch went on
// to the next step, never Stuck (docs/design/recipes/tasting.md).

import { IssueNumber, type MutantRecord, type OrderRef, pullRequestOf } from '../schemas/events.ts';
import type { AttemptEffectKey, BatchEffectKey, EffectKey } from '../schemas/store.ts';
import { commentId, effectMarker, markedComment } from './claim-effects.ts';
import { code } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import {
  type Batch,
  latestAttempt,
  onFindings,
  orderOfBatch,
  placeOnPath,
  type State,
} from './fold.ts';
import { type FollowOnHost, milestoneFor } from './follow-on-issues.ts';
import type { MergeBriefHost } from './merge-brief-post.ts';
import { goneSince, survivorsOfRefusedRounds } from './mutant-rounds.ts';
import { endShownIn, issueWriter, merged } from './pre-existing-issues.ts';
import { fenceAround, MAX_BODY, openedPullRequest, shortRuns } from './pull-request.ts';
import { recipeOf } from './rack.ts';
import { ranIn } from './ran-in.ts';
import type { Recipes } from './recipes.ts';
import { editOf, survivorsOf, survivorText } from './survivors.ts';

/** The marker of the mutants issue: the open one that carries it takes the next batch's section. */
const MUTANTS_ISSUE = effectMarker('mutants-issue');

/** The label of a new mutants issue: an improvement a person labels to brew when it is worth a batch. */
const LABEL = 'enhancement';

/** An open issue with this label is ordered as it stands, so it takes no more survivors. */
const BREW_LABEL = 'foedrum:brew';

/** How many changed lines of a batch's size one survivor line of the mutants issue counts for. */
const LINES_PER_SURVIVOR = 50;

/** The most survivors the note, and a step's list in the issue, name, and a count of the rest. */
const MOST_SURVIVORS = 50;

const TITLE = 'Kill the mutants that survived merged batches';

const INTRO = [
  '## Today',
  '',
  'No test catches these mutants of merged code. Each batch that left some has a section of its own below.',
  '',
  '## What to build',
  '',
  'A test for each survivor below that fails while its mutant is in the code and shows the bug it plants. Each line is a survivor: its place, the mutant as a one-line diff, and that bug.',
  '',
  MUTANTS_ISSUE,
].join('\n');

/** An open issue the search for the mutants issue reads. */
interface MarkedIssue {
  number: number;
  labels: readonly string[];
  body: string;
}

/** The calls on the code host's issues that only the mutants issue needs. */
export interface MutantsIssueHost {
  /** The open issues of `repo` that the Brewery's own identity opened and that carry `marker`. */
  openIssuesWith(repo: string, marker: string, signal?: AbortSignal): Promise<MarkedIssue[]>;
  /** Replaces the body of the issue. */
  setIssueBody(repo: string, issue: number, body: string, signal?: AbortSignal): Promise<void>;
}

/** Where the issues and the note land: the target repository's issues and labels, and the pull request's comments. */
export interface MutantsCapHost
  extends FollowOnHost,
    MutantsIssueHost,
    Pick<MergeBriefHost, 'find' | 'create'> {}

export interface MutantsCapEffectsOptions {
  host: MutantsCapHost;
  recipes: Recipes;
  /** The Brewery's `planning.subOrderLines`, which sizes the open mutants issue. */
  subOrderLines: number;
}

/** The survivors one attempt left that the batch went on past. */
interface Capped {
  stepId: string;
  attempt: number;
  repo: string;
  /** Whether its route has no send-back left; with one left, a round of an earlier attempt left them. */
  usedUp: boolean;
  survivors: readonly MutantRecord[];
}

/**
 * Whether a round sent back from `stepId` is still to be judged: one of its attempts never started,
 * or started after the step's `attempt`. The route counts that round at once, so its rounds look
 * used up while the round runs and may yet kill the survivors.
 */
const sentBackSince = (batch: Batch, stepId: string, attempt: number): boolean => {
  const judged = placeOnPath(batch, stepId, attempt);
  return [...batch.steps.values()].some((step) =>
    [...step.attempts.values()].some(({ route, attempt: n }) => {
      if (route?.why !== 'findings' || route.from !== stepId) return false;
      const started = placeOnPath(batch, step.id, n);
      return started < 0 || started > judged;
    }),
  );
};

/**
 * The `survivors` not in `listed`, which then holds those a list of them names: the first
 * `MOST_SURVIVORS`, as it only counts the rest.
 */
const unlistedIn = (
  listed: Set<string>,
  survivors: readonly MutantRecord[],
): readonly MutantRecord[] => {
  const unlisted = survivors.filter((survivor) => !listed.has(editOf(survivor)));
  for (const survivor of unlisted.slice(0, MOST_SURVIVORS)) listed.add(editOf(survivor));
  return unlisted;
};

/**
 * The attempts of `batch` that the batch went on past with survivors: blocked by them after the
 * route's rounds were used up, or, a later run that succeeded too, after a send-back whose round
 * killed none or, proven by its own red test, left some alive. A survivor a later run killed, or
 * dropped as its line is gone, is left out, and so
 * is one an issue in the ledger already lists. An attempt whose own stop a person skipped or
 * answered gives none, and neither does one the batch is Stuck at: `.claude/` findings no brewer
 * may change stay there for a person.
 */
const cappedOf = (state: State, batch: Batch, recipes: Recipes): Capped[] => {
  const { id: batchId, lane } = batch;
  // What the issues filed at the cap, one per attempt, list.
  const filed = new Set<string>();
  const capped = [...batch.steps.values()].flatMap((step) => {
    const stepId = step.id;
    const newest = latestAttempt(step)?.attempt;
    const stuckHere =
      lane.kind === 'stuck' && 'stepId' in lane.reason && lane.reason.stepId === stepId;
    return [...step.attempts.values()].flatMap((attempt): Capped[] => {
      const ref = { batchId, stepId, attempt: attempt.attempt };
      const recipe = recipeOf(state, recipes, ref);
      if (recipe?.maxRounds(stepId, 'findings') === undefined) return [];
      if (attempt.phase !== 'finished') return [];
      const blocked = onFindings(attempt.outcome);
      if (!blocked && attempt.outcome.kind !== 'succeeded') return [];
      const own = blocked ? survivorsOf(attempt.mutants) : [];
      const earlier = survivorsOfRefusedRounds(batch, step, attempt.attempt);
      const left = new Map(earlier.map((survivor) => [editOf(survivor), survivor]));
      for (const survivor of own) left.delete(editOf(survivor));
      const survivors = [...own, ...left.values()];
      const ran = ranIn(step, attempt);
      if (ran === undefined) return [];
      if (state.effects.has(effectKey.encode({ ...ref, effect: 'follow-up' }))) {
        unlistedIn(filed, survivors);
      }
      const usedUp = recipe.loopBack(batch, stepId, 'findings') === undefined;
      // A run that succeeded sends nothing back, whatever rounds its route has left.
      const wentOn =
        !(attempt.attempt === newest && stuckHere) &&
        batch.decided?.get(stepId) !== attempt.attempt &&
        (!blocked || (usedUp && !sentBackSince(batch, stepId, attempt.attempt)));
      if (!wentOn) return [];
      const gone = new Set(goneSince(step, attempt.attempt));
      const alive = survivors.filter((survivor) => !gone.has(editOf(survivor)));
      return [{ ...ref, repo: ran.worktree.repo, usedUp, survivors: alive }];
    });
  });
  return capped.map((each) => ({
    ...each,
    survivors: each.survivors.filter((survivor) => !filed.has(editOf(survivor))),
  }));
};

/** Each survivor's place, mutant and the bug it plants, a line each in a fence. */
const fenced = (
  survivors: readonly MutantRecord[],
  stepId: string,
  oneLine: (text: string, stepId: string) => string,
): string => {
  const lines = survivors
    .slice(0, MOST_SURVIVORS)
    .map((survivor) => survivorText(survivor, (text) => oneLine(text, stepId)));
  const more = survivors.length - lines.length;
  // A survivor's text must not read as one of the markers the engine finds its own texts by.
  const quoted = shortRuns(
    [...lines, ...(more > 0 ? [`and ${more} more`] : [])].join('\n'),
  ).replaceAll('<!--', '<!- -');
  const fence = fenceAround(quoted);
  return `${fence}text\n${quoted}\n${fence}`;
};

/** The notes of `capped`, one per attempt that has a survivor no earlier one's note lists. */
const notesOf = (
  capped: readonly Capped[],
  batch: Batch,
  oneLine: (text: string, stepId: string) => string,
): { key: AttemptEffectKey; text: string }[] => {
  const { id: batchId } = batch;
  const noted = new Set<string>();
  // Whether a red proof recorded survivors its round left, which may have killed others.
  const leftSome = [...batch.steps.values()].some((step) =>
    [...step.attempts.values()].some(
      (attempt) => attempt.phase === 'finished' && attempt.survivorsLeft !== undefined,
    ),
  );
  return capped.flatMap(({ stepId, attempt, repo, usedUp, survivors }) => {
    const news = unlistedIn(noted, survivors);
    if (news.length === 0) return [];
    const why = usedUp
      ? `The send-backs of ${code(stepId)} are used up`
      : `A round for the survivors of ${code(stepId)} ${leftSome ? 'left some alive' : 'killed none'}`;
    const text = `${why}, so Foedrum went on to the next step. It files the survivors still alive in a mutants issue of ${repo} once the batch's pull requests merged. These remain now:\n\n${fenced(news, stepId, oneLine)}`;
    return [{ key: { batchId, stepId, attempt, effect: 'follow-up.note' }, text }];
  });
};

/**
 * The batch's section for each repository it left survivors in: per step, each survivor once, as the
 * latest run that left it recorded it.
 */
const sectionsOf = (
  capped: readonly Capped[],
  batchId: string,
  oneLine: (text: string, stepId: string) => string,
): { key: BatchEffectKey; repo: string; section: string }[] => {
  const repos = new Map<string, Map<string, { stepId: string; survivor: MutantRecord }>>();
  for (const { repo, stepId, survivors } of capped) {
    const found = repos.get(repo) ?? new Map();
    for (const survivor of survivors) found.set(editOf(survivor), { stepId, survivor });
    if (found.size > 0) repos.set(repo, found);
  }
  return [...repos].map(([repo, found]) => {
    const steps = Map.groupBy(found.values(), ({ stepId }) => stepId);
    const lists = [...steps].map(([stepId, each]) => {
      const survivors = each.map(({ survivor }) => survivor);
      return `Step ${code(stepId)}:\n\n${fenced(survivors, stepId, oneLine)}`;
    });
    const section = [`### Batch ${code(batchId)}`, ...lists].join('\n\n');
    return { key: { batchId, effect: `mutants.${repo}` }, repo, section };
  });
};

/** Whether the mutants issue may take `body`: one batch's size in survivor lines, and GitHub's. */
const fits = (body: string, subOrderLines: number): boolean =>
  [...body.matchAll(/^.*?:\d+: /gm)].length <= subOrderLines / LINES_PER_SURVIVOR &&
  body.length <= MAX_BODY;

/**
 * The notes and sections of a batch's survivors, for the driver. A section no open mutants issue has
 * room for opens a new one, its label made first.
 */
export const mutantsCapEffects = (options: MutantsCapEffectsOptions): DriverEffects => {
  const { host, recipes, subOrderLines } = options;
  // What each key `due` gave does; the driver asks `due` before it applies a key.
  const sections = new Map<
    string,
    { repo: string; section: string; order: OrderRef; orderedAt: string | undefined }
  >();
  const notes = new Map<string, { repo: string; number: number; text: string }>();
  const noteFor = (key: string) => {
    const note = notes.get(key);
    if (note === undefined) throw new Error(`No mutants cap effect ${key} is due`);
    return note;
  };
  return {
    // A batch whose end its status comment showed is written no more.
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined || batch.lane.kind === 'cancelled' || endShownIn(state, batchId)) {
        return [];
      }
      const { oneLine } = issueWriter(state, batchId);
      const capped = cappedOf(state, batch, recipes);
      const url = openedPullRequest(state, batchId);
      const due: EffectKey[] = [];
      if (url !== undefined) {
        const { repo, number } = pullRequestOf(url);
        for (const { key, text } of notesOf(capped, batch, oneLine)) {
          notes.set(effectKey.encode(key), { repo, number, text });
          due.push(key);
        }
      }
      if (!merged(batch)) return due;
      const order = orderOfBatch(state, batch);
      for (const { key, repo, section } of sectionsOf(capped, batchId, oneLine)) {
        sections.set(effectKey.encode(key), { repo, section, order, orderedAt: batch.orderedAt });
        due.push(key);
      }
      return due;
    },
    target: {
      find: async (key, signal) => {
        const filing = sections.get(key);
        if (filing !== undefined) {
          // Closed issues too. Bounded, as reading every issue can outlast the effect's deadline;
          // writing a section updates its issue, so one older than the batch is still found.
          const { repo, orderedAt } = filing;
          const found = await host.findIssue(repo, effectMarker(key), signal, orderedAt);
          return found === undefined ? undefined : { result: IssueNumber.parse(found) };
        }
        const { repo, number } = noteFor(key);
        const found = await host.find(repo, number, effectMarker(key), signal);
        return found === undefined ? undefined : { result: commentId(found.id) };
      },
      apply: async (key, signal) => {
        const filing = sections.get(key);
        if (filing === undefined) {
          const { repo, number, text } = noteFor(key);
          return commentId(await host.create(repo, number, markedComment(text, key), signal));
        }
        const { repo } = filing;
        const section = `${filing.section}\n\n${effectMarker(key)}`;
        // Read here, so the text a person wrote up to now is what the section goes after.
        for (const issue of await host.openIssuesWith(repo, MUTANTS_ISSUE, signal)) {
          const body = `${issue.body}\n\n${section}`;
          if (issue.labels.includes(BREW_LABEL) || !fits(body, subOrderLines)) continue;
          await host.setIssueBody(repo, issue.number, body, signal);
          return IssueNumber.parse(issue.number);
        }
        // Only a new issue takes the milestone: an open one keeps its own.
        const milestone = await milestoneFor(host, filing.order, repo, signal);
        await host.createLabel(repo, LABEL, signal);
        const body = `${INTRO}\n\n${section}`;
        return IssueNumber.parse(
          await host.openIssue(repo, TITLE, body, [LABEL], signal, milestone),
        );
      },
    },
  };
};
