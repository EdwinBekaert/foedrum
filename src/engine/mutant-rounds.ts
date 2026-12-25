// The round a Brett attempt after a Taster's round tests: the change since the commit the Brett
// attempt before it tested, and the verdicts that attempt recorded, which a line the round left
// keeps; none when the base was merged in since.

import type { MutantRecord, MutantVerdict, ScheduleRoute } from '../schemas/events.ts';
import { type Disposition, dispositionsOf } from '../schemas/out-doc.ts';
import type { AttemptRef } from './attempt-key.ts';
import {
  type Batch,
  latestAttempt,
  onFindings,
  placeOnPath,
  roundRouteOf,
  type State,
  type Step,
} from './fold.ts';
import { reviewed } from './lens-rounds.ts';
import { ranIn } from './ran-in.ts';
import { editOf, survivorsOf } from './survivors.ts';

/** The Brett attempt before a later round: where it tested, and what it found. */
export interface MutantRound {
  /** Its attempt number: the round that decides each verdict it recorded. */
  attempt: number;
  repo: string;
  commit: string;
  mutants: readonly MutantRecord[];
}

/** Whether `verdict` judged its mutant, so the line it names is one a later round keeps. */
export function judgedMutant(verdict: MutantVerdict): boolean {
  return JUDGED[verdict.kind];
}

// A record keyed by kind, so a new verdict kind fails the typecheck until it is placed here.
const JUDGED: Record<MutantVerdict['kind'], boolean> = {
  killed: true,
  survived: true,
  timedOut: true,
  invalid: false,
  notJudged: false,
  // It never ran: a later round tests it again.
  notCovered: false,
};

/**
 * The Brett attempt before `ref` when a Taster's round lies between the two on the batch's path:
 * the latest earlier attempt of the step, when it succeeded or ended blocked by survivors, with
 * the commit it tested. An attempt the Gauger's round follows (a route from the step itself), a
 * first one, or one that recorded mutants and judged none of them has none: it tests the whole
 * change, since no line was tested.
 */
export function mutantRoundBefore(state: State, ref: AttemptRef): MutantRound | undefined {
  const batch = state.batches.get(ref.batchId);
  const path = batch?.path ?? [];
  const here = placeOnPath(batch, ref.stepId, ref.attempt);
  const before = path.slice(0, here).findLastIndex(({ stepId }) => stepId === ref.stepId);
  const step = batch?.steps.get(ref.stepId);
  const entry = path[before];
  const earlier = entry === undefined ? undefined : step?.attempts.get(entry.attempt);
  if (here < 0 || step === undefined || earlier?.phase !== 'finished') return undefined;
  const mutants = earlier.mutants ?? [];
  const blockedBySurvivors = onFindings(earlier.outcome) && survivorsOf(mutants).length > 0;
  if (earlier.outcome.kind !== 'succeeded' && !blockedBySurvivors) return undefined;
  const between = path.slice(before + 1, here);
  // The round Brett's own survivors sent writes the code again, so no line of it is tested yet.
  const sentBack = between.some(({ stepId, attempt }) => {
    const on = batch?.steps.get(stepId);
    return on !== undefined && roundRouteOf(on, attempt)?.from === ref.stepId;
  });
  // A step the batch came back from for findings that had reviewed.
  const tasted = between.some(({ stepId, attempt }, index) => {
    const route = batch?.steps.get(stepId)?.attempts.get(attempt)?.route;
    if (route?.why !== 'findings') return false;
    const at = path.slice(0, before + 1 + index).findLast((each) => each.stepId === route.from);
    const review =
      at === undefined ? undefined : batch?.steps.get(at.stepId)?.attempts.get(at.attempt);
    return review?.phase === 'finished' && reviewed(review.outcome);
  });
  const ran = ranIn(step, earlier);
  const untested = mutants.length > 0 && !mutants.some(({ verdict }) => judgedMutant(verdict));
  if (sentBack || !tasted || ran === undefined || untested) return undefined;
  const { repo, commit } = ran.worktree;
  return { attempt: earlier.attempt, repo, commit, mutants };
}

