// The survivors a blocking Brett step left when its send-backs ran out, or that a sent-back round
// which killed none left: a follow-up issue on the repository the step tested, and a note of it on
// the batch's pull request, each through the ledger and found by its key before it is applied. The
// batch went on to the next step, never Stuck (docs/design/recipes/tasting.md).

import { IssueNumber, type MutantRecord, pullRequestOf } from '../schemas/events.ts';
import type { AttemptEffectKey } from '../schemas/store.ts';
import { commentId, effectMarker, markedComment } from './claim-effects.ts';
import { code } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import { type Batch, latestAttempt, onFindings, placeOnPath } from './fold.ts';
import type { FollowOnHost } from './follow-on-issues.ts';
import type { MergeBriefHost } from './merge-brief-post.ts';
import { survivorsOfRefusedRounds } from './mutant-rounds.ts';
import { cutTitle, issueWriter } from './pre-existing-issues.ts';
import { fenceAround, openedPullRequest, shortRuns } from './pull-request.ts';
import { ranIn } from './ran-in.ts';
import type { Recipes } from './recipes.ts';
import { editOf, survivorsOf, survivorText } from './survivors.ts';

/** The labels of the follow-up issue: an improvement, which the intake orders. */
const LABELS = ['enhancement', 'foedrum:brew'] as const;

/** The most survivors the follow-up issue lists, and a count of the rest. */
const MOST_SURVIVORS = 50;

/** Where the issue opens and the note lands: the target repository's issues and labels, and the pull request's comments. */
export interface MutantsCapHost extends FollowOnHost, Pick<MergeBriefHost, 'find' | 'create'> {}

export interface MutantsCapEffectsOptions {
  host: MutantsCapHost;
  recipes: Recipes;
  /** The Brewery's `planning.subOrderLines`, which sizes the open mutants issue. */
  subOrderLines: number;
}

