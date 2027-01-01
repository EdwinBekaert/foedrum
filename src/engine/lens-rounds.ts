// The rounds of a lens step: each attempt of it that reviewed, in the order the batch ran
// them, with the dispositions the brewer its findings route brought back wrote. The attempt plan
// gives a later round the earlier ones from it.

import {
  type Disposition,
  dispositionsOf,
  type KeptFinding,
  lensFirst,
  placeOf,
  tastingOf,
} from '../schemas/out-doc.ts';
import { planOf } from '../schemas/plan.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';
import { cutFindingText, sameFinding } from './finding-text.ts';
import {
  type Attempt,
  type Batch,
  inFixRound,
  latestAttempt,
  onFindings,
  roundStartOf,
  type Step,
} from './fold.ts';

/**
 * An outcome of a review: a success with a Taster's verdict, or blocked by findings (`onFindings`).
 */
export const reviewed = (outcome: StepOutcome): boolean => {
  switch (outcome.kind) {
    case 'succeeded': {
      const { output } = outcome;
      const verdict =
        typeof output === 'object' && output !== null && !Array.isArray(output)
          ? output.verdict
          : undefined;
      return verdict === 'approve' || verdict === 'changes';
    }
    case 'failed':
      return onFindings(outcome);
    case 'needs_input':
    case 'cancelled':
      return false;
    default: {
      const unhandled: never = outcome;
      throw new Error(`Unhandled outcome ${JSON.stringify(unhandled)}`);
    }
  }
};

/**
 * The step of the latest review among `before` with a finding at the place of `found`: the one
 * reviewer an answer that no route brought back and that names no step is for.
 */
const raisedBy = (
  batch: Batch,
  before: NonNullable<Batch['path']>,
  { file, line }: Disposition,
): string | undefined =>
  before.findLast(({ stepId, attempt }) => {
    const ran = batch.steps.get(stepId)?.attempts.get(attempt);
    return (
      ran?.phase === 'finished' &&
      reviewed(ran.outcome) &&
      roundFindings(ran).some((each) => each.file === file && each.line === line)
    );
  })?.stepId;

/** One round of a lens step: its attempt, and the dispositions of what its findings brought back. */
export interface LensRound {
  attempt: number;
  ran: Extract<Attempt, { phase: 'finished' }>;
  dispositions: readonly Disposition[];
  /** The step that wrote them, once it did. */
  by?: string;
  /**
   * The places among the round's findings of those its planner was given, once it answered: the ones
   * that ask for a change of the plan, or those a person marked fix. Absent for a round no planner
   * answered, whose brewer was given every finding.
   */
  given?: readonly number[];
}

/** The places among the findings of the round `ran` of `stepId` of those its planner was given. */
const givenPlanner = (batch: Batch, stepId: string, { attempt, ran }: LensRound): number[] => {
  const marked = (batch.fixed ?? []).filter(
    (each) => each.stepId === stepId && each.attempt === attempt,
  );
  const given = (finding: KeptFinding): boolean =>
    marked.length === 0
      ? changesPlan(finding)
      : marked.some((each) => sameFinding(each.finding, finding));
  return roundFindings(ran).flatMap((finding, at) => (given(finding) ? [at] : []));
};

/**
 * The rounds of `stepId` in `batch`, in the order they started, up to attempt `before` when given:
 * each attempt of it that reviewed (`reviewed`), with the dispositions of the attempt a findings
 * route brought back, or of a retry or an answered attempt that continued that one, that are its
 * own: those that name `stepId`, and those that name no step when the route was `stepId`'s. A
 * route of another step of its group carries its findings too. When two steps answer one round,
 * as the Gauger and the step it hands on to do, the round holds both. An attempt no route brought back,
 * as the docs step's after a code round or one a rewind scheduled, adds its answers at the round's
 * findings that none answered: one that names no step only for the reviewer that raised at its
 * place latest (`raisedBy`).
 */