/**
 * The survivors `ref` has to run again, with where they were found: those of the latest attempt of
 * its step before it that succeeded or recorded mutants, when their round went past a skipped step.
 */
export function survivorsToRunAgain(state: State, ref: AttemptRef): MutantRound | undefined {
  const step = state.batches.get(ref.batchId)?.steps.get(ref.stepId);
  const last = [...(step?.attempts.values() ?? [])].findLast(
    (each) =>
      each.attempt < ref.attempt &&
      each.phase === 'finished' &&
      (each.outcome.kind === 'succeeded' || each.mutants !== undefined),
  );
  const ran = step && last && ranIn(step, last);
  if (last?.phase !== 'finished' || !last.survivorsSentPast || ran === undefined) return undefined;
  const { repo, commit } = ran.worktree;
  return { attempt: last.attempt, repo, commit, mutants: survivorsOf(last.mutants) };
}

/**
 * The survivors a findings round answers: the step that found them, where its attempt tested, and
 * the deadline of the round attempt that answers them.
 */
export interface SurvivorRound {
  from: string;
  repo: string;
  commit: string;
  survivors: readonly MutantRecord[];
  deadlineAt: string;
}

/**
 * The survivors of the step that the round attempt `ref` is in was sent back along, when its
 * latest attempt finished with some; the round's attempts, retries included, answer them.
 */
export function survivorRoundOf(
  batch: Batch | undefined,
  ref: AttemptRef,
): SurvivorRound | undefined {
  const step = batch?.steps.get(ref.stepId);
  const attempt = step?.attempts.get(ref.attempt);
  const route = step === undefined ? undefined : roundRouteOf(step, ref.attempt);
  const found = route?.why === 'findings' ? batch?.steps.get(route.from) : undefined;
  const latest = found === undefined ? undefined : latestAttempt(found);
  if (attempt === undefined || found === undefined || latest?.phase !== 'finished') {
    return undefined;
  }
  const survivors = survivorsOf(latest.mutants);
  const ran = ranIn(found, latest);
  if (survivors.length === 0 || ran === undefined) return undefined;
  const { repo, commit } = ran.worktree;
  return { from: found.id, repo, commit, survivors, deadlineAt: attempt.deadlineAt };
}

/** The verdicts that say the tests caught a mutant. */
const caught = ({ verdict }: MutantRecord) =>
  verdict.kind === 'killed' || verdict.kind === 'timedOut';

/**
 * The mutants the attempts of `step` after its attempt `after`, up to `last`, left nothing to test
 * of, by `editOf`: the tests caught them, or their line is gone.
 */
export const goneSince = (step: Step, after: number, last = Number.POSITIVE_INFINITY): string[] =>
  [...step.attempts.values()].flatMap((run) =>
    run.phase === 'finished' && run.attempt > after && run.attempt <= last
      ? [...(run.mutants ?? []).filter(caught), ...(run.droppedMutants ?? [])].map(editOf)
      : [],
  );

/**
 * The survivors of the attempts of `step` before its attempt `last` that their round left alive as
 * the batch went on: all of them when the red proof refused the round for killing none, those no
 * test killed when the round's own red test proved it. Left out are those an attempt since, up to
 * `last`, caught or found the line gone of, and those a round settled by dismissing it or answering
 * it with a test seen to kill it.
 */
export function survivorsOfRefusedRounds(batch: Batch, step: Step, last: number): MutantRecord[] {
  const here = placeOnPath(batch, step.id, last);
  const settled = new Set(
    [
      ...dismissedSurvivorsUntil(batch, step.id, here),
      ...answeredSurvivorsUntil(batch, step.id, here),
    ].map(editOf),
  );
  return roundsAfterEarlierAttempts(batch, step.id, here).flatMap(
    ({ attempt, survivors, rounds }) => {
      const left = rounds.some((round) => round.attempt.wentOn)
        ? survivors
        : rounds.flatMap((round) => round.attempt.survivorsLeft ?? []);
      const since = goneSince(step, attempt, last);
      return left.filter(
        (survivor) => !since.includes(editOf(survivor)) && !settled.has(editOf(survivor)),
      );
    },
  );
}