/** A step with survivors for a follow-up issue, which the batch went on past. */
interface Capped {
  stepId: string;
  attempt: number;
  repo: string;
  /** How many send-backs the route allowed. */
  rounds: number;
  /** Whether it has none left; with one left, the survivors are those a refused round left. */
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
 * The attempts of the steps of `batch` that leave survivors for a follow-up issue, with those
 * survivors: blocked by them after the route's rounds were used up, or, a later run that succeeded
 * too, after a send-back whose round killed none. Only what no earlier follow-up of the batch lists
 * counts. They are the latest attempt of a step, once its last send-back is judged, and any earlier
 * one `filed` an issue for, which keeps its note due. A batch that is Stuck at the step, or that a
 * person moved past it (a skip, or an answer to its findings) or cancelled, gets none new: a step
 * whose `.claude/` findings no brewer may change stays Stuck at the cap, for a person.
 */
const cappedOf = (
  batch: Batch,
  recipes: Recipes,
  filed: (stepId: string, attempt: number) => boolean,
): Capped[] => {
  const name = batch.recipe?.name;
  const recipe = name === undefined ? undefined : recipes.find(name);
  if (recipe === undefined) return [];
  const { lane } = batch;
  // What the follow-ups so far list, one by one in the order of the runs they were filed for.
  const listed = new Set<string>();
  return recipe.steps.flatMap((stepId) => {
    const step = batch.steps.get(stepId);
    const rounds = recipe.maxRounds(stepId, 'findings');
    if (step === undefined || rounds === undefined) return [];
    const newest = latestAttempt(step)?.attempt;
    const stuckHere =
      lane.kind === 'stuck' && 'stepId' in lane.reason && lane.reason.stepId === stepId;
    return [...step.attempts.values()].flatMap((attempt) => {
      if (attempt.phase !== 'finished') return [];
      const blocked = onFindings(attempt.outcome);
      if (!blocked && attempt.outcome.kind !== 'succeeded') return [];
      const own = blocked ? survivorsOf(attempt.mutants) : [];
      const earlier = survivorsOfRefusedRounds(batch, step, attempt.attempt);
      const left = new Map(earlier.map((survivor) => [editOf(survivor), survivor]));
      for (const survivor of own) left.delete(editOf(survivor));
      const survivors = [...own, ...left.values()].filter(
        (survivor) => !listed.has(editOf(survivor)),
      );
      const ran = ranIn(step, attempt);
      if (survivors.length === 0 || ran === undefined) return [];
      const usedUp = recipe.loopBack(batch, stepId, 'findings') === undefined;
      // A run that succeeded sends nothing back, whatever rounds its route has left.
      const goesOn =
        attempt.attempt === newest &&
        !stuckHere &&
        lane.kind !== 'cancelled' &&
        batch.skips?.get(stepId) !== attempt.attempt &&
        batch.answered?.get(stepId) !== attempt.attempt &&
        (!blocked || (usedUp && !sentBackSince(batch, stepId, attempt.attempt)));
      if (!goesOn && !filed(stepId, attempt.attempt)) return [];
      // The issue counts the survivors past its most without listing them.
      for (const survivor of survivors.slice(0, MOST_SURVIVORS)) listed.add(editOf(survivor));
      const { repo } = ran.worktree;
      return [{ stepId, attempt: attempt.attempt, repo, rounds, usedUp, survivors }];
    });
  });
};

const keyOf = (
  batchId: string,
  { stepId, attempt }: Pick<Capped, 'stepId' | 'attempt'>,
  effect: string,
): AttemptEffectKey => ({
  batchId,
  stepId,
  attempt,
  effect,
});

/** The follow-up issue's title and body: each survivor's place, mutant and the bug it plants. */
const issueOf = (
  batch: Batch,
  { stepId, survivors, rounds, usedUp }: Capped,
  oneLine: (text: string, stepId: string) => string,
) => {
  const count = survivors.length;
  const mutants = `${count} mutant${count === 1 ? '' : 's'}`;
  const sent = usedUp
    ? `sent the survivors of ${code(stepId)} back as often as its recipe allows (${rounds})`
    : `sent survivors of ${code(stepId)} back to a round whose new tests killed none`;
  const lines = survivors
    .slice(0, MOST_SURVIVORS)
    .map((survivor) => survivorText(survivor, (text) => oneLine(text, stepId)));
  const more = count - lines.length;
  const quoted = shortRuns([...lines, ...(more > 0 ? [`and ${more} more`] : [])].join('\n'));
  const fence = fenceAround(quoted);
  const body = [
    '## Today',
    '',
    `Batch ${code(batch.id)} ${sent}, and ${mutants} that no earlier follow-up of the batch lists still survived. The batch went on without them.`,
    '',
    '## What to build',
    '',
    'A test for each survivor that fails while its mutant is in the code and shows the bug it plants. Each line is a survivor: its place, the mutant as a one-line diff, and that bug:',
    '',
    `${fence}text\n${quoted}\n${fence}`,
  ].join('\n');
  return { title: cutTitle(`Kill ${mutants} that survived batch ${batch.id}`), body };
};

/**
 * The follow-up issue for the survivors `cappedOf` gives of each step of a batch, then a note of it
 * on the batch's pull request once that is open, for the driver: the labels made first, then the
 * issue.
 */
export const mutantsCapEffects = (options: MutantsCapEffectsOptions): DriverEffects => {
  const { host, recipes } = options;
  // What each key `due` gave does; the driver asks `due` before it applies a key.
  const issues = new Map<
    string,
    { repo: string; title: string; body: string; orderedAt: string | undefined }
  >();
  const notes = new Map<string, { repo: string; number: number; text: string }>();
  const noteFor = (key: string) => {
    const note = notes.get(key);
    if (note === undefined) throw new Error(`No mutants cap effect ${key} is due`);
    return note;
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined) return [];
      const { oneLine } = issueWriter(state, batchId);
      const url = openedPullRequest(state, batchId);
      const filed = (stepId: string, attempt: number) =>
        state.effects.has(effectKey.encode(keyOf(batchId, { stepId, attempt }, 'follow-up')));
      return cappedOf(batch, recipes, filed).flatMap((capped) => {
        const opens = keyOf(batchId, capped, 'follow-up');
        issues.set(effectKey.encode(opens), {
          repo: capped.repo,
          orderedAt: batch.orderedAt,
          ...issueOf(batch, capped, oneLine),
        });
        const number = IssueNumber.safeParse(state.effects.get(effectKey.encode(opens)));
        if (!number.success || url === undefined) return [opens];
        const noted = keyOf(batchId, capped, 'follow-up.note');
        const { repo, number: pull } = pullRequestOf(url);
        const why = capped.usedUp
          ? `The send-backs of ${code(capped.stepId)} are used up`
          : `A round for the survivors of ${code(capped.stepId)} killed none`;
        const text = `${why}, so Foedrum went on to the next step and filed its ${capped.survivors.length} remaining survivors as ${capped.repo}#${number.data}.`;
        notes.set(effectKey.encode(noted), { repo, number: pull, text });
        return [opens, noted];
      });
    },
    target: {
      find: async (key, signal) => {
        const issue = issues.get(key);
        if (issue !== undefined) {
          const { repo, orderedAt } = issue;
          const found = await host.findIssue(repo, effectMarker(key), signal, orderedAt);
          return found === undefined ? undefined : { result: IssueNumber.parse(found) };
        }
        const { repo, number } = noteFor(key);
        const found = await host.find(repo, number, effectMarker(key), signal);
        return found === undefined ? undefined : { result: commentId(found.id) };
      },
      apply: async (key, signal) => {
        const issue = issues.get(key);
        if (issue === undefined) {
          const { repo, number, text } = noteFor(key);
          return commentId(await host.create(repo, number, markedComment(text, key), signal));
        }
        for (const label of LABELS) await host.createLabel(issue.repo, label, signal);
        const body = `${issue.body}\n\n${effectMarker(key)}`;
        return IssueNumber.parse(
          await host.openIssue(issue.repo, issue.title, body, LABELS, signal),
        );
      },
    },
  };
};