export function lensRounds(batch: Batch, stepId: string, before?: number): LensRound[] {
  const rounds: LensRound[] = [];
  // Where on the path each round started, and each other step's latest attempt so far.
  const startedAt = new Map<LensRound, number>();
  const latestOf = new Map<string, number>();
  // The round each other step's latest attempt answers, the step whose route it came back by, and
  // whether that round tasted since the step's attempt before, while a retry or an answer
  // continues it.
  const answering = new Map<string, { round: LensRound; from: string; since: boolean }>();
  const path = batch.path ?? [];
  for (const [at, { stepId: on, attempt }] of path.entries()) {
    if (on === stepId && attempt === before) break;
    const ran = batch.steps.get(on)?.attempts.get(attempt);
    if (ran === undefined) continue;
    if (on === stepId) {
      if (ran.phase === 'finished' && reviewed(ran.outcome)) {
        const round = { attempt, ran, dispositions: [] };
        rounds.push(round);
        startedAt.set(round, at);
      }
      continue;
    }
    const { route } = ran;
    const latest = rounds.at(-1);
    if (route?.why === 'findings' && latest !== undefined) {
      const since = (startedAt.get(latest) ?? -1) > (latestOf.get(on) ?? -1);
      answering.set(on, { round: latest, from: route.from, since });
    } else if (ran.retry !== true && ran.answered !== true) {
      answering.delete(on);
    }
    latestOf.set(on, at);
    if (ran.phase !== 'finished' || ran.outcome.kind !== 'succeeded') continue;
    const answered = answering.get(on);
    if (answered !== undefined) {
      const { round, from, since } = answered;
      const own = dispositionsOf(ran.outcome.output).filter(
        (found) => (found.step ?? from) === stepId,
      );
      // Another step's route answers only a round of this step that tasted since the brewer it
      // brought back last ran, one of its group's in that round, and only where it names it.
      // Added, never replaced: the Gauger and the code step each answer their own findings of
      // one round, and a lost answer would name a security finding the engine holds back.
      if (from === stepId || (since && own.length > 0)) {
        round.dispositions = [...round.dispositions, ...own];
        round.by = on;
        if (planOf(ran.outcome.output) !== undefined) {
          round.given = givenPlanner(batch, stepId, round);
        }
      }
    } else if (route === undefined && latest !== undefined) {
      // Its answers add to what the round holds: the docs step's about its findings about docs,
      // and those of a brewer a person rewound to about any finding no attempt answered.
      const taken = answeredAt(latest);
      const left = roundFindings(latest.ran).filter((_, at) => !taken.includes(at));
      const own = dispositionsOf(ran.outcome.output).filter(
        (found) =>
          (found.step ?? raisedBy(batch, path.slice(0, at), found)) === stepId &&
          left.some((each) => each.file === found.file && each.line === found.line),
      );
      if (own.length > 0) {
        latest.dispositions = [...latest.dispositions, ...own];
        latest.by ??= on;
      }
    }
  }
  return rounds;
}

/**
 * The round of the latest review of `stepId`, when it approved and the batch went back for findings
 * after it with no review of the step since: a child of a parallel group that found nothing and
 * did not run again. Such a child ran in every round of the batch's latest run until it approved,
 * so its reviews since that run began are its group's rounds. `undefined` for a step whose latest
 * review is of the latest round.
 */
export function keptRound(batch: Batch, stepId: string): number | undefined {
  const rounds = lensRounds(batch, stepId);
  const last = rounds.at(-1);
  if (last?.ran.outcome.kind !== 'succeeded') return undefined;
  const path = batch.path ?? [];
  const placeOf = (attempt: number) =>
    path.findIndex((ref) => ref.stepId === stepId && ref.attempt === attempt);
  // Only a review of the batch's latest run from a recipe choice or a rewind is kept, and only
  // that run's rounds count; a review not on the path is none of them.
  const from = batch.runFrom ?? 0;
  const at = placeOf(last.attempt);
  if (at < from) return undefined;
  const sentBack = path
    .slice(at + 1)
    .some(
      ({ stepId: on, attempt }) =>
        batch.steps.get(on)?.attempts.get(attempt)?.route?.why === 'findings',
    );
  return sentBack ? rounds.filter(({ attempt }) => placeOf(attempt) >= from).length : undefined;
}

/**
 * The findings a round of a Taster's step left: a success's from its out doc, a blocked round's
 * as `step.finished` recorded them.
 */
export const roundFindings = (ran: LensRound['ran']): readonly KeptFinding[] =>
  ran.outcome.kind === 'succeeded'
    ? (tastingOf(ran.outcome.output)?.findings ?? [])
    : (ran.findings?.kept ?? []);

/**
 * Whether a plan lens's finding asks for a change of the plan itself, so that it goes back to its
 * planner; every other one is a note.
 */
export const changesPlan = ({ severity, introduced }: KeptFinding): boolean =>
  introduced && severity !== 'minor';

/** Whether finding `number` of a round names a file of the docs part, as the end recorded it. */
const namesDoc = (ran: LensRound['ran'], number: number): boolean =>
  ran.findings?.ofDocs?.includes(number) === true;