/** A survivor of an earlier Brett attempt, with the test file a round answered it with. */
export interface AnsweredSurvivor {
  file: string;
  line: number;
  original: string;
  replacement: string;
  test: string;
}

/**
 * The survivors of the attempts of `ref`'s step before it that a round after each was found to kill
 * with a named test file. An attempt proposes its mutants afresh and knows nothing of that round,
 * so it runs the same mutant with the file again.
 */
export function answeredSurvivorsBefore(state: State, ref: AttemptRef): AnsweredSurvivor[] {
  const { batch, here } = placeOf(state, ref);
  return answeredSurvivorsUntil(batch, ref.stepId, here);
}

function answeredSurvivorsUntil(
  batch: Batch | undefined,
  stepId: string,
  here: number,
): AnsweredSurvivor[] {
  return roundsAfterEarlierAttempts(batch, stepId, here).flatMap(({ survivors, rounds }) => {
    const answers = rounds.flatMap(({ attempt }) => attempt.survivorAnswers ?? []);
    return survivors.flatMap(({ file, line, original, replacement }) => {
      const killed = answers.find(
        (answer) =>
          answer.verdict.kind === 'killed' && answer.file === file && answer.line === line,
      );
      return killed === undefined || original === undefined || replacement === undefined
        ? []
        : [{ file, line, original, replacement, test: killed.test }];
    });
  });
}

/** A survivor of an earlier Brett attempt that a round dismissed as equivalent, with its reason. */
export interface DismissedSurvivor {
  file: string;
  line: number;
  original: string;
  replacement: string;
  why: string;
}

/**
 * The `dismissed` dispositions in a round's out doc that answer the findings of step `from`: those
 * that name it or no step.
 */
export function dismissalsOf(output: unknown, from: string) {
  return dispositionsOf(output).filter(
    (each): each is Extract<Disposition, { disposition: 'dismissed' }> =>
      each.disposition === 'dismissed' && (each.step === undefined || each.step === from),
  );
}

/**
 * The survivors of the attempts of `ref`'s step before it that a round after each dismissed, by a
 * `dismissed` disposition at the survivor's place in the out doc of a round the step's findings
 * route sent, with the round's reason, or of a round after it that a failed route sent back (the
 * round red refused). The same edit proposed again is equivalent again, so a later attempt does not
 * raise it; a line that changed is another edit, which it does.
 */
export function dismissedSurvivorsBefore(state: State, ref: AttemptRef): DismissedSurvivor[] {
  const { batch, here } = placeOf(state, ref);
  return dismissedSurvivorsUntil(batch, ref.stepId, here);
}

/** The survivors of every attempt of the step `stepId` that a round after it dismissed, as above. */
export function dismissedSurvivorsOf(batch: Batch, stepId: string): DismissedSurvivor[] {
  return dismissedSurvivorsUntil(batch, stepId, batch.path?.length ?? 0);
}

function dismissedSurvivorsUntil(
  batch: Batch | undefined,
  stepId: string,
  here: number,
): DismissedSurvivor[] {
  return roundsAfterEarlierAttempts(batch, stepId, here).flatMap(({ survivors, rounds }) => {
    const sentByStep = (route: ScheduleRoute | undefined) =>
      route?.why === 'findings' && route.from === stepId;
    const answering = new Set(rounds.filter(({ route }) => sentByStep(route)).map((r) => r.stepId));
    const dismissals = latestDismissals(
      rounds.map(({ stepId: roundStep, attempt, route }) =>
        (sentByStep(route) || (route?.why === 'failed' && answering.has(roundStep))) &&
        attempt.outcome.kind === 'succeeded'
          ? dismissalsOf(attempt.outcome.output, stepId)
          : [],
      ),
    );
    return dismissedAmong(survivors, dismissals).flatMap(
      ({ file, line, original, replacement, why }) =>
        original === undefined || replacement === undefined
          ? []
          : [{ file, line, original, replacement, why }],
    );
  });
}

