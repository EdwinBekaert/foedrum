// What a merged batch leaves in a target repository, in one section of that repository's open
// leftovers issue, and a note on the batch's pull request of the survivors a blocking Brett step
// left when its send-backs ran out, or that a sent-back round did not kill. Each goes through the
// ledger and is found by its key before it is applied. The batch went on to the next step, never
// Stuck (docs/design/recipes/follow-on-issues.md, docs/design/recipes/tasting.md).

import { IssueNumber, type MutantRecord, type OrderRef, pullRequestOf } from '../schemas/events.ts';
import type { AttemptEffectKey, BatchEffectKey, EffectKey } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { commentId, effectMarker, type IssueMarks, markedComment } from './claim-effects.ts';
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
import type { LaneLabelHost } from './lane-labels.ts';
import {
  countOf,
  fenced,
  MOST_SURVIVORS,
  type Remark,
  type RepoLeft,
  remarksOf,
  sectionFor,
  sectionHeading,
  sizeOf,
} from './leftovers.ts';
import type { MergeBriefHost } from './merge-brief-post.ts';
import { goneSince, survivorsOfRefusedRounds } from './mutant-rounds.ts';
import { endShownIn, issueWriter, merged } from './pre-existing-issues.ts';
import { MAX_BODY, openedPullRequest } from './pull-request.ts';
import { ranIn } from './ran-in.ts';
import { type Recipes, recipeOf } from './recipes.ts';
import { stepLensesOf } from './security-findings.ts';
import { type Repositories, recipesFor } from './shelf.ts';
import { editOf, survivorsOf } from './survivors.ts';
import { sameRepo } from './task-tree.ts';

/** The marker of the leftovers issue: the open one that carries it takes the next batch's section. */
const LEFTOVERS_ISSUE = effectMarker('leftovers-issue');

/** The label of a new leftovers issue: it names no recipe, so the intake does not order it. */
const LABEL = 'foedrum:leftovers';

/** An open issue with this label is ordered as it stands, so it takes no more sections. */
const BREW_LABEL = 'foedrum:brew';

/** Room for the headings and the marker around a section's items. */
const FRAME = 500;

const TITLE = 'Leftovers of merged batches';

const INTRO = [
  '## Today',
  '',
  'What merged batches left in this repository. Each batch that left something has a section of its own below.',
  '',
  '## What to build',
  '',
  'Each item below that still holds. For a mutant, a test that fails while it is in the code and shows the bug it plants: each of its lines is its place, the mutant as a one-line diff, and that bug.',
  '',
  LEFTOVERS_ISSUE,
].join('\n');

/** An open issue the search for the leftovers issue reads. */
interface MarkedIssue {
  number: number;
  labels: readonly string[];
  body: string;
}

/** The calls on the code host's issues that only the leftovers issue needs. */
export interface MutantsIssueHost {
  /** The open issues of `repo` that the Brewery's own identity opened and that carry `marker`. */
  openIssuesWith(repo: string, marker: string, signal?: AbortSignal): Promise<MarkedIssue[]>;
  /** The body of the issue, open or closed. */
  issueBody(repo: string, issue: number, signal?: AbortSignal): Promise<string>;
  /** Replaces the body of the issue. */
  setIssueBody(repo: string, issue: number, body: string, signal?: AbortSignal): Promise<void>;
  /** The number of the milestone of the issue; none when it has none, or a person deleted it. */
  milestone(repo: string, issue: number, signal?: AbortSignal): Promise<number | undefined>;
}

/** Where the issues and the note land: the target repository's issues and labels, and the pull request's comments. */
export interface MutantsCapHost
  extends Pick<IssueMarks, 'findIssue' | 'openIssue'>,
    Pick<LaneLabelHost, 'createLabel'>,
    MutantsIssueHost,
    Pick<MergeBriefHost, 'find' | 'create'> {}

/**
 * The milestone an issue opening in `repo` for a batch of `order` takes: that of the target issue
 * the order came from. A milestone's number belongs to its repository, so an issue elsewhere takes
 * none.
 */
const milestoneFor = async (
  host: Pick<MutantsIssueHost, 'milestone'>,
  order: OrderRef,
  repo: string,
  signal: AbortSignal | undefined,
): Promise<number | undefined> =>
  order.repo !== undefined && sameRepo(order.repo, repo)
    ? host.milestone(order.repo, order.issue, signal)
    : undefined;

export interface MutantsCapEffectsOptions {
  host: MutantsCapHost;
  recipes: Recipes;
  repositories?: Repositories | undefined;
  /** The Brewery's `planning.subOrderLines`, which sizes the open leftovers issue. */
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
 * answered gives none, and neither does one the batch is Stuck at: findings under an agent's own
 * folder, which no brewer may change, stay there for a person.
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
      // A step its recipe's file no longer has says nothing of rounds.
      if (!recipe?.has(stepId) || recipe.maxRounds(stepId, 'findings') === undefined) return [];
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
    const text = `${why}, so Foedrum went on to the next step. It files the survivors still alive in the leftovers issue of ${repo} once the batch's pull requests merged. These remain now:\n\n${fenced(news, stepId, oneLine)}`;
    return [{ key: { batchId, stepId, attempt, effect: 'follow-up.note' }, text }];
  });
};

/**
 * What `batch` left in each repository, whatever the spelling its attempts named it in: its remarks,
 * and per step each survivor once, as the latest run that left it recorded it.
 */