/** The findings of a blocked round that name a doc. */
export const docsFindingsOf = (ran: LensRound['ran']): readonly KeptFinding[] =>
  roundFindings(ran).filter((_, number) => namesDoc(ran, number));

/** The findings of a round but those that name a doc, which the docs step answers. */
export const codeFindingsOf = (ran: LensRound['ran']): readonly KeptFinding[] =>
  roundFindings(ran).filter((_, number) => !namesDoc(ran, number));

/**
 * What ran since the round of `step` (`stepId`) before the one attempt `attempt` is in: the steps
 * whose findings sent a round back, latest first, and whether an attempt named a doc.
 * A round a person's fix answer sent back ends the walk, since the findings they marked went to
 * that round and they ignored the others.
 */
export function findingsSince(
  batch: Batch,
  stepId: string,
  step: Step,
  attempt: number,
): { froms: string[]; named: boolean } {
  const first = roundStartOf(step, attempt);
  const froms: string[] = [];
  let named = false;
  for (const ref of (batch.path ?? []).slice(batch.runFrom ?? 0).toReversed()) {
    if (ref.stepId === stepId) {
      if (roundStartOf(step, ref.attempt) !== first) break;
      continue;
    }
    const ran = batch.steps.get(ref.stepId)?.attempts.get(ref.attempt);
    if (ran?.route?.why === 'findings') {
      if (inFixRound(batch, ref.stepId, ref.attempt)) break;
      froms.push(ran.route.from);
      // The Taster beside Brett: its findings about docs wait for the docs step in this round too.
      if (ran.route.beside !== undefined) froms.push(ran.route.beside);
    }
    named ||= ran?.phase === 'finished' && ran.findings?.ofDocs !== undefined;
  }
  return { froms, named };
}

const fileOf = (file: string | undefined): string | undefined =>
  file === undefined ? undefined : cutFindingText(file);

/**
 * Each of `findings` with the first of `dispositions` at its place not already taken, or none, as
 * the merge brief pairs a disposition with its finding. A blocked round's event keeps a finding's file
 * cut, so both are read as cut.
 */
export const withDispositions = <
  F extends { file?: string | undefined; line?: number | undefined },
>(
  findings: readonly F[],
  dispositions: readonly Disposition[],
): { finding: F; disposition?: Disposition }[] => {
  const left = [...dispositions];
  return findings.map((finding) => {
    const at = left.findIndex(
      ({ file, line }) => fileOf(file) === fileOf(finding.file) && line === finding.line,
    );
    const [disposition] = at < 0 ? [] : left.splice(at, 1);
    return disposition === undefined ? { finding } : { finding, disposition };
  });
};

/**
 * Each finding of `round`, in its order, with the disposition that answered it, or none
 * (`withDispositions`). A planner answers only the findings it was given, so its dispositions are
 * paired with those alone. Everything that says what became of a round's findings reads it here.
 */
export const answeredFindings = ({
  ran,
  dispositions,
  given,
}: Pick<LensRound, 'ran' | 'dispositions' | 'given'>): {
  finding: KeptFinding;
  disposition?: Disposition;
}[] => {
  const findings = roundFindings(ran);
  if (given === undefined) return withDispositions(findings, dispositions);
  const answered = withDispositions(
    given.flatMap((at) => findings[at] ?? []),
    dispositions,
  );
  return findings.map((finding, at) => answered[given.indexOf(at)] ?? { finding });
};

/** The places among the findings of `round` that a disposition answered (`answeredFindings`). */
export const answeredAt = (round: LensRound): number[] =>
  answeredFindings(round).flatMap(({ disposition }, at) => (disposition === undefined ? [] : [at]));

/**
 * How many findings of one step the merge brief lists, and so the most that an approval's mark
 * files as pre-existing.
 */
export const MOST_FINDINGS_LISTED = 10;

/**
 * Whether the finding of `round` at `at` is one its approval only noted: the round sent no round,
 * no disposition answered the finding, since a disposition wins over the approval, and it is no
 * unmet item of the order, which the leftovers issue lists as still missing.
 */
const onlyNoted = (round: LensRound): ((finding: KeptFinding, at: number) => boolean) => {
  const approval = approved(round.ran);
  const answered = answeredAt(round);
  return (finding, at) => approval && finding.unmet === undefined && !answered.includes(at);
};

/**
 * For each finding of `round`, whether only the Taster's own mark leaves it as there before the
 * change: its approval only noted it (`onlyNoted`), and it has `introduced: false`.
 */