/**
 * The dismissals of `rounds`, oldest round first, with each place's from the latest round that
 * dismisses there: a round that answers a place again says what that place holds, so the dismissal
 * it repeats from an earlier round does not count a second time.
 */
export function latestDismissals<D extends Place>(rounds: readonly (readonly D[])[]): D[] {
  return rounds.reduce<D[]>((kept, round) => {
    const repeated = (each: D) =>
      round.some(({ file, line }) => each.file === file && each.line === line);
    return [...kept.filter((each) => !repeated(each)), ...round];
  }, []);
}

/** Where a finding is, as a disposition may leave it out. */
interface Place {
  file?: string;
  line?: number;
}

/**
 * The `survivors` that `dismissals` answer, each with the reason of its own dismissal: the dismissals
 * at a place go to the survivors there in turn. A place with fewer dismissals than survivors does not
 * say which survivor is equivalent, so it answers none.
 */
export function dismissedAmong<S extends { file: string; line: number }>(
  survivors: readonly S[],
  dismissals: readonly (Place & { why: string })[],
): (S & { why: string })[] {
  return survivors.flatMap((survivor, index) => {
    const here = (each: Place) => each.file === survivor.file && each.line === survivor.line;
    const given = dismissals.filter(here);
    const own =
      given.length < survivors.filter(here).length
        ? undefined
        : given[survivors.slice(0, index).filter(here).length];
    return own === undefined ? [] : [{ ...survivor, why: own.why }];
  });
}

/** The batch of `ref` and where `ref` is on its path. */
function placeOf(state: State, ref: AttemptRef) {
  const batch = state.batches.get(ref.batchId);
  return { batch, here: placeOnPath(batch, ref.stepId, ref.attempt) };
}

/**
 * Each finished attempt of step `stepId` before the path's index `here`, with its survivors and the
 * finished attempts of the other steps between it and the next attempt of the step, or `here`: the
 * rounds that answer them.
 */
function roundsAfterEarlierAttempts(batch: Batch | undefined, stepId: string, here: number) {
  const path = batch?.path ?? [];
  const brett = [...path.entries()].filter(
    ([index, entry]) => index < here && entry.stepId === stepId,
  );
  return brett.flatMap(([at, entry], position) => {
    const found = batch?.steps.get(entry.stepId)?.attempts.get(entry.attempt);
    if (found?.phase !== 'finished') return [];
    const rounds = path.slice(at + 1, brett[position + 1]?.[0] ?? here).flatMap((each) => {
      const step = batch?.steps.get(each.stepId);
      const attempt = step?.attempts.get(each.attempt);
      return attempt?.phase === 'finished' && step !== undefined
        ? [{ stepId: each.stepId, attempt, route: roundRouteOf(step, each.attempt) }]
        : [];
    });
    return [{ attempt: entry.attempt, survivors: survivorsOf(found.mutants), rounds }];
  });
}

/**
 * `round`, unless the base `merged` was merged in since it: the range from the commit it tested
 * then holds the lines the base brought in, which are not the batch's, so the attempt tests the
 * whole change and keeps no verdict, as a Taster's round does. `isAncestor`
 * asks git whether a commit is on the line to another.
 */
export async function mutantRoundSinceMerge(
  round: MutantRound | undefined,
  merged: string | undefined,
  isAncestor: (commit: string, of: string) => Promise<boolean>,
): Promise<MutantRound | undefined> {
  if (round === undefined || merged === undefined) return round;
  return (await isAncestor(merged, round.commit)) ? round : undefined;
}