export const leftByRepo = (
  state: State,
  batch: Batch,
  recipes: Recipes,
  capped: readonly Capped[] = cappedOf(state, batch, recipes),
): RepoLeft[] => {
  interface Gathered {
    repo: string;
    remarks: Remark[];
    survivors: Map<string, { stepId: string; survivor: MutantRecord }>;
  }
  const repos = new Map<string, Gathered>();
  const at = (repo: string): Gathered => {
    const name = repo.toLowerCase();
    const found: Gathered = repos.get(name) ?? { repo, remarks: [], survivors: new Map() };
    repos.set(name, found);
    return found;
  };
  for (const remark of remarksOf(batch, stepLensesOf(batch, recipes))) {
    at(remark.repo).remarks.push(remark);
  }
  for (const { repo, stepId, survivors } of capped) {
    for (const survivor of survivors) {
      at(repo).survivors.set(editOf(survivor), { stepId, survivor });
    }
  }
  return [...repos.values()].map(({ repo, remarks, survivors }) => {
    const steps = [...Map.groupBy(survivors.values(), ({ stepId }) => stepId)];
    const listed = steps.map(
      ([stepId, each]) => [stepId, each.map(({ survivor }) => survivor)] as const,
    );
    return { repo, remarks, survivors: new Map(listed) };
  });
};

/** The effect that adds the section of `batchId` to the leftovers issue of `repo`. */
const leftoversKey = (batchId: string, repo: string): BatchEffectKey => ({
  batchId,
  effect: `leftovers.${repo}`,
});

/** What the ledger keeps of a section: its issue and how many items it added, or that it had none. */
const Filed = z.strictObject({ issue: IssueNumber, items: z.int().nonnegative() }).nullable();

const filedAs = (issue: number, section: string) => {
  const { items, mutants } = countOf(section);
  return Filed.parse({ issue, items: items + mutants });
};

/** A section the ledger has for a batch. */
export interface FiledLeftovers {
  repo: string;
  issue: number;
  items: number;
}

/** The sections the ledger has for `batch` that added something to a leftovers issue. */
export const filedLeftovers = (state: State, batch: Batch, recipes: Recipes): FiledLeftovers[] =>
  leftByRepo(state, batch, recipes).flatMap(({ repo }) => {
    const key = effectKey.encode(leftoversKey(batch.id, repo));
    const filed = Filed.optional().parse(state.effects.get(key));
    return filed ? [{ repo, ...filed }] : [];
  });

/** Whether the leftovers issue may take `body`: one batch's size in what it lists, and GitHub's. */
const fits = (body: string, subOrderLines: number): boolean =>
  sizeOf(body) <= subOrderLines && body.length <= MAX_BODY;

/** A section that is due, and what writes it. */
interface Filing {
  repo: string;
  heading: string;
  /** The section, less what `held` already lists; none when that is all of it. */
  section: (held: string, room: number) => string | undefined;
  order: OrderRef;
  orderedAt: string | undefined;
}

/**
 * The notes and sections of a batch, for the driver. A section no open leftovers issue has room for
 * opens a new one, its label made first.
 */
export const mutantsCapEffects = (options: MutantsCapEffectsOptions): DriverEffects => {
  const { host, recipes, subOrderLines } = options;
  // What each key `due` gave does; the driver asks `due` before it applies a key.
  const sections = new Map<string, Filing>();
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
      const writer = issueWriter(state, batchId);
      const bound = recipesFor(recipes, state, batchId, options.repositories);
      const capped = cappedOf(state, batch, bound);
      const url = openedPullRequest(state, batchId);
      const due: EffectKey[] = [];
      if (url !== undefined) {
        const { repo, number } = pullRequestOf(url);
        for (const { key, text } of notesOf(capped, batch, writer.oneLine)) {
          notes.set(effectKey.encode(key), { repo, number, text });
          due.push(key);
        }
      }
      if (batch.lane.kind !== 'on_tap' || !merged(batch)) return due;
      const order = orderOfBatch(state, batch);
      const pullRequests = batch.lane.pullRequests.map(pullRequestOf);
      for (const left of leftByRepo(state, batch, bound, capped)) {
        const key = leftoversKey(batchId, left.repo);
        sections.set(effectKey.encode(key), {
          repo: left.repo,
          heading: sectionHeading(batchId),
          section: (held, room) => sectionFor(batch, left, pullRequests, writer, held, room),
          order,
          orderedAt: batch.orderedAt,
        });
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
          const marker = effectMarker(key);
          const found = await host.findIssue(repo, marker, signal, orderedAt);
          if (found === undefined) return undefined;
          const body = await host.issueBody(repo, found, signal);
          const end = body.indexOf(marker);
          const section = body.slice(body.lastIndexOf(filing.heading, end), end);
          return { result: filedAs(found, section) };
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
        const marker = effectMarker(key);
        // Read here, so the text a person wrote up to now is what the section goes after.
        const open = (await host.openIssuesWith(repo, LEFTOVERS_ISSUE, signal)).filter(
          ({ labels }) => !labels.includes(BREW_LABEL),
        );
        const held = open.map(({ body }) => body).join('\n');
        const section = filing.section(held, MAX_BODY - INTRO.length - marker.length - FRAME);
        if (section === undefined) return null;
        const marked = `${section}\n\n${marker}`;
        for (const issue of open) {
          const body = `${issue.body}\n\n${marked}`;
          if (!fits(body, subOrderLines)) continue;
          await host.setIssueBody(repo, issue.number, body, signal);
          return filedAs(issue.number, section);
        }
        // Only a new issue takes the milestone: an open one keeps its own.
        const milestone = await milestoneFor(host, filing.order, repo, signal);
        await host.createLabel(repo, LABEL, signal);
        const body = `${INTRO}\n\n${marked}`;
        const opened = await host.openIssue(repo, TITLE, body, [LABEL], signal, milestone);
        return filedAs(opened, section);
      },
    },
  };
};