export const leftByMark = (round: LensRound): boolean[] => {
  const noted = onlyNoted(round);
  return roundFindings(round.ran).map((finding, at) => !finding.introduced && noted(finding, at));
};

/** Whether a round is an approval, which sends no round: what it raised, it only noted. */
export const approved = ({ outcome }: LensRound['ran']): boolean =>
  outcome.kind === 'succeeded' && tastingOf(outcome.output)?.verdict === 'approve';

/**
 * For each finding of each of `rounds`, whether it is an approval's note about what the change
 * brought in that still stands: its approval only noted it (`onlyNoted`), and no later round
 * raised it again, at the same place by the same lens. A later round is told not to raise a note
 * again, so only its own round still names it. One with no file is never the same as another.
 */
export const standingNotes = (rounds: readonly LensRound[]): boolean[][] =>
  rounds.map((round, nth) => {
    const noted = onlyNoted(round);
    const later = new Set(
      rounds
        .slice(nth + 1)
        .flatMap(({ ran }) => roundFindings(ran))
        .filter(({ file }) => file !== undefined)
        .map(spotOf),
    );
    return roundFindings(round.ran).map(
      (finding, at) => finding.introduced && noted(finding, at) && !later.has(spotOf(finding)),
    );
  });

/** What a later round of a step raises a finding again by: its lens and its place. */
export const spotOf = (finding: KeptFinding): string =>
  JSON.stringify([lensFirst(finding), placeOf(finding)]);

/**
 * Whether a round after the `nth` of `rounds` raised `finding` again, by its lens and place, and
 * settled it: a disposition answered it, the Taster's mark files it (`filed`, of `markedFindings`),
 * or it is an unmet item now. A disposition other than `pre-existing` settles it only when no round
 * after that one raised it again: it files nothing, so the finding would be listed nowhere. Raised
 * again and no more, it leaves the earlier answer standing. One with no file is never the same: no
 * place tells it from another.
 */
export const settledLater = (
  rounds: readonly LensRound[],
  nth: number,
  finding: KeptFinding,
  filed: readonly (readonly boolean[])[],
): boolean => {
  if (finding.file === undefined) return false;
  const same = (each: KeptFinding): boolean => spotOf(each) === spotOf(finding);
  const last = rounds.findLastIndex(({ ran }) => roundFindings(ran).some(same));
  return rounds.slice(nth + 1).some((later, after) => {
    const round = nth + 1 + after;
    return answeredFindings(later).some(
      ({ finding: each, disposition }, at) =>
        same(each) &&
        (disposition?.disposition === 'pre-existing' ||
          (disposition !== undefined && round === last) ||
          filed[round]?.[at] === true ||
          each.unmet !== undefined),
    );
  });
};

/**
 * `leftByMark` of each of `rounds`, the rounds of one step in the order they ran, with a finding
 * a later round raised again, at the same place by the same lens, left to that round: its mark, its
 * disposition or its fix settles the finding, so it is filed and listed once.
 */
export const markedOnce = (rounds: readonly LensRound[]): boolean[][] => {
  const later = new Set<string>();
  return rounds
    .toReversed()
    .map((round) => {
      const marks = leftByMark(round);
      const raised = roundFindings(round.ran).map(spotOf);
      const once = raised.map((same, at) => marks[at] === true && !later.has(same));
      for (const same of raised) later.add(same);
      return once;
    })
    .toReversed();
};

/**
 * The rounds of `stepId`, the round of its latest attempt when that finished and succeeded (`latest`,
 * -1 when none), the marks of each round (`markedOnce`), and those of them the merge brief lists and
 * so files: the brief lists the findings of the latest round, then the marks of the others in round
 * order, ten in all, so a step files at most that many.
 */
export const markedFindings = (batch: Batch, stepId: string) => {
  const rounds = lensRounds(batch, stepId);
  const marks = markedOnce(rounds);
  const step = batch.steps.get(stepId);
  const last = step && latestAttempt(step);
  const succeeded = last?.phase === 'finished' && last.outcome.kind === 'succeeded';
  const latest = succeeded ? rounds.findIndex(({ attempt }) => attempt === last.attempt) : -1;
  let room = MOST_FINDINGS_LISTED - Math.min(MOST_FINDINGS_LISTED, marks[latest]?.length ?? 0);
  const filed = marks.map((round, nth) =>
    round.map((marked, at) => {
      if (!marked) return false;
      if (nth === latest) return at < MOST_FINDINGS_LISTED;
      room -= 1;
      return room >= 0;
    }),
  );
  return { rounds, latest, marks, filed };
};
