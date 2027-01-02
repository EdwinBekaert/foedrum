// The fold: current state from the event log (docs/design/engine/fold.md, invariant I3).
// Pure: no clock, randomness or I/O, and neither the events nor the state passed in are changed.

import { isDeepStrictEqual } from 'node:util';
import { forAPerson } from '../schemas/claude-folder.ts';
import type {
  Answer,
  AskedReview,
  AttemptReads,
  BaselineRecord,
  CheckedPart,
  CheckoutRef,
  CoverageListing,
  Dependency,
  Event,
  FailingPass,
  GravityReading,
  HeadCheck,
  HeardComments,
  MutantPlace,
  MutantRecord,
  OpenFinding,
  OrderRef,
  Origin,
  PlanBlocker,
  PlanOrigin,
  ProgramReport,
  PullRequestOrigin,
  RankPlace,
  Receipt,
  RecordedFindings,
  ReplacedFile,
  RunRecord,
  ScheduleRoute,
  StaleMap,
  StartedSession,
  StuckOption,
  StuckReason,
  Surface,
  SurvivorAnswer,
  UnreportedTests,
  Usage,
  WaitCondition,
  WorktreeRef,
} from '../schemas/events.ts';
import { FixEnd } from '../schemas/fix.ts';
import type { HouseYeastSelection } from '../schemas/house-yeast.ts';
import type { Lesson, ProposalSource } from '../schemas/lesson.ts';
import type { Effort } from '../schemas/models.ts';
import type { BlockerKind, MissingCapability } from '../schemas/out-doc.ts';
import { filedPlanOf } from '../schemas/pilot-panel.ts';
import type { RecipeType } from '../schemas/recipe.ts';
import type { ReviewEnd } from '../schemas/review.ts';
import { StatusRevision } from '../schemas/status-comment.ts';
import type { InfectionVerdict, Question, StepOutcome } from '../schemas/step-outcome.ts';
import { type EffectKey, ISSUE_LEDGER } from '../schemas/store.ts';
import type { SystemMapEntry } from '../schemas/system-map.ts';
import { approvedPlan } from './approved-plan.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { DecisionRow } from './barkeeper.ts';
import {
  breweryIssueOf,
  type Claims,
  claimOrderOf,
  claimsByOrder,
  namesOf,
  orderRefOf,
} from './claim-order-of.ts';
import { effectKey } from './effect-key.ts';
import { same } from './issue-claims.ts';
import { MASH_IN, MASH_OVERRIDE_REASON } from './mash-in.ts';
import { ranIn } from './ran-in.ts';
import { recipeVersion } from './recipes.ts';
import { finishedReviews } from './review-follow-up.ts';
import type { StepFiles } from './step-files.ts';
import { stopFingerprint } from './stop-fingerprint.ts';
import { ApprovedEdits, type RewriteEdit } from './talk-rewrites.ts';
import { barkeepersVia, typedByBarkeeper } from './typed-by.ts';

/** Where a batch is: the board lanes (architecture §4.3), plus cancelled. */
export type Lane =
  /** `routeBy`: the routing deadline. */
  | { kind: 'ordered'; routeBy: string }
  | { kind: 'brewing' }
  | { kind: 'conditioning'; on: WaitCondition; remindAt: string }
  | {
      kind: 'stuck';
      reason: StuckReason;
      options: readonly StuckOption[];
      remindAt: string;
      /** A stop's: the attempts it abandoned, whose cancelled ends it records. */
      stopped?: readonly StoppedAttempt[];
    }
  | { kind: 'on_tap'; pullRequests: readonly string[] }
  | { kind: 'cancelled'; by: string; via: Surface };

/** An attempt a person's stop abandoned. */
export interface StoppedAttempt {
  stepId: string;
  attempt: number;
}

/**
 * A stop of a batch: `order` counts the batch's stops from 1 in the order the fold met them, a
 * reminder of a stop is no stop of its own, and `fingerprint` is the one of its stored reason, worked
 * out as the fold reads the `batch.stuck`: the event stores none.
 */
export interface Stop {
  order: number;
  fingerprint: string;
  reason: StuckReason;
  /** The command that moved the batch on from this stop; absent while the stop is open. */
  resolution?: Resolution;
}

/**
 * The command of a person that resolved a stop: `toStepId` is a rewind's step, and
 * `worked` is absent while it is not yet known, true once the step the batch went on to succeeds,
 * and false when the batch stops again at that step first.
 */
export interface Resolution {
  command: 'retry' | 'skip' | 'answer' | 'recipe' | 'lauter' | 'rewind' | 'approve' | 'cancel';
  toStepId?: string;
  by: string;
  via: Surface;
  worked?: boolean;
}

/**
 * An attempt's session. `idLater`: its agent picks its own id, which came after the start, on this
 * attempt or on the one whose session it resumes.
 */
export type FoldedSession = StartedSession & { idLater?: true };

/** A person's choice that scheduled an attempt. */
export interface Chosen {
  option: 'lauter';
  by: string;
  via: Surface;
}

/** What a prove attempt proves: a proposal of a list, and the attempt of an earlier batch it runs again. */
export interface Proof {
  proposal: string;
  source: ProposalSource;
}

/** A person's continue that approved the source issue of a prove attempt up to `upTo`. */
export interface ProofApproval {
  upTo: string;
  by: string;
  via: Surface;
}

/** The broken files a batch runs other versions of, and from where that answer came. */
export interface Replaced {
  readonly files: readonly ReplacedFile[];
  readonly via: Surface;
}

/** The answer that picked other versions of a repository's broken files, for the files it was given for. */
export interface Replacement {
  readonly digest: string;
  readonly paths: ReadonlySet<string>;
  readonly via: Surface;
  /** The batch that gave the answer: its events hold it, so rack keeps that batch. */
  readonly batchId?: string;
}

/**
 * An attempt that had not finished when its batch got Stuck is `abandoned`: whatever
 * the batch does next, it schedules new attempts, and the abandoned one never starts or finishes.
 */
export type Attempt =
  | {
      phase: 'scheduled';
      attempt: number;
      deadlineAt: string;
      route?: ScheduleRoute;
      /** Scheduled because the attempt before it failed. */
      retry?: true;
      /** Scheduled because a human answered the questions of the attempt before it. */
      answered?: true;
      /** Scheduled by a resume in place of an attempt of a rewind's or a fix answer's round, so in it. */
      rewound?: true;
      /** The recipe its batch brewed when it was scheduled; absent without one. */
      recipe?: string;
      /** That recipe's type, when its choice recorded one. */
      recipeType?: RecipeType;
      /** The base its batch recorded when it was scheduled: a later choice may record another. */
      base?: string;
      /** Whether its repository's own files counted then, as the batch had recorded. */
      projectFiles?: boolean;
      /** The files of the repository it ran other versions of, as the batch had recorded. */
      replaced?: Replaced;
      /** Scheduled by a person's lauter, who chose it and from where. */
      chosen?: Chosen;
      /** A prove attempt's: what it proves, recorded before it starts. */
      proof?: Proof;
      /** With a proof: how many attempts of the batch had started, which dates it against its list's. */
      proofAfter?: number;
      /** With a proof: a person's continue that approved its source issue, as it was up to `upTo`. */
      proofApproved?: ProofApproval;
      abandoned?: true;
      /** Abandoned by a person's stop: it counts against no retry. */
      stopped?: true;
    }
  | {
      phase: 'started';
      attempt: number;
      deadlineAt: string;
      /** When the engine started it, as its step.started said. */
      startedAt: string;
      route?: ScheduleRoute;
      /** Scheduled because the attempt before it failed. */
      retry?: true;
      /** Scheduled because a human answered the questions of the attempt before it. */
      answered?: true;
      /** Scheduled by a resume in place of an attempt of a rewind's or a fix answer's round, so in it. */
      rewound?: true;
      /** The recipe its batch brewed when it was scheduled; absent without one. */
      recipe?: string;
      /** That recipe's type, when its choice recorded one. */
      recipeType?: RecipeType;
      /** The base its batch recorded when it was scheduled: a later choice may record another. */
      base?: string;
      /** Whether its repository's own files counted then, as the batch had recorded. */
      projectFiles?: boolean;
      /** The files of the repository it ran other versions of, as the batch had recorded. */
      replaced?: Replaced;
      /** Scheduled by a person's lauter, who chose it and from where. */
      chosen?: Chosen;
      proof?: Proof;
      proofAfter?: number;
      proofApproved?: ProofApproval;
      session?: FoldedSession;
      worktree?: WorktreeRef;
      /** A Brewery order's read-only attempt's, in place of a worktree. */
      checkouts?: readonly CheckoutRef[];
      /** The commits the other repositories' recipes are listed at. */
      bases?: readonly { repo: string; commit: string }[];
      /** A brewer's: the files its session reads. */
      files?: StepFiles;
      /**
       * The kept answers as it recorded those commits or its checkouts: its lists are read with
       * these, so a later answer changes nothing its out doc is held to.
       */
      replacements?: State['replacements'];
      /** An interactive step's: when its session opened, a person's wait. */
      interactiveSince?: string;
      /** Since when it waits for an evaluation issue; its deadline does not run out meanwhile. */
      waitingSince?: string;
      /** The digests of what it read, recorded as it ended. */
      read?: AttemptReads;
      abandoned?: true;
      /** When the Stuck that abandoned it was recorded: where its brewed time ends. */
      abandonedAt?: string;
      /** Abandoned by a person's stop: it counts against no retry. */
      stopped?: true;
      /** Abandoned because it passed its deadline or stalled: a retry resumes its session. */
      limitStopped?: true;
    }
  | {
      phase: 'finished';
      attempt: number;
      deadlineAt: string;
      /** When the engine started and ended it, as its two events said. */
      startedAt: string;
      finishedAt: string;
      route?: ScheduleRoute;
      /** Scheduled because the attempt before it failed. */
      retry?: true;
      /** Scheduled because a human answered the questions of the attempt before it. */
      answered?: true;
      /** Scheduled by a resume in place of an attempt of a rewind's or a fix answer's round, so in it. */
      rewound?: true;
      /** The recipe its batch brewed when it was scheduled; absent without one. */
      recipe?: string;
      /** That recipe's type, when its choice recorded one. */
      recipeType?: RecipeType;
      /** The base its batch recorded when it was scheduled: a later choice may record another. */
      base?: string;
      /** Whether its repository's own files counted then, as the batch had recorded. */
      projectFiles?: boolean;
      /** The files of the repository it ran other versions of, as the batch had recorded. */
      replaced?: Replaced;
      /** Scheduled by a person's lauter, who chose it and from where. */
      chosen?: Chosen;
      proof?: Proof;
      proofAfter?: number;
      proofApproved?: ProofApproval;
      session?: FoldedSession;
      worktree?: WorktreeRef;
      /** A Brewery order's read-only attempt's, in place of a worktree. */
      checkouts?: readonly CheckoutRef[];
      /** The commits the other repositories' recipes are listed at, kept from its start. */
      bases?: readonly { repo: string; commit: string }[];
      /** The files its session read, kept from its start. */
      files?: StepFiles;
      /** The kept answers its lists were read with, kept from its start. */
      replacements?: State['replacements'];
      /** An interactive step's: when its session opened, kept from its start. */
      interactiveSince?: string;
      /** The digests of what it read. */
      read?: AttemptReads;
      outcome: StepOutcome;
      /** Its runner read an out doc, kept on the state branch: a failed attempt's line links it. */
      outDoc?: true;
      /** The tip of the branch it succeeded or ended blocked on findings on, where its step's commits end. */
      tip?: string;
      usage?: Usage;
      /** A check step's gravity readings, or a brewer's setup's. */
      readings?: readonly GravityReading[];
      /** What a check step's uncovered-line check did not measure. */
      coverage?: CoverageListing;
      /** What the agent's program reported as its session started, when it did. */
      claude?: ProgramReport;
      /** What a brewer's attempt took, once its stream was read. */
      receipt?: Receipt;
      /** What a brewer's attempt that did not succeed did. */
      runRecord?: RunRecord;
      /** The house-yeast rules it was given and those a budget cut, which a learning list reads. */
      houseYeast?: HouseYeastSelection;
      /** The highest comment id per issue its prompt told it. */
      commentsHeard?: readonly HeardComments[];
      /** What its out doc handed over: proposals a person reads, in no later prompt. */
      handover?: readonly string[];
      /** The capabilities its out doc reported missing. */
      missing?: readonly MissingCapability[];
      /** Stopped when its batch's pause reached its stopAt: it counts against no retry. */
      paused?: true;
      /** Stopped by a person: it counts against no retry, and a retry resumes it. */
      stopped?: true;
      /** Met a limit or a refused key with a backup to go on with: it counts against no retry. */
      movedOn?: true;
      /** No agent of its backup chain could serve, so it never ran. */
      unserved?: true;
      /** A survivor round the red proof refused for killing none, which the batch went on past. */
      wentOn?: true;
      /** A blocking Brett attempt whose survivors the batch only recorded, and went on past. */
      survivorsNoted?: true;
      /** A blocking Brett attempt whose survivors its step's next attempt runs again. */
      survivorsSentPast?: true;
      /** A routed Taster's findings, whatever its verdict. */
      findings?: RecordedFindings;
      /** A check step's: the test map it found stale without failing for it. */
      staleMap?: StaleMap;
      /** A check step's: the tests the Gauger named that its run's reports hold under no name. */
      unreported?: UnreportedTests;
      /** A Brett attempt's mutants, with what the engine's runs found. */
      mutants?: readonly MutantRecord[];
      /** The mutants of the round before whose verdict it dropped, their line gone. */
      droppedMutants?: readonly MutantPlace[];
      /** A red proof's: the survivors no test killed in a round its own red test proved. */
      survivorsLeft?: readonly MutantRecord[];
      /** The claims of its out doc that a test file catches a survivor, with what the engine found. */
      survivorAnswers?: readonly SurvivorAnswer[];
      /** A Brett attempt's unmutated runs, in the order they ran. */
      baselines?: readonly BaselineRecord[];
    };

export interface Input {
  by: string;
  via: Surface;
  answers: readonly Answer[];
  /** The attempt whose questions it answers: the step's latest when it came. */
  attempt: number;
  /** What the person added to the answers, for the session that resumes. */
  note?: string;
  /**
   * The step's latest attempt at the first `foedrum mash --override` after an answer to the
   * Innkeeper: that attempt may be given it, no later one.
   */
  cutAt?: number;
}

export interface Step {
  id: string;
  /** By attempt number. */
  attempts: ReadonlyMap<number, Attempt>;
  inputs: readonly Input[];
  /**
   * The reviews the retry, the answered attempt or the findings round `n` of a review round took on,
   * by `n`: recorded while the round brewed and not acted on yet. Absent for an attempt
   * that took none.
   */
  joined?: ReadonlyMap<number, { pullRequest: string; reviews: readonly number[] }>;
  /**
   * The attempt that last ran it anew: its first after a recipe choice or a rewind, unless a
   * panel sent it back, which adds to what it did before; absent while none has.
   */
  anewAt?: number;
  /**
   * The steps that had an attempt under way when one of this step's was scheduled: other children of
   * its parallel group, whatever the recipe file says since. Absent while there were none.
   */
  beside?: readonly string[];
}

/** How a blocked out doc's failure reason starts, by its blocker kind. */
export const blockedBy = (kind: BlockerKind): string => `blocked (${kind}): `;

/** How a routed Taster's blocked summary starts. */
export const ASKS_CHANGES = 'the Taster asks for changes';

/** Whether `outcome` is a blocked out doc's on findings: a routed Taster's. */
export const onFindings = (outcome: StepOutcome): boolean =>
  outcome.kind === 'failed' &&
  !outcome.retryable &&
  outcome.reason.startsWith(blockedBy('findings'));

/**
 * Whether `batch` is done: cancelled, or on tap with pull requests that all ended. A split
 * order on tap has none, and its rows change as its sub-orders merge. Nothing moves a batch out of
 * this: `admit` refuses a check, a send back or a stop of an ended pull request.
 */
export const batchEnded = (batch: Batch): boolean =>
  batch.lane.kind === 'cancelled' ||
  (batch.lane.kind === 'on_tap' &&
    batch.lane.pullRequests.length > 0 &&
    unendedPullRequests(batch).length === 0);

/** The pull requests of an on-tap batch with no recorded end: those a merge may have ended. */
export const unendedPullRequests = ({ lane, pullRequestEnds }: Batch): readonly string[] =>
  lane.kind === 'on_tap'
    ? lane.pullRequests.filter((url) => pullRequestEnds?.[url] === undefined)
    : [];

/** Whether `attempt`'s deadline is held: it waits for an evaluation issue. */
export const deadlineHeld = (attempt: Attempt | undefined): boolean =>
  attempt?.phase === 'started' && attempt.waitingSince !== undefined;

/** Where `{stepId, attempt}` is on the batch's path; -1 when it never started. */
export const placeOnPath = (batch: Batch | undefined, stepId: string, attempt: number): number =>
  (batch?.path ?? []).findIndex((each) => each.stepId === stepId && each.attempt === attempt);

/** The attempt of `step` with the highest number, if it has one: the step's latest (I2). */
export const latestAttempt = (step: Step): Attempt | undefined =>
  step.attempts.get(Math.max(...step.attempts.keys()));

/**
 * The latest attempt of `step` when it runs: neither finished nor abandoned by Stuck (I2).
 */
export const runningAttempt = (step: Step): Exclude<Attempt, { phase: 'finished' }> | undefined => {
  const latest = latestAttempt(step);
  return latest === undefined || latest.phase === 'finished' || latest.abandoned === true
    ? undefined
    : latest;
};

/**
 * The attempts of `step` under way, in their order: its running attempt, and each prove attempt
 * neither finished nor abandoned, since those run side by side.
 */
export const attemptsUnderWay = (step: Step): Exclude<Attempt, { phase: 'finished' }>[] => {
  const latest = runningAttempt(step);
  return [...step.attempts.values()].flatMap((each) =>
    each.phase !== 'finished' &&
    each.abandoned !== true &&
    (each === latest || each.proof !== undefined)
      ? [each]
      : [],
  );
};

/** The attempt of `step` with the highest number below `n`, if any: the one attempt `n` follows. */
export const attemptBefore = (step: Step, n: number): Attempt | undefined =>
  step.attempts.get(Math.max(...[...step.attempts.keys()].filter((each) => each < n)));

/**
 * The route that scheduled the round attempt `n` of `step` is in: its own, or for a retry, or an
 * answer, that of the attempt it retries or answers, which it starts as.
 */
export const roundRouteOf = (step: Step, n: number): ScheduleRoute | undefined =>
  step.attempts.get(roundStartOf(step, n))?.route;

/**
 * The number of the attempt that started the round attempt `n` of `step` is in: `n` itself, or
 * for a retry, or an answer, that of the attempt it retries or answers.
 */
export const roundStartOf = (step: Step, n: number): number => {
  let start = n;
  let attempt = step.attempts.get(start);
  while (attempt?.retry === true || attempt?.answered === true) {
    start -= 1;
    attempt = step.attempts.get(start);
  }
  return start;
};

/** What the attempts of the round that began at `start` took on, up to attempt `last`. */
const joinedOf = (step: Step, start: number, last: number) =>
  [...(step.joined ?? [])]
    .filter(([n]) => n <= last && roundStartOf(step, n) === start)
    .map(([, joined]) => joined);

/** The reviews the attempts of the round that began at `start` took on, up to attempt `last`. */
const joinedIn = (step: Step, start: number, last: number): number[] =>
  joinedOf(step, start, last).flatMap(({ reviews }) => reviews);

/** The reviews the round attempt `n` of `step` is in took on, up to attempt `n`. */
export const joinedUpTo = (step: Step, n: number): number[] =>
  joinedIn(step, roundStartOf(step, n), n);

/** The reviews every attempt of the round that began at attempt `start` of `step` took on. */
export const joinedOfRound = (step: Step, start: number): number[] =>
  joinedIn(step, start, Number.POSITIVE_INFINITY);

/** The pull request of the reviews the round attempt `n` of `step` is in took on, up to `n`. */
export const joinedPullRequestOf = (step: Step, n: number): string | undefined =>
  joinedOf(step, roundStartOf(step, n), n)[0]?.pullRequest;

/**
 * The reviews the findings rounds took on that came after the attempt at place `at` on the path of
 * `batch`, up to the next round sent back from the pull request: those of a review round that a
 * Taster's findings sent back before its push. The attempts of the round
 * at `at` itself, its retries and answers, are not another round.
 */
export const joinedAfter = (batch: Batch, at: number): number[] => {
  const ids: number[] = [];
  for (const { stepId, attempt } of (batch.path ?? []).slice(at + 1)) {
    const step = batch.steps.get(stepId);
    if (step === undefined) continue;
    const route = roundRouteOf(step, attempt);
    if (route?.why === 'pull_request' && roundStartOf(step, attempt) === attempt) break;
    if (route?.why === 'findings') ids.push(...(step.joined?.get(attempt)?.reviews ?? []));
  }
  return ids;
};

/** The ids of the reviews of pull request `url` that the attempts of `step` took on. */
export const actedOnAt = (step: Step, url: string): ReadonlySet<number> => {
  const ids = new Set<number>();
  for (const { route } of step.attempts.values()) {
    if (route?.why !== 'pull_request' || route.pullRequest !== url) continue;
    for (const id of route.reviews ?? []) ids.add(id);
  }
  for (const { pullRequest, reviews } of step.joined?.values() ?? []) {
    if (pullRequest === url) for (const id of reviews) ids.add(id);
  }
  return ids;
};

/**
 * The ids of the reviews that have sent `batch` back from its pull request `url`, or that a retry,
 * an answer or a findings round of a review round took on.
 */
export const actedOn = (batch: Batch, url: string): ReadonlySet<number> =>
  new Set([...batch.steps.values()].flatMap((step) => [...actedOnAt(step, url)]));

/**
 * The route of the review round `route` of `stepId` belongs to: its own, when it was sent
 * back for reviews; for a findings route, the nearest round sent back from the pull request before it
 * on the path of the latest run, when that was one sent back to the same step: the round's
 * Taster sent its Cellarman back before the push. A findings round of another step, the Gauger's, takes
 * none on, and neither does one after a rewind or a recipe choice, which ran the change again.
 */
const reviewRoundOf = (batch: Batch, stepId: string, route: ScheduleRoute | undefined) => {
  const round = route?.why === 'findings' ? nearestPullRequestRound(batch, stepId) : route;
  return round?.why === 'pull_request' && round.cause === 'review' ? round : undefined;
};

/**
 * The route of the latest round sent back from a pull request to `stepId` on the path of `batch` since
 * its latest rewind or recipe choice, if the latest round sent back from a pull request was to it.
 */
const nearestPullRequestRound = (batch: Batch, stepId: string): ScheduleRoute | undefined => {
  for (const each of (batch.path ?? []).slice(batch.runFrom ?? 0).reverse()) {
    const step = batch.steps.get(each.stepId);
    const route = step === undefined ? undefined : roundRouteOf(step, each.attempt);
    if (route?.why === 'pull_request') return each.stepId === stepId ? route : undefined;
  }
  return undefined;
};

/**
 * The reviews a retry, or an answered attempt, or a findings round, scheduled on `step` takes on:
 * when the round it belongs to was sent back for reviews, the latest record's reviews no
 * round has acted on, which the intake recorded while the round brewed.
 */
const joinedBy = (
  batch: Batch,
  step: Step,
  continues: boolean,
  scheduled: ScheduleRoute | undefined,
): { pullRequest: string; reviews: number[] } | undefined => {
  // A fresh attempt takes none on, but a findings round: a review round's own route names its reviews.
  const sent = continues
    ? roundRouteOf(step, Math.max(0, ...step.attempts.keys()))
    : scheduled?.why === 'findings'
      ? scheduled
      : undefined;
  const route = reviewRoundOf(batch, step.id, sent);
  if (route === undefined) return undefined;
  const { pullRequest } = route;
  const acted = actedOn(batch, pullRequest);
  const reviews = (batch.pullRequestReviews?.[pullRequest]?.reviews ?? [])
    .map(({ id }) => id)
    .filter((id) => !acted.has(id));
  return reviews.length === 0 ? undefined : { pullRequest, reviews };
};

/**
 * Whether the round attempt `n` of `stepId` is the round that `scheduled` started, where an attempt
 * a resume scheduled in place of another counts as that one.
 */
const inRoundOf = (
  batch: Batch,
  stepId: string,
  n: number,
  scheduled: { stepId: string; attempt: number } | undefined,
): boolean => {
  const step = batch.steps.get(stepId);
  if (step === undefined || scheduled?.stepId !== stepId) return false;
  let start = roundStartOf(step, n);
  while (step.attempts.get(start)?.rewound === true) start = roundStartOf(step, start - 1);
  return start === scheduled.attempt;
};

/**
 * Whether the round attempt `n` of `stepId` is in is the one the latest rewind scheduled: a
 * resume's attempt in its place counts as part of it.
 */
export const inRewindRound = (batch: Batch, stepId: string, n: number): boolean =>
  inRoundOf(batch, stepId, n, batch.rewindAttempt);

/**
 * Whether attempt `n` of `stepId` is the one the latest rewind scheduled or a later attempt of that
 * step: a later rewind, to this step or another, ends it.
 */
export const sinceRewind = (batch: Batch, stepId: string, n: number): boolean =>
  batch.rewindAttempt?.stepId === stepId && n >= batch.rewindAttempt.attempt;

/**
 * Whether the round attempt `n` of `stepId` is in is the one a person's fix answer scheduled: a
 * resume's attempt in its place counts as part of it, as in a rewind's.
 */
export const inFixRound = (batch: Batch, stepId: string, n: number): boolean =>
  inRoundOf(batch, stepId, n, batch.fixing?.scheduled);

/**
 * The recipe an attempt was scheduled under, which its batch may have left since; its
 * batch's recipe for an attempt that recorded none, undefined without either.
 */
export const attemptRecipeOf = (state: State, ref: AttemptRef): string | undefined => {
  const batch = state.batches.get(ref.batchId);
  return batch?.steps.get(ref.stepId)?.attempts.get(ref.attempt)?.recipe ?? batch?.recipe?.name;
};

/** What the attempt `ref` proves; undefined for an attempt that proves nothing. */
export const proofOf = (state: State, ref: AttemptRef): Proof | undefined =>
  state.batches.get(ref.batchId)?.steps.get(ref.stepId)?.attempts.get(ref.attempt)?.proof;

/**
 * The attempt whose brewer `ref` runs: the attempt a prove attempt proves, which runs its own
 * step's none, else `ref` itself.
 */
export const brewerRefOf = (state: State, ref: AttemptRef): AttemptRef => {
  const proof = proofOf(state, ref);
  return proof === undefined
    ? ref
    : { batchId: proof.source.batch, stepId: proof.source.step, attempt: proof.source.attempt };
};

/**
 * The type of the recipe `attemptRecipeOf` names, as its choice recorded it; undefined when that
 * choice recorded no type.
 */
export const attemptRecipeTypeOf = (state: State, ref: AttemptRef): RecipeType | undefined => {
  const batch = state.batches.get(ref.batchId);
  const attempt = batch?.steps.get(ref.stepId)?.attempts.get(ref.attempt);
  return attempt?.recipe === undefined ? batch?.recipe?.type : attempt.recipeType;
};

/**
 * The findings a person's answer to a findings stop marked fix, the step that stopped,
 * what the person wants from the round they send back, and the attempt that round scheduled.
 * `later`: the code findings that wait for the Gauger's round, which `findings` holds, to succeed;
 * the code round they then go to is the next one scheduled.
 */
export interface Fixing {
  stepId: string;
  findings: readonly OpenFinding[];
  later?: readonly OpenFinding[];
  note?: string;
  /** Set when the Barkeeper gave the answer. */
  via?: Surface;
  scheduled?: { stepId: string; attempt: number };
}

/** A finding a person's answer to a findings stop marked ignore, at the step that stopped. */
export interface Ignored {
  stepId: string;
  by: string;
  /** Set when the Barkeeper gave the answer. */
  via?: Surface;
  finding: OpenFinding;
}

/**
 * A finding a person's answer to a findings stop marked fix, with the step and attempt that raised
 * it and the word the person gave it; none when they gave it none.
 */
export interface Fixed {
  stepId: string;
  attempt: number;
  finding: OpenFinding;
  word?: 'context' | 'call' | 'engine';
}

/**
 * An entry of the batch's decisions list, in the order a person gave it, with who typed it and from
 * where: an answer to a brewer's question (the step and attempt that asked, the question as asked,
 * why it blocked and the answer), the note given with an answer, the note given with a rewind, or a
 * rewind with no note, which says nothing to a brewer and takes no number. Every later attempt of
 * the batch reads the first three as settled (docs/design/recipes/brewers.md).
 */
export type Decision = { by: string; via: Surface } & (
  | {
      how: 'answer';
      stepId: string;
      attempt: number;
      q: string;
      whyBlocking: string;
      answer: string;
    }
  | { how: 'answer-note'; note: string }
  | { how: 'rewind-note'; toStepId: string; note: string }
  | { how: 'rewind'; toStepId: string }
);

export interface Rewind {
  toStepId: string;
  by: string;
  via: Surface;
  shas: Readonly<Record<string, string>>;
  /** What the person wants from the step, when the rewind gave a note. */
  note?: string;
  /** How many attempts of the batch's path started before it; absent while none had. */
  ranBefore?: number;
}

/** What a driver's passes failed on, in which it failed last, and since when. */
export interface Failing {
  pass: FailingPass;
  summary: string;
  since: string;
}

/** Whether a lane is Stuck on failing, whose reason says the batch's mark itself. */
export const stuckOnFailing = (lane: Lane | undefined): boolean =>
  lane?.kind === 'stuck' && lane.reason.kind === 'failing';

/** A person's handover of a batch from the driver `from` to `to`. */
export interface Takeover {
  by: string;
  via: Surface;
  from: string;
  to: string;
  /** When `from`'s lease would have expired: no effect of the batch is applied before it. */
  until: string;
  /** The step whose session `to` resumes, whose run `from` stops. */
  resumes?: string;
}

/**
 * Where a batch's task tree is: the branch of its latest attempt that succeeded with a
 * worktree, the commits of its latest rewind, or the commit of a small fix pushed to its pull
 * request after the first `after` attempts of its path; whichever was recorded last.
 */
export type TaskTree =
  | { kind: 'attempt'; stepId: string; attempt: number; repo: string }
  | { kind: 'rewound'; shas: Readonly<Record<string, string>> }
  | { kind: 'fixed'; repo: string; commit: string; after: number };

/**
 * The commit a batch started from in a repository: the worktree's commit of its first
 * attempt there that succeeded, in the order the finishes came, or of its first attempt there
 * while none has (`succeeded` false).
 */
export interface BatchStart {
  commit: string;
  succeeded: boolean;
}

/**
 * What a person's answer or command taught about the Brewery, kept for the `learnings` input:
 * the signs of a wrong recipe and an answered list of proposals.
 */
export type Taught =
  /** An answer chose a recipe other than the one the question recommended. */
  | {
      kind: 'not-suggested';
      stepId: string;
      recipe: string;
      suggested: string;
      questions: readonly Question[];
      /** Set when the Barkeeper chose it. */
      via?: Surface;
    }
  /** A recipe command changed the recipe `was`; `via` is set when the Barkeeper typed it. */
  | { kind: 'recipe-command'; recipe: string; was: string; via?: Surface }
  /** A findings route ran out of rounds with `open` findings. */
  | { kind: 'rounds-out'; stepId: string; open: readonly OpenFinding[] }
  /** An answer to the list of `proposals`, as the question numbered them, accepting `accepted`. */
  | {
      kind: 'list';
      stepId: string;
      proposals: readonly string[];
      /** The id and sources of each proposal, in the order of `proposals`. */
      lessons: readonly Lesson[];
      accepted: readonly number[];
      /** How many batches the store held when the list was answered. */
      answeredAt: number;
      /** Set when the Barkeeper answered it. */
      via?: Surface;
    };

/** The Stuck reason of a batch that waits for an answer to a step's questions; none otherwise. */
export const askingOf = (
  lane: Lane | undefined,
): Extract<StuckReason, { kind: 'needs_input' }> | undefined =>
  lane?.kind === 'stuck' && lane.reason.kind === 'needs_input' ? lane.reason : undefined;

/**
 * What a person's choice of `recipe` teaches: a choice no question asked (`askedBy` is absent) is a
 * recipe command, which teaches only when it changes `before`'s recipe; an answer that differs from
 * the recommendation is one the question's step did not expect, and an answer with none teaches
 * nothing.
 */
const choiceTaught = (
  before: Batch,
  recipe: string,
  askedBy: string | undefined,
  suggested: string | undefined,
  via: Surface,
): Taught[] => {
  if (askedBy === undefined) {
    return before.recipe === undefined || before.recipe.name === recipe
      ? []
      : [{ kind: 'recipe-command', recipe, was: before.recipe.name, ...barkeepersVia(via) }];
  }
  if (suggested === undefined) {
    return [];
  }
  const asking = askingOf(before.lane);
  return asking === undefined || suggested === recipe
    ? []
    : [
        {
          kind: 'not-suggested',
          stepId: asking.stepId,
          recipe,
          suggested,
          questions: asking.questions,
          ...barkeepersVia(via),
        },
      ];
};

/** `batch`'s `taught` with `more` after it; nothing to set when `more` is empty. */
const taughtMore = (
  { taught }: { taught?: readonly Taught[] },
  more: readonly Taught[],
): { taught?: readonly Taught[] } =>
  more.length === 0 ? {} : { taught: [...(taught ?? []), ...more] };

export interface Batch {
  id: string;
  /** The issue this batch brews: an order or a sub-order. */
  issue: number;
  /** The target repository of a claimed issue; absent for a Brewery issue. */
  repo?: string;
  parentBatchId?: string;
  /** The plan entry a sub-order's batch was ordered from. */
  plan?: PlanOrigin;
  /**
   * The reason of that entry's `"testFirst": false`, which the approval signed: the batch skips its
   * recipe's test-first steps. Read from the recorded plan, never from an event of its own.
   */
  testFirstOff?: string;
  /** It recorded its order's breakdown: an approved plan it applied. */
  decomposed?: true;
  /** When it was ordered; absent for an order that did not record it. */
  orderedAt?: string;
  /** The title its claimed target issue had when the intake claimed it; absent otherwise. */
  claimedTitle?: string;
  /** The pull request it claimed with `foedrum pr`, as it stood then; absent otherwise. */
  claimedPullRequest?: PullRequestOrigin;
  /**
   * The commit of its repository's base that the latest choice of its recipe recorded, where its
   * first attempt starts; absent for an order with no single repository.
   */
  base?: string;
  /**
   * Whether its repository's own files counted when the latest choice of its recipe recorded `base`:
   * the batch reads them at that commit for as long as it runs. Absent where none was recorded.
   */
  projectFiles?: boolean;
  /** The broken files of its repository it runs other versions of, as its choice recorded. */
  replaced?: Replaced;
  /** The last comment on its Brewery issue whose reply answered about broken files. */
  reply?: number;
  /**
   * When it last went Stuck, was reminded of it or was cancelled: an attempt it stopped never
   * finishes.
   */
  stoppedAt?: string;
  /** Every stop it made, in the order the fold met them, without reminders; absent before one. */
  stops?: readonly Stop[];
  /**
   * The Barkeeper's latest pick, for the stop whose `order` is `stop`, so a later stop of the batch
   * has none; absent before the first.
   */
  pick?: Pick<
    Extract<Event, { type: 'barkeeper.picked' }>,
    'kind' | 'command' | 'answer' | 'reason'
  > & { stop: number | undefined };
  /** Who ordered it by hand, which approves its issue as it was then. */
  orderedBy?: string;
  /** Up to when a person's "continue" approved its claimed issue; absent before one. */
  approvedUpTo?: string;
  /** The changes of its issue a rewrite or `ticket size` made, which count as approved. */
  approvedEdits?: readonly RewriteEdit[];
  /**
   * The parts of its claimed issue the secret scan passed or a person kept, each as it stood at its
   * time, in the order they were recorded; absent before one (`checkedParts`, order-secrets.ts).
   */
  checkedParts?: readonly CheckedPart[];
  /** The latest refused push a person let go, for its exact commit; absent before one. */
  pushAllowed?: { stepId: string; commit: string; why: string; by: string; via: Surface };
  /** How many times a person's retry pushed a push the remote refused or a branch another pull request holds once more; absent before one. */
  pushRetries?: number;
  /** What chose the recipe; a human's choice also records who issued it and from where. */
  recipe?: { name: string; reason: string; type?: RecipeType } & (
    | { source: 'label' | 'router' }
    | { source: 'human'; by: string; via: Surface; askedBy?: string; suggested?: string }
  );
  /** Whose file `recipe` is, where its choice recorded one: each version's limit is its own. */
  recipeOrigin?: Origin;
  /**
   * How many times a person chose each recipe in it, by name, so a choice back to an earlier recipe
   * labels the issue again; absent while no person chose one.
   */
  humanChoices?: ReadonlyMap<string, number>;
  /** What its answers and commands taught, in the order they came; absent while nothing did. */
  taught?: readonly Taught[];
  lane: Lane;
  steps: ReadonlyMap<string, Step>;
  /** The steps whose latest record is a skip; absent while none is. */
  skipped?: ReadonlySet<string>;
  /** The line the status comment says of a skipped step, by step; absent while none has one. */
  skipNotes?: ReadonlyMap<string, string>;
  /**
   * Why the batch passed over each step whose earlier run stands, until the step is scheduled
   * again; absent while there is none.
   */
  stands?: ReadonlyMap<string, string>;
  /**
   * The steps a person's skip went past that had not passed, with the latest attempt each had then,
   * none when it never ran; absent while there were none.
   */
  skips?: ReadonlyMap<string, number | undefined>;
  /** Of `skips`, those the Barkeeper's skip went past, with where that came from. */
  skipVia?: ReadonlyMap<string, Surface>;
  /** Its status comment showed it ended, and a text that differs later is no reason to edit it. */
  endShown?: true;
  rewinds: readonly Rewind[];
  /** The person's decisions and rewinds, in the order they came; absent while there were none. */
  decisions?: readonly Decision[];
  /**
   * The decisions the answers just received make, which the `batch.resumed` that follows them adds
   * unless it accepts proposals; absent before the first answer.
   */
  pendingAnswers?: readonly Decision[];
  /** What its latest answer to a findings stop sent back for a fix; absent before one. */
  fixing?: Fixing;
  /** Every finding a person ignored in an answer to a findings stop; absent while none was. */
  ignored?: readonly Ignored[];
  /** Every finding a person marked fix in an answer to a findings stop; absent while none was. */
  fixed?: readonly Fixed[];
  /**
   * The latest attempt of each step blocked by its findings when a person answered a findings stop,
   * which a later skip does not go past: its findings were answered. Absent before one.
   */
  answered?: ReadonlyMap<string, number>;
  /**
   * The latest attempt of each step whose own stop a person skipped or answered the findings of, so
   * its survivors are theirs; absent before one. `skips` and `answered` mark every step left open at
   * a stop, one the batch had gone past too.
   */
  decided?: ReadonlyMap<string, number>;
  /** Its latest handover from one driver to another; absent while it had none. */
  takeover?: Takeover;
  /** A driver's passes failed on it for an hour and have not since gone clean. */
  failing?: Failing;
  /** Its task tree; absent while it is the repository's base. */
  taskTree?: TaskTree;
  /**
   * Where it started, by repository in lower case (GitHub names are case-insensitive); absent
   * while no attempt of it recorded a worktree. Kept in the order of the events, which the steps
   * do not follow: a recipe change or a route back runs an earlier step again later.
   */
  starts?: Readonly<Record<string, BatchStart>>;
  /** How each of its pull requests ended that has ended, by URL; absent while none has. */
  pullRequestEnds?: Readonly<Record<string, 'merged' | 'closed'>>;
  /** When its latest pull request ended; absent while none has. */
  pullRequestEndedAt?: string;
  /** Its attempts in the order they started, across its steps; absent while none has. */
  path?: readonly PathAttempt[];
  /**
   * How many attempts of its path started before its latest recipe choice or rewind, which ran it
   * again from a step: a group's round back before it leaves no child out, and a round before it
   * counts in no kept Taster's round; absent while none had started then.
   */
  runFrom?: number;
  /**
   * The first attempt number of each step that had attempts at its latest recipe choice or rewind,
   * in the run that began there: one above its highest then, so an attempt abandoned before it
   * started, which is on no path, still falls in its own run; absent while neither was.
   */
  runStarts?: Readonly<Record<string, number>>;
  /**
   * The attempt its latest rewind scheduled, which the rewind's note is for: a recipe
   * choice after it resets `runStarts`, not this; absent while it has not been rewound.
   */
  rewindAttempt?: { stepId: string; attempt: number };
  /**
   * How its open pull requests merged with their base, each check in the order it was recorded;
   * absent while none was.
   */
  baseChecks?: readonly BaseCheck[];
  /**
   * The check of an open pull request's merged tree that waits for a check slot or holds one;
   * absent while none does. A run that stopped releases the slot it held.
   */
  baseCheckSlot?: {
    pullRequest: string;
    phase: 'waits' | 'taken';
    deadlineAt: string;
    lapsesAt?: string;
  };
  /**
   * The latest record of the checks on each open pull request's head, by URL; absent
   * while none was. A record names its head: it says nothing of another.
   */
  pullRequestChecks?: Readonly<Record<string, HeadChecks>>;
  /**
   * The latest record of the reviews of each open pull request that ask for changes and had not
   * sent the batch back when it was read, by URL, and how many more; absent while none was.
   */
  pullRequestReviews?: Readonly<Record<string, { reviews: readonly AskedReview[]; more?: number }>>;
  /**
   * Every review recorded for each open pull request, by URL, each as it was recorded: the
   * latest record drops a review once a round answered it, and the remarks of that round are read
   * after it; absent while none was.
   */
  reviewsKept?: Readonly<Record<string, readonly AskedReview[]>>;
  /**
   * The head whose failed checks of each open pull request were run again, by URL, and
   * whether a record of them running (`pending`) came since: the checks recorded finished after that
   * ran again; absent while none was. A head's checks run again once for a round's judgment
   * (`judged`), and any number of times when they never ran the tests: `never` names those of the
   * latest rerun, which runs again with no round counted, and `reruns` counts the head's reruns, so
   * that each has its own effect.
   */
  pullRequestRerun?: Readonly<
    Record<
      string,
      { head: string; ran: boolean; reruns: number; judged: boolean; never?: readonly string[] }
    >
  >;
  /**
   * The latest merge-tree of its open pull request's head with each other open pull request's
   * head of the Brewery's in its repository, by the other's URL; absent while none was.
   */
  pairChecks?: Readonly<Record<string, PairCheck>>;
  /** The verdicts on heads of its pull requests, in the order given; absent while none was. */
  verdicts?: readonly Verdict[];
  /** The reviews asked of its pull requests, in the order asked; absent while none was. */
  headReviews?: readonly HeadReview[];
  /** What was decided of problems those reviews recorded, in order; absent while nothing was. */
  outcomes?: readonly ProblemOutcome[];
  /** The issues that name one of its pull requests as missed by its review; absent while none. */
  misses?: readonly Miss[];
  /** The waits of its pull requests for others, in the order set; absent while none was. */
  mergeAfter?: readonly MergeAfter[];
  /**
   * The failed head of a pull request that a person's skip of a batch Stuck on its checks left as
   * it is: nothing sends the batch back for it again. Absent while no skip did.
   */
  pullRequestLeft?: { pullRequest: string; head: string };
  /**
   * A person's lauter whose attempt is not scheduled yet: the next `step.scheduled` of the batch
   * carries it and clears it.
   */
  choosing?: Chosen;
  /**
   * The note of a person's choice among proposals: the next `step.scheduled` of the batch
   * binds it to its attempt, the one the note is for.
   */
  answerNote?: { note: string; via?: Surface; for?: { stepId: string; attempt: number } };
  /**
   * The answer that closed the bug report a check said does not stand: its verdict and
   * evidence, and who closed it, from where.
   */
  closed?: { verdict: InfectionVerdict; evidence: readonly string[]; by: string; via: Surface };
  /** The person's sign-off of its plan; absent while none was given. */
  approval?: Approval;
}

/**
 * A plan signed off: the attempt that wrote it, its digest, who signed it off, from where, when,
 * and the issues its sub-orders wait for, absent for none.
 */
export interface Approval {
  stepId: string;
  attempt: number;
  plan: string;
  by: string;
  via: Surface;
  at: string;
  blockedBy?: readonly PlanBlocker[];
}

/** A verdict that a head of a pull request is ready to merge, as it was given. */
export interface Verdict {
  pullRequest: string;
  head: string;
  /** The name it is posted under. */
  name: string;
  reviewed: string;
  leftOut?: string;
  /** A whole review of its head, or a new request for changes, asked for after it ended it. */
  ended?: true;
}

/** A review asked of a head of a pull request, and how serve's session of it went. */
export interface HeadReview {
  pullRequest: string;
  head: string;
  /** The files it is of; every changed file without it. */
  files?: readonly string[];
  /** A follow-up, of what changed after this commit. */
  since?: string;
  /** The effort asked for this one review. */
  effort?: Effort;
  /** Serve started its session, which is never started again. */
  started?: true;
  end?: ReviewEnd;
  endedAt?: string;
}

/** What was decided of the problem `number` of `pullRequest`, and who said so. */
export interface ProblemOutcome {
  pullRequest: string;
  number: number;
  /** `fix` or `leave`. */
  outcome: string;
  why?: string;
  /** A person said it is to hold for later changes too. */
  always?: boolean;
  by: string;
  via: Surface;
  at: string;
}

/** An issue of `repo` that names `pullRequest` as one whose review missed it. */
export interface Miss {
  pullRequest: string;
  repo: string;
  issue: number;
}

/** A wait of `pullRequest` until `other` is merged. */
export interface MergeAfter {
  pullRequest: string;
  other: string;
  /** `other` was closed without a merge, so the wait waits for a decision. */
  closed?: true;
  /** How often `other` was read closed, so that a close after a reopen is told again. */
  closes?: number;
  /** Taken back, or `other` merged: it holds nothing back. */
  ended?: true;
}

/** The checks of a finished record as one text, the same in whatever order they were read. */
export const headChecksText = ({
  checks,
  more,
}: {
  checks: readonly HeadCheck[];
  more?: number | undefined;
}): string =>
  JSON.stringify([
    checks
      .map(({ name, kind, conclusion, url }) => JSON.stringify([name, kind, conclusion, url]))
      .sort(),
    more ?? 0,
  ]);

/** Whether two finished records of a head's checks say the same, in whatever order. */
export const sameHeadChecks = (
  a: { checks: readonly HeadCheck[]; more?: number | undefined },
  b: { checks: readonly HeadCheck[]; more?: number | undefined },
): boolean => headChecksText(a) === headChecksText(b);

/** One merge-tree of an open pull request's head with another open pull request's. */
export interface PairCheck {
  /** The batch's own pull request, and the head of it that was merged. */
  pullRequest: string;
  head: string;
  /** The other pull request's head that was merged. */
  otherHead: string;
  /** The files they conflict in; absent when they merge cleanly. */
  conflicts?: readonly string[];
}

/** The checks on a pull request's head: still running since a pass saw it, or finished. */
export type HeadChecks =
  | { kind: 'pending'; head: string; since: string }
  | { kind: 'finished'; head: string; checks: readonly HeadCheck[]; more?: number };

/**
 * The base checks of the pull request `url` of `batch` on `head`: a check without a
 * head, an older log's, counts as one of any head; with no `head`, every check of `url`.
 */
export const baseChecksOn = (batch: Batch, url: string, head?: string): BaseCheck[] =>
  (batch.baseChecks ?? []).filter(
    (check) =>
      check.pullRequest === url &&
      (head === undefined || check.head === undefined || check.head === head),
  );

/** One merge-tree check of an open pull request against its base's tip. */
export interface BaseCheck {
  pullRequest: string;
  /** The base branch, as the remote names it. */
  branch: string;
  tip: string;
  /** The head merged with the tip; absent in an older log, which did not record it. */
  head?: string;
  /** The files it conflicts in; absent when it merges cleanly. */
  conflicts?: readonly string[];
  /** The bottle branch's tip, when someone else pushed to it: not checked, then or after. */
  branchMoved?: string;
  /** The first reading of the checks on the merged tree that did not pass. */
  failed?: GravityReading;
  /** Why the checks did not run on the merged tree. */
  unchecked?: string;
}

/** One attempt on a batch's path: its step and its number. */
export interface PathAttempt {
  stepId: string;
  attempt: number;
}

/**
 * An order of a Brewery issue with batches that is not a sub-order. A claimed target-repository
 * issue is an order too, but its batches keep their repository instead (`Batch.repo`).
 */
export interface Order {
  issue: number;
  batchIds: readonly string[];
  /** The latest breakdown; a new decomposition replaces it. */
  subOrders: readonly number[];
  dependencies: readonly Dependency[];
}

/** A sub-order writes in exactly one repository (architecture §3.2). */
export interface SubOrder {
  issue: number;
  repo: string;
  /** The paths its plan says it changes, when the breakdown names them. */
  touches?: readonly string[];
  /** The order it was split from. */
  order: number;
  batchIds: readonly string[];
  /** Left out of the order's latest breakdown; a later breakdown that lists it again un-cancels it. */
  cancelled: boolean;
  /** The approved plan's entry it was opened from. */
  plan?: PlanOrigin;
  /** A person's record that its work merged in a pull request no batch of it opened. */
  merged?: MergedByHand;
  /** A person's record that it is not built. */
  dropped?: DroppedByHand;
}

/**
 * A person's record that a sub-order is not built (`foedrum drop`): why, who and from
 * where; `closeOn`: the order's latest batch when it was recorded, whose effects close the
 * sub-order's Brewery issue.
 */
export interface DroppedByHand {
  reason: string;
  by: string;
  via: Surface;
  closeOn: string;
}

/**
 * The pull request a person recorded a sub-order's work merged in (`foedrum merged`),
 * who and from where; `closeOn`: the order's latest batch when it was recorded, whose effects close
 * the sub-order's Brewery issue.
 */
export interface MergedByHand {
  pullRequest: string;
  by: string;
  via: Surface;
  closeOn: string;
}

export interface Bottle {
  id: string;
  repo: string;
  subOrders: readonly number[];
  pullRequest: string;
}

export interface Release {
  repo: string;
  package: string;
  /** Its tag as the code host has it. */
  version: string;
  /** Its web page and its notes, when it is a release and not a bare tag. */
  url?: string;
  notes?: string;
  /** Its position among the merges and releases the fold recorded (`State.merges`). */
  seq: number;
}

/** A person's pause of an order or of the whole Brewery. */
export interface Pause {
  by: string;
  via: Surface;
  why?: string;
  /** When what still runs is stopped, and the zone it was given in. */
  stopAt?: { at: string; zone: string };
}

/** A person's wind-down of the Brewery: serve claims and starts nothing new until it stops. */
export interface WindDown {
  by: string;
  via: Surface;
}

/**
 * A person's rank of an order of the intake's queue: its place, and `seq`, which says
 * which of the ranks in force came later.
 */
export interface Rank {
  order: OrderRef;
  place: RankPlace;
  seq: number;
  by: string;
  via: Surface;
  why?: string;
}

/** The pauses in force: of the whole Brewery (`--all`), and of each order by `orderKey`. */
export interface Pauses {
  all?: Pause;
  orders: ReadonlyMap<string, Pause>;
  /**
   * The orders (by `orderKey`) a continue lifted the pause of while nothing of them ran, and of
   * which no attempt has started since, in the order they continued: each with work to start
   * waits for a slot of the open-order limit, or takes one at once. Absent while none does.
   */
  continued?: readonly string[];
}

export interface State {
  orders: ReadonlyMap<number, Order>;
  subOrders: ReadonlyMap<number, SubOrder>;
  batches: ReadonlyMap<string, Batch>;
  bottles: ReadonlyMap<string, Bottle>;
  releases: readonly Release[];
  /**
   * The position of each pull request's first recorded merge, by URL, counted with the releases'
   * `seq`: which release came after which merge.
   */
  merges: ReadonlyMap<string, number>;
  /** The idempotency ledger: result by effect key (invariant I4). */
  effects: ReadonlyMap<string, unknown>;
  pauses: Pauses;
  /** A person's wind-down of the Brewery in force, until serve ends it. */
  windDown?: WindDown;
  /** The ranks in force, by `orderKey`. */
  ranks: ReadonlyMap<string, Rank>;
  /** Each repository's latest system map entry, by lower-case `owner/name`, and its base commit. */
  systemMap: ReadonlyMap<string, { commit: string; entry: SystemMapEntry }>;
  /**
   * Every system map entry recorded, by `mapEntryKey`: the entry an attempt's `read.maps` names,
   * which `systemMap` no longer holds once the base moved. Absent before the first.
   */
  mapHistory?: ReadonlyMap<string, SystemMapEntry>;
  /** The stops that were resolved, in the order the log holds their resolutions, with the recipe their batch brewed then; absent before the first. */
  resolved?: readonly { batchId: string; order: number; recipe?: string }[];
  /** The hand steps that wait on the engineer, by number; absent before the first. */
  handSteps?: HandSteps;
  /** The rights the Barkeeper holds, by kind; absent before the first. */
  rights?: ReadonlyMap<string, Right>;
  /** By `orderKey`, the changes `talk rewrite` or `ticket rewrite` made; absent before one. */
  rewrites?: ReadonlyMap<string, readonly RewriteEdit[]>;
  /** The refusals recorded since a right last changed, by `refusalKey`; absent while none is. */
  refusals?: ReadonlyMap<string, true>;
  /** By repository in lower case; absent before the first answer that picked other versions. */
  replacements?: ReadonlyMap<string, Replacement>;
  /** By batch id; absent before the first commit of a batch's work or decision on one. */
  standing?: ReadonlyMap<string, BatchStanding>;
  /** What people decided on a whole order, by `orderKey`, until the order ends. */
  orderStands?: ReadonlyMap<string, readonly Stand[]>;
  /** Who continued every order, after which the Barkeeper pauses none at once; absent before. */
  continuedAll?: string;
}

export type HandStep = Extract<Event, { type: 'hand_step.added' }>;

export interface HandSteps {
  /** How many were ever added, so the next gets a number none had. */
  added: number;
  waiting: ReadonlyMap<number, HandStep>;
}

/** A decision of a person that the Barkeeper may not undo, as `standingTable` says of its row. */
export interface Stand {
  row: DecisionRow;
  by: string;
  /** The step of the stop it was made at, or of the question, the gate or the push. */
  stepId?: string;
  /** The step a rewind went to. */
  toStepId?: string;
  /** Of a finding marked fix: the attempt that was blocked on it. */
  attempt?: number;
  /** How many attempts of the batch had started, which tells a plan written before it. */
  ran?: number;
  /** The commit each repository's work had reached, by the repository in lower case. */
  held?: Readonly<Record<string, string>>;
  /** The texts of the questions answered. */
  questions?: readonly string[];
  /** The held proof continued. */
  proof?: Proof;
  /** The reviews of one pull request that ask for changes. */
  reviews?: { pullRequest: string; ids: readonly number[] };
}

/** What the Barkeeper's commands on a batch are measured against. */
interface BatchStanding {
  /** The latest commit of the batch's work, by the repository in lower case. */
  tips: Readonly<Record<string, string>>;
  /** What people decided on it, oldest first. */
  stands: readonly Stand[];
}

/** Who handed the Barkeeper a right, from where and since when. */
export interface Right {
  by: string;
  via: Surface;
  at: string;
}

/** What makes two refusals of the Barkeeper the same one. */
export const refusalKey = ({
  command,
  kind,
  batchId,
}: {
  command: string;
  kind: string;
  batchId?: string;
}): string => JSON.stringify([command, kind, batchId]);

export const emptyState: State = {
  orders: new Map(),
  subOrders: new Map(),
  batches: new Map(),
  bottles: new Map(),
  releases: [],
  merges: new Map(),
  effects: new Map(),
  pauses: { orders: new Map() },
  ranks: new Map(),
  systemMap: new Map(),
};

/**
 * The key of `repo` at its commit `commit`, by which the system map's entries and the files read of
 * a repository are kept: a sha holds no `@`.
 */
export const mapEntryKey = (repo: string, commit: string): string =>
  `${repo.toLowerCase()}@${commit}`;

/** The key of an order's pause: its repository in lower case (GitHub's are case-insensitive), and its issue. */
export const orderKey = ({ issue, repo }: OrderRef): string =>
  `${repo?.toLowerCase() ?? ''}#${issue}`;

/** The `order` of the latest stop of a batch; none before its first. */
export const latestStopOrder = ({ stops }: Batch): number | undefined => stops?.at(-1)?.order;

/**
 * The order a batch of `issue` in `repo` brews for: its own issue, or for a sub-order's batch its
 * order's, a claimed target issue when the order is that one's Brewery issue. `claims` are the
 * state's, for a caller that asks for many batches.
 */
export const orderOfBatch = (
  state: State,
  { issue, repo }: { issue: number; repo?: string | undefined },
  claims?: Claims,
): OrderRef => {
  if (repo !== undefined) return { issue, repo };
  const order = state.subOrders.get(issue)?.order;
  return order === undefined ? { issue } : orderRefOf(state, order, claims);
};

/**
 * The pause of the order of `batch` or of the whole Brewery, if any, whatever its lane: `--all`,
 * else its order's (a sub-order's batch is held by its order's), with the earlier stopAt of the two.
 */
export const pauseOn = (state: State, batch: Batch, claims?: Claims): Pause | undefined => {
  const { all } = state.pauses;
  const own = state.pauses.orders.get(orderKey(orderOfBatch(state, batch, claims)));
  if (all === undefined || own?.stopAt === undefined) return all ?? own;
  // Under --all an order's own --by still stops it, when it comes first.
  const { stopAt: _, ...rest } = all;
  const earlier =
    all.stopAt === undefined || Date.parse(own.stopAt.at) < Date.parse(all.stopAt.at)
      ? own.stopAt
      : all.stopAt;
  return { ...rest, stopAt: earlier };
};

/**
 * The pause that holds what `batch` runs, if any: none for a batch on tap or cancelled, which runs
 * nothing.
 */
export const pauseOf = (state: State, batch: Batch, claims?: Claims): Pause | undefined =>
  batch.lane.kind === 'on_tap' || batch.lane.kind === 'cancelled'
    ? undefined
    : pauseOn(state, batch, claims);

/** Whether an attempt of `batch` has started and not ended. */
export const hasRunningAttempt = (batch: Batch): boolean =>
  [...batch.steps.values()].some((step) =>
    attemptsUnderWay(step).some(({ phase }) => phase === 'started'),
  );

/** `pauses` with `continued` as given, and with none while it is empty. */
const withContinued = (pauses: Pauses, continued: readonly string[]): Pauses => {
  const { continued: _, ...rest } = pauses;
  return continued.length === 0 ? rest : { ...rest, continued };
};

/** The orders of `batches` that nothing runs of, by `orderKey`, in the order of their first batch. */
const idleOrders = (state: State, batches: readonly Batch[], claims: Claims): string[] => {
  const running = new Set(
    [...state.batches.values()]
      .filter(hasRunningAttempt)
      .map((batch) => orderKey(orderOfBatch(state, batch, claims))),
  );
  const keys = batches.map((batch) => orderKey(orderOfBatch(state, batch, claims)));
  return [...new Set(keys)].filter((key) => !running.has(key));
};

/** `state` without `key` among the orders that wait to start: its pause, its start or a new batch ends the wait. */
const unwaiting = (state: State, key: string): State => {
  const { continued = [] } = state.pauses;
  if (!continued.includes(key)) return state;
  return {
    ...state,
    pauses: withContinued(
      state.pauses,
      continued.filter((each) => each !== key),
    ),
  };
};

/** The batch `batchId` names, which the caller knows is in the fold; throws naming it when not. */
export const foldedBatch = (state: State, batchId: string): Batch => {
  const batch = state.batches.get(batchId);
  if (batch === undefined) throw new Error(`batch ${batchId} is not in the fold`);
  return batch;
};

/**
 * The position of the next merge or release: each one recorded adds one entry to `merges` or
 * `releases`, so their sizes count them in the order of the log.
 */
const nextPosition = (state: State): number => state.merges.size + state.releases.length + 1;

/**
 * A log the fold cannot replay, and where it broke. The command layer refuses such events
 * before they are appended (`admit`); the fold's check is the last line of defence, and lets
 * replay and `foedrum doctor` point at the event.
 */
export class InvalidLogError extends Error {
  override readonly name = 'InvalidLogError';
  /** The position of the event in the events passed to `fold`. */
  readonly index: number;
  readonly eventType: Event['type'];
  readonly reason: string;

  constructor(index: number, eventType: Event['type'], reason: string) {
    super(`Invalid event log at event ${index} (${eventType}): ${reason}`);
    this.index = index;
    this.eventType = eventType;
    this.reason = reason;
  }
}

/**
 * Folds `events` onto `state`; `fold(rest, fold(prefix))` equals `fold([...prefix, ...rest])`.
 * Throws an InvalidLogError when an event refers to a batch, step or attempt the log never
 * created (an applied effect, to the batch or attempt its key names), repeats one or takes an attempt out
 * of order, opens a bottle or applies an effect twice, records the end of a pull request twice,
 * decomposes a sub-order or a target-repository issue whose Brewery issue the ledger has not
 * recorded, makes an order or a target issue a sub-order, or moves a sub-order to another order.
 * `offset` is the position of the first of `events` in the whole log, which the error names.
 * `owned` holds the maps already copied: a caller that folds one log in several calls passes the
 * same set to each, so the maps are copied once for the whole log; the next call then changes the
 * state the last returned in place, so that caller keeps none but the state of its last call.
 */
export function fold(
  events: readonly Event[],
  state: State = emptyState,
  offset = 0,
  owned: WeakSet<ReadonlyMap<unknown, unknown>> = new WeakSet(),
): State {
  copied = owned;
  return events.reduce((current, event, index) => {
    try {
      // Taken before the event is applied: the maps of `current` are written in place.
      const was =
        'batchId' in event && event.batchId !== undefined
          ? current.batches.get(event.batchId)
          : undefined;
      return withStanding(apply(withoutIdleNote(current, event), event), event, was);
    } catch (error) {
      if (error instanceof Rejection) {
        throw new InvalidLogError(offset + index, event.type, error.message);
      }
      throw error;
    }
  }, state);
}

/** Why `apply` refuses an event; `fold` adds where it happened. */
class Rejection extends Error {}

/**
 * A choice's note belongs to the attempt the same decision schedules next, after the steps it
 * skips; any other event of the batch ends the wait, so the note reaches no later attempt.
 */
const withoutIdleNote = (state: State, event: Event): State => {
  // A refused command and a pick did nothing to their batch.
  const nothing = event.type === 'command.refused' || event.type === 'barkeeper.picked';
  if (nothing || !('batchId' in event)) return state;
  if (event.type === 'step.scheduled' || event.type === 'step.skipped') return state;
  const idle = state.batches.get(event.batchId)?.answerNote;
  if (idle === undefined || idle.for !== undefined) return state;
  return updateBatch(state, event.batchId, ({ answerNote: _, ...rest }) => rest);
};

function apply(state: State, event: Event): State {
  switch (event.type) {
    case 'batch.ordered': {
      const { batchId, order, parentBatchId, plan, routeBy, at, by, title, claimedPullRequest } =
        event;
      if (state.batches.has(batchId)) throw reject(`batch ${batchId} was already ordered`);
      if (parentBatchId !== undefined) batchOf(state, parentBatchId);
      const { repo } = order;
      if (repo !== undefined && parentBatchId !== undefined) {
        throw reject(
          `batch ${batchId} brews issue ${order.issue} of ${repo}, which is never a sub-order`,
        );
      }
      const rewrites = state.rewrites?.get(orderKey(order));
      const batches = put(state.batches, batchId, {
        id: batchId,
        issue: order.issue,
        ...(repo === undefined ? {} : { repo }),
        ...(rewrites === undefined ? {} : { approvedEdits: rewrites }),
        ...(parentBatchId === undefined ? {} : { parentBatchId }),
        ...(plan === undefined ? {} : { plan }),
        ...offOf(state, plan),
        ...(at === undefined ? {} : { orderedAt: at }),
        ...(title === undefined ? {} : { claimedTitle: title }),
        ...(claimedPullRequest === undefined ? {} : { claimedPullRequest }),
        ...(by === undefined ? {} : { orderedBy: by }),
        lane: { kind: 'ordered', routeBy },
        steps: new Map(),
        rewinds: [],
      });
      // A new batch of an order ends the wait of a continue of its earlier batches.
      const fresh = unwaiting(state, orderKey(orderOfBatch(state, { issue: order.issue, repo })));
      // A claimed target issue, whose order is a Brewery issue the driver opens, stays out of
      // `orders` and `subOrders`: they hold the Brewery's own issues by number, which its number
      // would collide with. Its breakdown enters them under its Brewery issue's number, once
      // `order.decomposed` records it.
      if (repo !== undefined) return { ...fresh, batches };
      const subOrder = state.subOrders.get(order.issue);
      if (subOrder !== undefined) {
        return {
          ...fresh,
          subOrders: put(state.subOrders, order.issue, {
            ...subOrder,
            batchIds: [...subOrder.batchIds, batchId],
          }),
          batches,
        };
      }
      const existing = orderOf(state, order.issue);
      return {
        ...fresh,
        orders: put(state.orders, order.issue, {
          ...existing,
          batchIds: [...existing.batchIds, batchId],
        }),
        batches,
      };
    }
    case 'batch.recipe_chosen': {
      const { recipe: name, recipeType: type } = event;
      // Its type, when the choice recorded one.
      const chose = { name, reason: event.reason, ...(type === undefined ? {} : { type }) };
      // A choice of a person with no question of its own is listed after the step whose recipe-choice
      // stop it was typed at, else after the step that chose the recipe before it, so the status
      // comment lists that step first.
      const own = event.source === 'human' ? event.askedBy : undefined;
      const asking = (before: Batch): { askedBy?: string } => {
        const stopped = askingOf(before.lane);
        const askedBy =
          own ??
          (stopped?.choosesRecipe === true ? stopped.stepId : undefined) ??
          (before.recipe?.source === 'human' ? before.recipe.askedBy : undefined);
        return askedBy === undefined ? {} : { askedBy };
      };
      // The skips belonged to the run of the recipe before, and so did the marks of its answered
      // findings stops. The findings a person ignored and the fix list stay, as they do after a
      // rewind: the commits of every run are on the head.
      return updateBatch(
        updateBatch(state, event.batchId, (batch) =>
          rebased(batch, event.base, event.projectFiles),
        ),
        event.batchId,
        ({
          skipped: _,
          skipNotes: _notes,
          skips: _past,
          skipVia: _pastVia,
          answered: _answered,
          recipeOrigin: _origin,
          replaced: _replaced,
          ...batch
        }) => ({
          ...batch,
          ...(event.origin === undefined ? {} : { recipeOrigin: event.origin }),
          ...(event.replaced === undefined ? {} : { replaced: event.replaced }),
          ...(batch.path === undefined ? {} : { runFrom: batch.path.length }),
          runStarts: runStartsOf(batch),
          ...(event.reason === MASH_OVERRIDE_REASON
            ? { steps: withAnswersCut(batch.steps, name) }
            : {}),
          ...(event.source === 'human'
            ? {
                humanChoices: put(
                  batch.humanChoices ?? new Map(),
                  name,
                  (batch.humanChoices?.get(name) ?? 0) + 1,
                ),
                ...taughtMore(batch, choiceTaught(batch, name, own, event.suggested, event.via)),
              }
            : {}),
          recipe:
            event.source === 'human'
              ? {
                  ...chose,
                  source: event.source,
                  by: event.by,
                  via: event.via,
                  ...asking(batch),
                  ...(event.suggested === undefined ? {} : { suggested: event.suggested }),
                }
              : { ...chose, source: event.source },
        }),
      );
    }
    case 'step.scheduled': {
      const { batchId, stepId, attempt, deadlineAt, route, retry, answered, rewound } = event;
      return updateBatch(state, batchId, (batch) => {
        const step: Step = batch.steps.get(stepId) ?? {
          id: stepId,
          attempts: new Map(),
          inputs: [],
        };
        if (step.attempts.has(attempt)) throw attemptError(event, 'was already scheduled');
        const beside = new Set(step.beside);
        for (const other of batch.steps.values()) {
          if (other.id !== stepId && runningAttempt(other) !== undefined) beside.add(other.id);
        }
        const recipe = batch.recipe?.name;
        const recipeType = batch.recipe?.type;
        const { choosing, answerNote, ...rest } = skipping(
          runningAgain(batch, stepId),
          stepId,
          false,
        );
        // A retry of an attempt a person's choice scheduled, a session reopened, is theirs too.
        const latest = Math.max(0, ...step.attempts.keys());
        const before = step.attempts.get(latest);
        const chosen = choosing ?? (retry === true ? before?.chosen : undefined);
        // The round a person's fix answer sends back is this one.
        const { fixing } = rest;
        // A retry, an answer or a findings round of a review round takes on the reviews recorded while
        // it brewed.
        const joined = joinedBy(batch, step, retry === true || answered === true, route);
        // A person's note with their answer goes to this attempt when it is the answered one, among
        // the answers it resumes with; else it is the note of a choice of proposals, for this attempt,
        // and for a retry or an answered attempt of the attempt it was for, never a later round.
        const withAnswers =
          answered === true && answerNote?.for === undefined ? answerNote?.note : undefined;
        const reaches =
          answerNote?.for === undefined ||
          (answerNote.for.stepId === stepId &&
            answerNote.for.attempt === latest &&
            (retry === true || answered === true));
        const noted =
          answerNote === undefined || !reaches
            ? answerNote
            : withAnswers === undefined
              ? { ...answerNote, for: { stepId, attempt } }
              : undefined;
        return {
          ...rest,
          ...(noted === undefined ? {} : { answerNote: noted }),
          ...(fixing === undefined
            ? {}
            : {
                fixing: fixingScheduled(fixing, {
                  stepId,
                  attempt,
                  route,
                  retry,
                  answered,
                  rewound,
                }),
              }),
          lane: { kind: 'brewing' },
          steps: put(batch.steps, stepId, {
            ...step,
            ...(batch.runStarts?.[stepId] === attempt && route?.why !== 'panel'
              ? { anewAt: attempt }
              : {}),
            ...(beside.size === 0 ? {} : { beside: [...beside] }),
            inputs:
              withAnswers === undefined
                ? step.inputs
                : step.inputs.map((input, at, all) =>
                    at === all.length - 1 ? { ...input, note: withAnswers } : input,
                  ),
            ...(joined === undefined
              ? {}
              : { joined: put(step.joined ?? new Map(), attempt, joined) }),
            attempts: put(step.attempts, attempt, {
              phase: 'scheduled',
              attempt,
              deadlineAt,
              ...(route === undefined ? {} : { route }),
              ...(retry === undefined ? {} : { retry }),
              ...(answered === undefined ? {} : { answered }),
              ...(rewound === undefined ? {} : { rewound }),
              ...(recipe === undefined ? {} : { recipe }),
              ...(recipeType === undefined ? {} : { recipeType }),
              ...(batch.base === undefined ? {} : { base: batch.base }),
              ...(batch.projectFiles === undefined ? {} : { projectFiles: batch.projectFiles }),
              ...(batch.replaced === undefined ? {} : { replaced: batch.replaced }),
              ...(chosen === undefined ? {} : { chosen }),
            }),
          }),
        };
      });
    }
    case 'step.skipped':
      return updateBatch(state, event.batchId, (batch) => ({
        ...(event.stands === true
          ? { ...batch, stands: new Map(batch.stands).set(event.stepId, event.when) }
          : skipping(batch, event.stepId, true, event.note)),
        lane: { kind: 'brewing' },
      }));
    case 'step.started': {
      const next = updateAttempt(state, event, (current, step) => {
        if (current.phase !== 'scheduled') throw attemptError(event, 'was already started');
        const resumes = event.session?.resumes;
        const idLater =
          resumes !== undefined &&
          [...step.attempts.values()].some(
            (each) =>
              each.phase !== 'scheduled' && each.session?.id === resumes && each.session.idLater,
          );
        return {
          ...current,
          phase: 'started',
          startedAt: event.at,
          ...(event.session === undefined
            ? {}
            : {
                session: idLater ? { ...event.session, idLater: true as const } : event.session,
              }),
          ...(event.worktree === undefined ? {} : { worktree: event.worktree }),
          ...(event.checkouts === undefined ? {} : { checkouts: event.checkouts }),
          ...(event.bases === undefined ? {} : { bases: event.bases }),
          ...(event.files === undefined ? {} : { files: event.files }),
          ...((event.checkouts ?? event.bases) === undefined || state.replacements === undefined
            ? {}
            : { replacements: state.replacements }),
          ...(event.interactiveSince === undefined
            ? {}
            : { interactiveSince: event.interactiveSince }),
        };
      });
      const { worktree, stepId, attempt } = event;
      // A prove attempt starts where its source did, which is no start of this batch.
      const proves = proofOf(next, event) !== undefined;
      const started = updateBatch(next, event.batchId, (batch) => {
        const onPath = { ...batch, path: [...(batch.path ?? []), { stepId, attempt }] };
        return worktree === undefined || proves ? onPath : startAt(onPath, worktree, false);
      });
      // An attempt that starts ends its order's wait for a slot: the order holds one.
      return unwaiting(
        started,
        orderKey(orderOfBatch(started, foldedBatch(started, event.batchId))),
      );
    }
    case 'attempt.session':
      return updateAttempt(state, event, (current) => {
        if (current.phase !== 'started') throw attemptError(event, 'is not started');
        const { session } = current;
        if (session === undefined) throw attemptError(event, 'has no session');
        // The first id stays: the session it names may hold work already.
        if (session.id !== undefined) return current;
        return { ...current, session: { ...session, id: event.sessionId, idLater: true as const } };
      });
    case 'attempt.read': {
      const { brewer, inputs, comments, rules, maps } = event;
      return updateAttempt(state, event, (current) => {
        if (current.phase !== 'started') throw attemptError(event, 'is not started');
        const read = { brewer, inputs, comments, rules, ...(maps === undefined ? {} : { maps }) };
        return { ...current, read };
      });
    }
    case 'proof.chosen': {
      const { proposal, source } = event;
      return updateAttempt(state, event, (current) => {
        if (current.phase !== 'scheduled') throw attemptError(event, 'is not scheduled');
        if (current.proof !== undefined) throw attemptError(event, 'already has its proof');
        const proofAfter = state.batches.get(event.batchId)?.path?.length ?? 0;
        return { ...current, proof: { proposal, source }, proofAfter };
      });
    }
    case 'proof.approved': {
      const { upTo, by, via } = event;
      return updateAttempt(state, event, (current) => {
        if (current.phase !== 'scheduled') throw attemptError(event, 'is not scheduled');
        if (current.proof === undefined) throw attemptError(event, 'has no proof');
        return { ...current, proofApproved: { upTo, by, via } };
      });
    }
    case 'step.finished': {
      // The worktree it ran in, and the attempt that made it: its own, the one its session took
      // over, or for a resumed attempt the one of the session it continues.
      let ran: { attempt: number; worktree: WorktreeRef } | undefined;
      const next = updateAttempt(state, event, (current, step) => {
        if (current.phase === 'scheduled') throw attemptError(event, 'was never started');
        if (current.phase === 'finished') throw attemptError(event, 'was already finished');
        // A prove attempt's worktree is its source's tree, removed with the batch: no later attempt
        // continues from it.
        ran = current.proof === undefined ? ranIn(step, current) : undefined;
        // The end of an attempt a stop abandoned finishes it.
        const { abandoned: _, ...unfinished } = current;
        return {
          ...unfinished,
          phase: 'finished',
          finishedAt: event.at,
          outcome: event.outcome,
          ...(event.tip === undefined ? {} : { tip: event.tip }),
          ...(event.usage === undefined ? {} : { usage: event.usage }),
          ...(event.readings === undefined ? {} : { readings: event.readings }),
          ...(event.coverage === undefined ? {} : { coverage: event.coverage }),
          ...(event.program === undefined ? {} : { claude: event.program }),
          ...(event.receipt === undefined ? {} : { receipt: event.receipt }),
          ...(event.runRecord === undefined ? {} : { runRecord: event.runRecord }),
          ...(event.houseYeast === undefined ? {} : { houseYeast: event.houseYeast }),
          ...(event.commentsHeard === undefined ? {} : { commentsHeard: event.commentsHeard }),
          ...(event.handover === undefined ? {} : { handover: event.handover }),
          ...(event.missing === undefined ? {} : { missing: event.missing }),
          ...(event.outDoc === undefined ? {} : { outDoc: event.outDoc }),
          ...(event.paused === undefined ? {} : { paused: event.paused }),
          ...(event.stopped === undefined ? {} : { stopped: event.stopped }),
          ...(event.movedOn === undefined ? {} : { movedOn: event.movedOn }),
          ...(event.unserved === undefined ? {} : { unserved: event.unserved }),
          ...(event.wentOn === undefined ? {} : { wentOn: event.wentOn }),
          ...(event.survivorsNoted === undefined ? {} : { survivorsNoted: event.survivorsNoted }),
          ...(event.survivorsSentPast === undefined
            ? {}
            : { survivorsSentPast: event.survivorsSentPast }),
          ...(event.findings === undefined ? {} : { findings: event.findings }),
          ...(event.staleMap === undefined ? {} : { staleMap: event.staleMap }),
          ...(event.unreported === undefined ? {} : { unreported: event.unreported }),
          ...(event.mutants === undefined ? {} : { mutants: event.mutants }),
          ...(event.droppedMutants === undefined ? {} : { droppedMutants: event.droppedMutants }),
          ...(event.survivorsLeft === undefined ? {} : { survivorsLeft: event.survivorsLeft }),
          ...(event.survivorAnswers === undefined
            ? {}
            : { survivorAnswers: event.survivorAnswers }),
          ...(event.baselines === undefined ? {} : { baselines: event.baselines }),
        };
      });
      if (event.outcome.kind !== 'succeeded') return next;
      const { stepId } = event;
      const settled = updateBatch(next, event.batchId, (batch) => settle(batch, stepId, true));
      if (ran === undefined) return settled;
      // The next attempt continues from the branch this one committed on.
      const { attempt, worktree } = ran;
      const taskTree = { kind: 'attempt', stepId, attempt, repo: worktree.repo } as const;
      const { repo, commit } = worktree;
      return updateBatch(settled, event.batchId, (batch) => ({
        ...startAt(batch, { repo, commit }, true),
        taskTree,
      }));
    }
    case 'input.received': {
      const { stepId, by, via, answers } = event;
      return updateBatch(state, event.batchId, (batch) => {
        const step = stepOf(batch, stepId);
        const attempt = Math.max(...step.attempts.keys());
        const questions = askedByBrewer(batch.lane);
        const pendingAnswers = answers.flatMap(({ q, answer }): Decision[] => {
          const asked = questions.find((question) => question.q === q);
          return asked === undefined
            ? []
            : [
                {
                  how: 'answer',
                  by,
                  via,
                  stepId,
                  attempt,
                  q,
                  whyBlocking: asked.whyBlocking,
                  answer,
                },
              ];
        });
        return {
          ...batch,
          steps: put(batch.steps, stepId, {
            ...step,
            inputs: [...step.inputs, { by, via, answers, attempt }],
          }),
          pendingAnswers,
        };
      });
    }
    case 'batch.stuck': {
      const { reason, options, remindAt } = event;
      return updateBatch(state, event.batchId, (batch) => {
        // A reminder of the batch's stop is no stop of its own; a new stop at the step the latest
        // resolution went to says that resolution failed, unless it is not about the step's work.
        const reminder = batch.lane.kind === 'stuck';
        const judges = !reminder && !NOT_THE_STEPS_WORK.has(reason.kind);
        const earlierStops =
          (judges ? settle(batch, stepOfReason(reason), false) : batch).stops ?? [];
        const stops = reminder
          ? earlierStops
          : [
              ...earlierStops,
              { order: earlierStops.length + 1, fingerprint: stopFingerprint(reason), reason },
            ];
        // A reminder makes the batch Stuck again for the same stop, which keeps what it abandoned.
        const earlier = batch.lane.kind === 'stuck' ? (batch.lane.stopped ?? []) : [];
        const stopped = reason.kind === 'stopped' ? [...earlier, ...unfinished(batch.steps)] : [];
        // A reminder of the same stop teaches nothing again.
        const roundsOut: Taught[] =
          reason.kind === 'blocked' && reason.roundsOut !== undefined && batch.lane.kind !== 'stuck'
            ? [{ kind: 'rounds-out', stepId: reason.stepId, open: reason.roundsOut.open }]
            : [];
        return {
          ...batch,
          ...taughtMore(batch, roundsOut),
          lane: {
            kind: 'stuck',
            reason,
            options,
            remindAt,
            ...(stopped.length === 0 ? {} : { stopped }),
          },
          steps: abandon(
            batch.steps,
            reason.kind === 'stopped',
            reason.kind === 'deadline_passed' || reason.kind === 'stalled',
            event.at,
          ),
          stoppedAt: event.at,
          stops,
        };
      });
    }
    case 'batch.resumed': {
      const { findings, note, accepted, closed } = event;
      // The lane the batch was Stuck in, read before `setLane` writes its next one into the map.
      const lane = state.batches.get(event.batchId)?.lane;
      const { action, by, via } = event;
      const resolved = updateBatch(state, event.batchId, ({ pendingAnswers = [], ...batch }) => ({
        ...resolving(batch, { command: action, by, via }),
        ...(event.reply === undefined ? {} : { reply: event.reply }),
        ...appended(batch, [
          // The answer that accepts proposals only steers the engine, as the choice of a recipe does.
          ...(accepted === undefined ? pendingAnswers : []),
          ...(note === undefined ? [] : [{ how: 'answer-note' as const, by, via, note }]),
        ]),
      }));
      // A retry of a batch Stuck on routing, and an answer about broken files, wait to be routed again.
      const lifted = setLane(
        answered(withoutItsFailingMark(resolved, event.batchId), lane, event),
        event.batchId,
        event.routeBy === undefined
          ? { kind: 'brewing' }
          : { kind: 'ordered', routeBy: event.routeBy },
      );
      // The note of an answer of questions or of proposals waits for the attempt scheduled next.
      const resumed =
        event.action === 'answer' && findings === undefined && note !== undefined
          ? updateBatch(lifted, event.batchId, (batch) => ({
              ...batch,
              answerNote: { note, ...barkeepersVia(via) },
            }))
          : lifted;
      // A lauter's attempt is scheduled next, and carries who chose it.
      if (event.action === 'lauter') {
        return updateBatch(resumed, event.batchId, (batch) => ({
          ...batch,
          choosing: { option: 'lauter', by, via },
        }));
      }
      // The close of a bug report, with who answered and from where: the batch goes on tap next.
      if (closed !== undefined) {
        return updateBatch(resumed, event.batchId, (batch) => ({
          ...batch,
          closed: { ...closed, by, via },
        }));
      }
      const asking = askingOf(lane);
      if (accepted !== undefined && asking !== undefined) {
        // Each question's last option is `none`, which is no proposal.
        const proposals = asking.questions.flatMap(({ options }) => options.slice(0, -1));
        const lessons = asking.questions.flatMap((question) => question.lessons ?? []);
        const list: Taught = {
          kind: 'list',
          stepId: asking.stepId,
          proposals,
          lessons,
          accepted,
          answeredAt: state.batches.size,
          ...barkeepersVia(via),
        };
        return updateBatch(resumed, event.batchId, (batch) => ({
          ...batch,
          ...taughtMore(batch, [list]),
        }));
      }
      if (
        findings !== undefined &&
        lane?.kind === 'stuck' &&
        lane.reason.kind === 'blocked' &&
        lane.reason.roundsOut !== undefined
      ) {
        const { reason } = lane;
        const { stepId, roundsOut } = lane.reason;
        return updateBatch(resumed, event.batchId, (batch) =>
          withDecided(
            withFindingsAnswer(batch, stepId, roundsOut.open, findings, note, { by, via }),
            reason,
          ),
        );
      }
      // A retry of a push the remote refused, or of a branch another pull request holds, pushes it
      // once more, under a key of its own.
      if (
        event.action === 'retry' &&
        lane?.kind === 'stuck' &&
        lane.reason.kind === 'blocked' &&
        lane.reason.pushRejected === true
      ) {
        return updateBatch(resumed, event.batchId, (batch) => ({
          ...batch,
          pushRetries: (batch.pushRetries ?? 0) + 1,
        }));
      }
      // A skip of a batch Stuck on its pull request's checks leaves that head as it is.
      if (event.action !== 'skip' || lane?.kind !== 'stuck') return resumed;
      if (lane.reason.kind !== 'pull_request_failed') {
        const { reason } = lane;
        return updateBatch(resumed, event.batchId, (batch) =>
          withDecided(withSkipsPast(batch, reason, via), reason),
        );
      }
      const { pullRequest, head } = lane.reason;
      return updateBatch(resumed, event.batchId, (batch) => ({
        ...batch,
        pullRequestLeft: { pullRequest, head },
      }));
    }
    case 'order.decomposed': {
      const { id, issue: brewed, repo } = batchOf(state, event.batchId);
      // Sub-orders are Brewery issues, split from a Brewery order; a claimed target issue's
      // breakdown is kept under its order's Brewery issue, never its own number.
      const issue = repo === undefined ? brewed : claimOrderOf(state, id).issue;
      if (issue === undefined) {
        throw reject(
          `batch ${id} brews issue ${brewed} of ${repo}; only a Brewery order can be decomposed`,
        );
      }
      // One level of breakdown (architecture §3.2).
      if (state.subOrders.has(issue)) {
        throw reject(`batch ${id} brews sub-order ${issue}; only an order can be decomposed`);
      }
      const listed = new Set(event.subOrders.map((subOrder) => subOrder.issue));
      const subOrders = own(state.subOrders);
      // Sub-orders the new breakdown leaves out are cancelled, never deleted; they
      // keep their batches.
      for (const [subIssue, subOrder] of state.subOrders) {
        if (subOrder.order === issue && !listed.has(subIssue)) {
          subOrders.set(subIssue, { ...subOrder, cancelled: true });
        }
      }
      for (const { issue: subIssue, repo, touches, entry } of event.subOrders) {
        if (state.orders.has(subIssue)) {
          throw reject(`issue ${subIssue} is an order, so it cannot be a sub-order`);
        }
        const earlier = state.subOrders.get(subIssue);
        if (earlier !== undefined && earlier.order !== issue) {
          throw reject(`sub-order ${subIssue} already belongs to order ${earlier.order}`);
        }
        // A sub-order listed again with no entry keeps the plan it was filed from, as a later
        // panel's breakdown lists the earlier ones.
        const filedFrom =
          entry === undefined || event.plan === undefined
            ? earlier?.plan
            : { batchId: event.batchId, ...event.plan, entry };
        subOrders.set(subIssue, {
          issue: subIssue,
          repo,
          ...(touches === undefined ? {} : { touches }),
          order: issue,
          batchIds: earlier?.batchIds ?? [],
          cancelled: false,
          // A person's record of its merge or drop outlives a later breakdown.
          ...(earlier?.merged === undefined ? {} : { merged: earlier.merged }),
          ...(earlier?.dropped === undefined ? {} : { dropped: earlier.dropped }),
          ...(filedFrom === undefined ? {} : { plan: filedFrom }),
        });
      }
      const decomposed = updateBatch(state, event.batchId, (batch) => ({
        ...batch,
        decomposed: true as const,
      }));
      const order = orderOf(state, issue);
      return {
        ...decomposed,
        orders: put(state.orders, issue, {
          ...order,
          // A claimed batch joins its order's batches here, the latest the one its sub-orders start under.
          batchIds: order.batchIds.includes(id) ? order.batchIds : [...order.batchIds, id],
          subOrders: event.subOrders.map((subOrder) => subOrder.issue),
          dependencies: event.dependencies,
        }),
        subOrders,
      };
    }
    case 'order.ranked': {
      const { order, place, by, via, why } = event;
      const seq = 1 + Math.max(0, ...[...state.ranks.values()].map((rank) => rank.seq));
      const rank: Rank = { order, place, seq, by, via, ...(why === undefined ? {} : { why }) };
      // A later rank of the same order replaces the earlier one.
      return { ...state, ranks: put(state.ranks, orderKey(order), rank) };
    }
    case 'batch.waiting': {
      const { on, remindAt } = event;
      return setLane(state, event.batchId, { kind: 'conditioning', on, remindAt });
    }
    case 'bottle.opened': {
      const { bottleId: id, repo, subOrders, pullRequest } = event;
      if (state.bottles.has(id)) throw reject(`bottle ${id} was already opened`);
      return { ...state, bottles: put(state.bottles, id, { id, repo, subOrders, pullRequest }) };
    }
    case 'release.observed': {
      const { repo, package: name, version, url, notes } = event;
      const release: Release = {
        repo,
        package: name,
        version,
        ...(url === undefined ? {} : { url }),
        ...(notes === undefined ? {} : { notes }),
        seq: nextPosition(state),
      };
      return { ...state, releases: [...state.releases, release] };
    }
    case 'system.mapped': {
      const { repo, commit, entry } = event;
      return {
        ...state,
        systemMap: put(state.systemMap, repo.toLowerCase(), { commit, entry }),
        mapHistory: put(state.mapHistory ?? new Map(), mapEntryKey(repo, commit), entry),
      };
    }
    case 'batch.rewound': {
      const { batchId, toStepId, by, via, shas, note } = event;
      return updateBatch(withoutItsFailingMark(state, batchId), batchId, (batch) => {
        // A step the batch never reached gets its first attempt: the decider holds the gate.
        const step = batch.steps.get(toStepId);
        const attempt = step === undefined ? 1 : nextAttemptOf(step);
        return {
          ...resolving(batch, { command: 'rewind', toStepId, by, via }),
          ...appended(batch, [
            note === undefined
              ? { how: 'rewind', by, via, toStepId }
              : { how: 'rewind-note', by, via, toStepId, note },
          ]),
          lane: { kind: 'brewing' },
          rewinds: [
            ...batch.rewinds,
            {
              toStepId,
              by,
              via,
              shas,
              ...(note === undefined ? {} : { note }),
              ...(batch.path === undefined ? {} : { ranBefore: batch.path.length }),
            },
          ],
          taskTree: { kind: 'rewound', shas },
          // A rewind runs the change again from its step, as a recipe choice does.
          ...(batch.path === undefined ? {} : { runFrom: batch.path.length }),
          runStarts: runStartsOf(batch),
          rewindAttempt: { stepId: toStepId, attempt },
        };
      });
    }
    case 'batch.approved': {
      const { batchId, stepId, attempt, plan, by, via, at, blockedBy } = event;
      const waits = blockedBy === undefined ? {} : { blockedBy };
      // The decider puts it on tap in the same decision.
      return updateBatch(state, batchId, (batch) => ({
        ...resolving(batch, { command: 'approve', by, via }),
        lane: { kind: 'brewing' },
        approval: { stepId, attempt, plan, by, via, at, ...waits },
      }));
    }
    case 'batch.on_tap':
      // A slot record of an earlier stay on tap is not this one's.
      return updateBatch(
        setLane(state, event.batchId, { kind: 'on_tap', pullRequests: event.pullRequests }),
        event.batchId,
        ({ baseCheckSlot: _, ...batch }) => batch,
      );
    case 'batch.failing': {
      const { batchId, pass, summary, since } = event;
      // The mark and its recovery reach an ended batch's comment too.
      return updateBatch(state, batchId, ({ endShown: _, ...batch }) => ({
        ...batch,
        failing: { pass, summary, since },
      }));
    }
    case 'batch.recovered':
      return updateBatch(
        state,
        event.batchId,
        ({ failing: _, endShown: _shown, ...batch }) => batch,
      );
    case 'batch.taken_over': {
      const { by, via, from, to, until, resumes } = event;
      return updateBatch(state, event.batchId, (batch) => ({
        ...batch,
        takeover: { by, via, from, to, until, ...(resumes === undefined ? {} : { resumes }) },
      }));
    }
    case 'batch.cancelled': {
      const { batchId, by, via, at, routeBy } = event;
      const lane = state.batches.get(batchId)?.lane;
      const cancelled = updateBatch(state, batchId, (batch) => ({
        ...resolving(batch, { command: 'cancel', by, via }),
        lane: { kind: 'cancelled', by, via },
        stoppedAt: at,
      }));
      return routeBy === undefined
        ? cancelled
        : answered(cancelled, lane, { batchId, via, routeBy });
    }
    case 'pull_request.ended': {
      const { batchId, pullRequest, state: end, at } = event;
      const ended = updateBatch(state, batchId, (batch) => {
        if (batch.pullRequestEnds?.[pullRequest] !== undefined) {
          throw reject(`pull request ${pullRequest} of batch ${batchId} already ended`);
        }
        return {
          ...batch,
          pullRequestEnds: { ...batch.pullRequestEnds, [pullRequest]: end },
          pullRequestEndedAt: at,
        };
      });
      // A bottle's pull request is recorded merged by each batch it bottles: the first counts.
      if (end === 'closed' || ended.merges.has(pullRequest)) return ended;
      return { ...ended, merges: put(ended.merges, pullRequest, nextPosition(state)) };
    }
    case 'pull_request.base_checked': {
      const { batchId, pullRequest, branch, tip, head, conflicts, branchMoved, failed, unchecked } =
        event;
      const check: BaseCheck = {
        pullRequest,
        branch,
        tip,
        ...(head === undefined ? {} : { head }),
        ...(conflicts === undefined ? {} : { conflicts }),
        ...(branchMoved === undefined ? {} : { branchMoved }),
        ...(failed === undefined ? {} : { failed }),
        ...(unchecked === undefined ? {} : { unchecked }),
      };
      // A conflict or a moved branch is the intake's record: the run that holds the slot still
      // runs, and frees it with a record of its own. Any other record ends the check
      // of the merged tree and frees its slot.
      const intake = conflicts !== undefined || branchMoved !== undefined;
      return updateBatch(state, batchId, ({ baseCheckSlot, ...batch }) => ({
        ...batch,
        ...slotAfter(baseCheckSlot, pullRequest, intake && baseCheckSlot?.phase === 'taken'),
        baseChecks: [...(batch.baseChecks ?? []), check],
      }));
    }
    case 'pull_request.base_check_slot': {
      const { batchId, pullRequest, phase, deadlineAt, lapsesAt } = event;
      return updateBatch(state, batchId, ({ baseCheckSlot, ...batch }) => ({
        ...batch,
        // The run released the slot it held; the slot of another pull request stays.
        ...(phase === 'released'
          ? slotAfter(baseCheckSlot, pullRequest, false)
          : {
              baseCheckSlot: {
                pullRequest,
                phase,
                deadlineAt,
                ...(lapsesAt === undefined ? {} : { lapsesAt }),
              },
            }),
      }));
    }
    case 'pull_request.pair_checked': {
      const { batchId, pullRequest, head, other, otherHead, conflicts } = event;
      const check: PairCheck = {
        pullRequest,
        head,
        otherHead,
        ...(conflicts === undefined ? {} : { conflicts }),
      };
      // The latest record per other pull request: an older pair of heads says nothing now.
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        pairChecks: { ...batch.pairChecks, [other]: check },
      }));
    }
    case 'pull_request.verdict_given': {
      const { batchId, pullRequest, head, name, reviewed, leftOut } = event;
      const verdict: Verdict = {
        pullRequest,
        head,
        name,
        reviewed,
        ...(leftOut === undefined ? {} : { leftOut }),
      };
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        verdicts: [...(batch.verdicts ?? []), verdict],
      }));
    }
    case 'pull_request.review_asked': {
      const { batchId, pullRequest, head, files, since, effort } = event;
      const asked: HeadReview = {
        pullRequest,
        head,
        ...(files === undefined ? {} : { files }),
        ...(since === undefined ? {} : { since }),
        ...(effort === undefined ? {} : { effort }),
      };
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        headReviews: [...(batch.headReviews ?? []), asked],
        // A review of every file asks for a new verdict on the head.
        ...(files !== undefined || since !== undefined || batch.verdicts === undefined
          ? {}
          : { verdicts: endedVerdicts(batch.verdicts, pullRequest, head) }),
      }));
    }
    case 'pull_request.review_started':
      return updateReview(state, event.batchId, event.review, (review) => {
        if (review.started)
          throw reject(`review ${event.review} of ${event.batchId} already started`);
        return { ...review, started: true };
      });
    case 'pull_request.review_ended':
      return updateReview(state, event.batchId, event.review, (review, all) => {
        if (!review.started || review.end !== undefined) {
          throw reject(`review ${event.review} of ${event.batchId} does not run`);
        }
        return { ...review, end: numbered(event.end, all, review.pullRequest), endedAt: event.at };
      });
    case 'pull_request.problem_decided': {
      const { type, batchId, ...outcome } = event;
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        outcomes: [...(batch.outcomes ?? []), outcome],
      }));
    }
    case 'pull_request.missed': {
      const { batchId, pullRequest, repo, issue } = event;
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        misses: [...(batch.misses ?? []), { pullRequest, repo, issue }],
      }));
    }
    case 'pull_request.merge_after_set': {
      const { batchId, pullRequest, other } = event;
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        mergeAfter: [...(batch.mergeAfter ?? []), { pullRequest, other }],
      }));
    }
    case 'pull_request.merge_after_cleared':
      return updateWait(state, event, ({ closed, ...wait }) => ({ ...wait, ended: true }));
    case 'pull_request.awaited_read':
      return updateWait(state, event, ({ closed, ...wait }) => ({
        ...wait,
        ...(event.state === 'closed' ? { closed: true, closes: (wait.closes ?? 0) + 1 } : {}),
        ...(event.state === 'merged' ? { ended: true } : {}),
      }));
    case 'pull_request.checks_pending': {
      const { batchId, pullRequest, head, since } = event;
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        pullRequestChecks: {
          ...batch.pullRequestChecks,
          [pullRequest]: { kind: 'pending', head, since },
        },
        ...checksRan(batch, pullRequest, head),
      }));
    }
    case 'pull_request.checks_rerun': {
      const { batchId, pullRequest, head, never } = event;
      return updateBatch(state, batchId, (batch) => {
        const before = batch.pullRequestRerun?.[pullRequest];
        const same = before?.head === head ? before : undefined;
        return {
          ...batch,
          pullRequestRerun: {
            ...batch.pullRequestRerun,
            [pullRequest]: {
              head,
              ran: false,
              reruns: (same?.reruns ?? 0) + 1,
              // A rerun for checks that never ran the tests keeps the mark of a judged one before it.
              judged: never === undefined || same?.judged === true,
              ...(never === undefined ? {} : { never }),
            },
          },
        };
      });
    }
    case 'pull_request.checks_finished': {
      const { batchId, pullRequest, head, checks, more } = event;
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        pullRequestChecks: {
          ...batch.pullRequestChecks,
          [pullRequest]: {
            kind: 'finished',
            head,
            checks,
            ...(more === undefined ? {} : { more }),
          },
        },
        // A pass records a finished record only when it differs from the latest: a rerun that
        // ended between two passes shows as this one.
        ...checksRan(batch, pullRequest, head),
      }));
    }
    case 'order.paused': {
      const { order, by, via, why, stopAt, zone } = event;
      const pause: Pause = {
        by,
        via,
        ...(why === undefined ? {} : { why }),
        ...(stopAt === undefined || zone === undefined ? {} : { stopAt: { at: stopAt, zone } }),
      };
      const { pauses } = state;
      // A later pause of the same order, or a later --all, replaces the earlier one. It ends the
      // wait of the orders it holds for a slot: they hold none while nothing runs.
      if (order === undefined) return { ...state, pauses: { all: pause, orders: pauses.orders } };
      const key = orderKey(order);
      const { pauses: paused } = unwaiting(state, key);
      return { ...state, pauses: { ...paused, orders: put(pauses.orders, key, pause) } };
    }
    case 'order.continued': {
      const { order } = event;
      const { pauses } = state;
      const { continued = [] } = pauses;
      const claims = claimsByOrder(state);
      // The batches a pause holds from starting their next attempt, Ordered, Brewing, Conditioning
      // or Stuck (its retry starts one): the orders they are for wait for a slot once the pause
      // lifts, in the order their batches were ordered, behind those that continued before. So do
      // the orders a pause holds whose sub-orders have no batch yet, by their latest batch; a
      // claimed order's breakdown is under its Brewery issue.
      const held = [...state.batches.values()].filter((batch) => {
        const brewery = breweryIssueOf(state, batch);
        const breakdown = brewery === undefined ? undefined : state.orders.get(brewery);
        return (
          (['ordered', 'brewing', 'conditioning', 'stuck'].includes(batch.lane.kind) &&
            pauseOf(state, batch, claims) !== undefined) ||
          (batch.lane.kind !== 'cancelled' &&
            breakdown?.batchIds.at(-1) === batch.id &&
            (pauses.all !== undefined ||
              pauses.orders.has(orderKey(orderOfBatch(state, batch, claims)))) &&
            breakdown.subOrders.some((issue) => state.subOrders.get(issue)?.batchIds.length === 0))
        );
      });
      if (order === undefined) {
        if (pauses.all === undefined && pauses.orders.size === 0) throw reject('nothing is paused');
        const waits = idleOrders(state, held, claims);
        return { ...state, pauses: withContinued({ orders: new Map() }, [...continued, ...waits]) };
      }
      const key = orderKey(order);
      if (!pauses.orders.has(key)) throw reject(`order ${key} is not paused`);
      const orders = new Map(pauses.orders);
      orders.delete(key);
      const waits = idleOrders(state, held, claims).filter((each) => each === key);
      return { ...state, pauses: withContinued({ ...pauses, orders }, [...continued, ...waits]) };
    }
    case 'wind_down.started': {
      const { by, via } = event;
      return { ...state, windDown: { by, via } };
    }
    case 'wind_down.ended': {
      const { windDown: _ended, ...rest } = state;
      return rest;
    }
    case 'right.granted': {
      const { kind, by, via, at } = event;
      if (state.rights?.has(kind)) throw reject(`the Barkeeper already has the right ${kind}`);
      const { refusals: _, ...rest } = state;
      return { ...rest, rights: put(state.rights ?? new Map(), kind, { by, via, at }) };
    }
    case 'right.revoked': {
      const { kind } = event;
      if (!state.rights?.has(kind)) throw reject(`the Barkeeper has no right ${kind}`);
      const { refusals: _, ...rest } = state;
      const rights = new Map(state.rights);
      rights.delete(kind);
      return { ...rest, rights };
    }
    case 'command.refused': {
      if (event.batchId !== undefined) batchOf(state, event.batchId);
      return { ...state, refusals: put(state.refusals ?? new Map(), refusalKey(event), true) };
    }
    // Records for the engineer and the Barkeeper, which change no batch.
    case 'barkeeper.decided':
    case 'barkeeper.compared':
    case 'barkeeper.noted':
    case 'helper.ran':
      return state;
    case 'hand_step.added': {
      const waiting = put(state.handSteps?.waiting ?? new Map(), event.number, event);
      return { ...state, handSteps: { added: event.number, waiting } };
    }
    case 'hand_step.done': {
      const { added, waiting } = state.handSteps as HandSteps;
      const left = new Map(waiting);
      left.delete(event.number);
      return { ...state, handSteps: { added, waiting: left } };
    }
    case 'barkeeper.picked': {
      const { batchId, kind, command, answer, reason } = event;
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        pick: { stop: latestStopOrder(batch), kind, command, answer, reason },
      }));
    }
    // What stood on the order stays over once the events that ended it are forgotten.
    case 'order.ended':
      return withoutOrderStands(state, orderKey(event.order));
    case 'step.rescheduled': {
      const { batchId, stepId, attempt, deadlineAt, waitingSince } = event;
      return updateBatch(state, batchId, (batch) => {
        const step = stepOf(batch, stepId);
        const current = step.attempts.get(attempt);
        if (current === undefined) throw attemptError(event, 'was never scheduled');
        // A started attempt's deadline moves only as its wait begins or ends.
        const waits =
          current.phase === 'started' &&
          (waitingSince !== undefined || current.waitingSince !== undefined);
        if ((current.phase !== 'scheduled' && !waits) || current.abandoned === true) {
          throw attemptError(event, 'is not waiting to start');
        }
        const next: Attempt = { ...current, deadlineAt };
        if (next.phase === 'started') {
          if (waitingSince === undefined) delete next.waitingSince;
          else next.waitingSince = waitingSince;
        }
        return {
          ...batch,
          steps: put(batch.steps, stepId, {
            ...step,
            attempts: put(step.attempts, attempt, next),
          }),
        };
      });
    }
    case 'effect.applied': {
      // Invariant I4: an effect is keyed by a batch or an attempt of the log, and
      // applied at most once.
      const key = effectKey.decode(event.key);
      // What a command on an issue did belongs to no batch.
      const batch = key.batchId === ISSUE_LEDGER ? undefined : batchOf(state, key.batchId);
      if ('stepId' in key && !batch?.steps.get(key.stepId)?.attempts.has(key.attempt)) {
        throw attemptError(key, 'was never scheduled');
      }
      if (state.effects.has(event.key)) {
        throw reject(`effect ${event.key} was already applied`);
      }
      const applied = { ...state, effects: put(state.effects, event.key, event.result) };
      const edited = batch === undefined ? ApprovedEdits.safeParse(event.result) : undefined;
      if (edited?.success === true) return withEdits(applied, edited.data);
      if (batch !== undefined && /^fix\.\d+\.end$/.test(key.effect)) {
        return pushedFix(applied, key.batchId, event.result);
      }
      return batch !== undefined && showsEnd(batch, key, event.result)
        ? updateBatch(applied, key.batchId, (ended) => ({ ...ended, endShown: true }))
        : applied;
    }
    case 'order.approved':
      return updateBatch(state, event.batchId, (batch) => ({ ...batch, approvedUpTo: event.upTo }));
    case 'order.checked':
    case 'order.kept':
      return updateBatch(state, event.batchId, (batch) => ({
        ...batch,
        checkedParts: [...(batch.checkedParts ?? []), ...event.parts],
      }));
    case 'push.allowed': {
      const { batchId, stepId, commit, why, by, via } = event;
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        pushAllowed: { stepId, commit, why, by, via },
      }));
    }
    case 'pull_request.reviews_read': {
      const { batchId, pullRequest, reviews, more } = event;
      return updateBatch(state, batchId, (batch) => ({
        ...batch,
        // A new request for changes ends the verdicts given before it: its round may leave the
        // head as it was, where one of them would make the pull request ready again.
        ...(batch.verdicts !== undefined &&
        reviews.some(({ id }) => !batch.reviewsKept?.[pullRequest]?.some((kept) => kept.id === id))
          ? { verdicts: endedVerdicts(batch.verdicts, pullRequest) }
          : {}),
        pullRequestReviews: {
          ...batch.pullRequestReviews,
          [pullRequest]: { reviews, ...(more === undefined ? {} : { more }) },
        },
        reviewsKept: {
          ...batch.reviewsKept,
          [pullRequest]: [
            ...(batch.reviewsKept?.[pullRequest] ?? []).filter(
              ({ id }) => !reviews.some((each) => each.id === id),
            ),
            ...reviews,
          ],
        },
      }));
    }
    case 'sub_order.merged': {
      const { batchId: closeOn, issue, pullRequest, by, via } = event;
      const subOrder = state.subOrders.get(issue);
      if (subOrder === undefined) throw reject(`issue ${issue} is no sub-order`);
      if (subOrder.merged !== undefined) {
        throw reject(`sub-order ${issue} was recorded merged already`);
      }
      if (subOrder.dropped !== undefined) {
        throw reject(`sub-order ${issue} was recorded dropped`);
      }
      // Its Brewery issue's close goes on the batch it names, one of its order's, never a later one.
      if (!(state.orders.get(subOrder.order)?.batchIds.includes(closeOn) ?? false)) {
        throw reject(`batch ${closeOn} is no batch of sub-order ${issue}'s order`);
      }
      const merged = put(state.subOrders, issue, {
        ...subOrder,
        merged: { pullRequest, by, via, closeOn },
      });
      // Counted with the merges batches record, for the releases after it.
      if (state.merges.has(pullRequest)) return { ...state, subOrders: merged };
      return {
        ...state,
        subOrders: merged,
        merges: put(state.merges, pullRequest, nextPosition(state)),
      };
    }
    case 'sub_order.dropped': {
      const { batchId: closeOn, issue, reason, by, via } = event;
      const subOrder = state.subOrders.get(issue);
      if (subOrder === undefined) throw reject(`issue ${issue} is no sub-order`);
      if (subOrder.dropped !== undefined || subOrder.merged !== undefined) {
        throw reject(`sub-order ${issue} was recorded dropped or merged already`);
      }
      if (!(state.orders.get(subOrder.order)?.batchIds.includes(closeOn) ?? false)) {
        throw reject(`batch ${closeOn} is no batch of sub-order ${issue}'s order`);
      }
      return {
        ...state,
        subOrders: put(state.subOrders, issue, {
          ...subOrder,
          dropped: { reason, by, via, closeOn },
        }),
      };
    }
    default:
      return unreachable(event);
  }
}

type AttemptEvent = Extract<
  Event,
  {
    type:
      | 'step.started'
      | 'attempt.session'
      | 'attempt.read'
      | 'proof.chosen'
      | 'proof.approved'
      | 'step.finished';
  }
>;

/**
 * The maps the running `fold()` call copied: it writes into those in place and copies any other
 * map once on its first write, so the state it was given and the states it returned stay as they
 * were, and a copy never grows with the number of events.
 */
let copied = new WeakSet<ReadonlyMap<unknown, unknown>>();

const own = <K, V>(map: ReadonlyMap<K, V>): Map<K, V> => {
  if (copied.has(map)) return map as Map<K, V>;
  const copy = new Map(map);
  copied.add(copy);
  return copy;
};

const put = <K, V>(map: ReadonlyMap<K, V>, key: K, value: V): ReadonlyMap<K, V> =>
  own(map).set(key, value);

// Kept for the ticket, whose later batches take it too, and on each batch it has.
const withEdits = (state: State, { order, edits, brewery }: ApprovedEdits): State => {
  let { batches, rewrites = new Map() } = state;
  for (const ticket of namesOf(order, brewery).map(orderKey)) {
    const all = [...(rewrites.get(ticket) ?? []), ...edits];
    rewrites = put(rewrites, ticket, all);
    for (const batch of state.batches.values()) {
      if (orderKey(batch) === ticket) {
        batches = put(batches, batch.id, { ...batch, approvedEdits: all });
      }
    }
  }
  return { ...state, batches, rewrites };
};

const reject = (reason: string): Rejection => new Rejection(reason);

const attemptError = (
  { batchId, stepId, attempt }: Pick<AttemptEvent, 'batchId' | 'stepId' | 'attempt'>,
  what: string,
): Rejection => reject(`attempt ${stepId}#${attempt} of batch ${batchId} ${what}`);

/** The order of an issue, or a new one when it has no batches yet. */
export const orderOf = (state: State, issue: number): Order =>
  state.orders.get(issue) ?? { issue, batchIds: [], subOrders: [], dependencies: [] };

/**
 * A person's way out of a batch's Stuck on failing takes its mark off, and its driver's hour starts
 * again; a resume from any other Stuck leaves the mark to a clean pass.
 */
const withoutItsFailingMark = (state: State, batchId: string): State =>
  stuckOnFailing(state.batches.get(batchId)?.lane)
    ? updateBatch(state, batchId, ({ failing: _, ...batch }) => batch)
    : state;

export function batchOf(state: State, batchId: string): Batch {
  const batch = state.batches.get(batchId);
  if (batch === undefined) throw reject(`batch ${batchId} was never ordered`);
  return batch;
}

function stepOf(batch: Batch, stepId: string): Step {
  const step = batch.steps.get(stepId);
  if (step === undefined) {
    throw reject(`step ${stepId} of batch ${batch.id} was never scheduled`);
  }
  return step;
}

/**
 * Whether the effect `key` with its `result` is a status comment's revision that shows `batch`
 * ended: one rendered before the end says so, as the intake may record the end while it is on
 * its way. A revision recorded before this field counts by when it was applied, so an older batch's
 * comment stays as it is.
 */
const showsEnd = (batch: Batch, key: EffectKey, result: unknown): boolean => {
  if (!('effect' in key) || !key.effect.startsWith('status.') || !batchEnded(batch)) return false;
  const revision = StatusRevision.safeParse(result);
  return revision.success && revision.data.open !== true;
};

/**
 * `batch` with what a skip from Stuck on `reason` went past: no step that passed, and none of a recipe
 * it left, whose attempts it keeps.
 */
const withSkipsPast = (batch: Batch, reason: StuckReason, via: Surface): Batch => {
  const skips = new Map(batch.skips);
  const skipVia = new Map(batch.skipVia);
  const past = (stepId: string, attempt: number | undefined): void => {
    // A later skip goes on past what an earlier one left, which stays that one's.
    if (skips.has(stepId) && skips.get(stepId) === attempt) return;
    skips.set(stepId, attempt);
    if (typedByBarkeeper(via)) skipVia.set(stepId, via);
    else skipVia.delete(stepId);
  };
  for (const step of batch.steps.values()) {
    const latest = latestAttempt(step);
    const passed = latest?.phase === 'finished' && latest.outcome.kind === 'succeeded';
    const left = latest?.recipe !== undefined && latest.recipe !== batch.recipe?.name;
    // A findings stop a person answered went on by the answer, not by this skip.
    const answered = batch.answered?.get(step.id) === latest?.attempt;
    if (latest !== undefined && !passed && !left && !answered) past(step.id, latest.attempt);
  }
  if ('stepId' in reason && !batch.steps.has(reason.stepId)) past(reason.stepId, undefined);
  if (skips.size === 0) return batch;
  const { skipVia: _, ...rest } = batch;
  return { ...rest, skips, ...(skipVia.size === 0 ? {} : { skipVia }) };
};

/** `batch` with the latest attempt of the step the stop `reason` names marked as decided by a person. */
const withDecided = (batch: Batch, reason: StuckReason): Batch => {
  const step = [...batch.steps.values()].find(({ id }) => id === stepOfReason(reason));
  const latest = step && latestAttempt(step);
  if (step === undefined || latest === undefined) return batch;
  return { ...batch, decided: new Map(batch.decided).set(step.id, latest.attempt) };
};

/**
 * The plan's reason when the entry `origin` names turned test-first off, read from the
 * attempt that wrote the plan; nothing for a batch ordered from no plan, or from one it cannot read.
 */
function offOf(state: State, origin: PlanOrigin | undefined): { testFirstOff?: string } {
  if (origin === undefined) return {};
  const { batchId, stepId, attempt, entry } = origin;
  const ended = state.batches.get(batchId)?.steps.get(stepId)?.attempts.get(attempt);
  if (ended?.phase !== 'finished' || ended.outcome.kind !== 'succeeded') return {};
  const found = filedPlanOf(ended.outcome.output)?.subOrders.find(({ id }) => id === entry);
  return found?.testFirst === false && found.testFirstOff !== undefined
    ? { testFirstOff: found.testFirstOff }
    : {};
}

type ScheduledEvent = Extract<Event, { type: 'step.scheduled' }>;

/**
 * `fixing` as the attempt `attempt` of `stepId` schedules it: the round a
 * person's fix answer sends back is the first one its route schedules. The code findings waiting for
 * the Gauger's round go to the next round that route schedules, and stay for an attempt in place of
 * the Gauger's (a retry, an answered attempt, a resume's); any other schedule drops them.
 */
const fixingScheduled = (
  fixing: Fixing,
  {
    stepId,
    attempt,
    route,
    retry,
    answered,
    rewound,
  }: Pick<ScheduledEvent, 'stepId' | 'attempt' | 'route' | 'retry' | 'answered' | 'rewound'>,
): Fixing => {
  const sent = route?.why === 'findings' && route.from === fixing.stepId;
  const { later, scheduled, ...kept } = fixing;
  if (scheduled === undefined) return sent ? { ...fixing, scheduled: { stepId, attempt } } : fixing;
  const inPlace =
    scheduled.stepId === stepId && (retry === true || answered === true || rewound === true);
  if (later === undefined || inPlace) return fixing;
  return sent
    ? { ...kept, findings: later, scheduled: { stepId, attempt } }
    : { ...kept, scheduled };
};

/**
 * `batch` with a person's answer to the `open` findings of its findings stop at `stepId`:
 * those marked fix wait for the round they send back, with the person's note, and those
 * marked ignore are kept with who ignored them. Both lists hold numbers of `open`, counted from 1.
 * `gauger`: the numbers among `fix` that go to the Gauger's round first, the others waiting for the
 * round after it.
 */
const withFindingsAnswer = (
  batch: Batch,
  stepId: string,
  open: readonly OpenFinding[],
  {
    fix,
    ignore,
    gauger,
    words,
  }: {
    fix: readonly number[];
    ignore: readonly number[];
    gauger?: readonly number[] | undefined;
    words?: { [word in NonNullable<Fixed['word']>]?: readonly number[] | undefined } | undefined;
  },
  note: string | undefined,
  { by, via }: { by: string; via: Surface },
): Batch => {
  const marked = open.filter((_, at) => fix.includes(at + 1));
  const fixed = gauger === undefined ? marked : open.filter((_, at) => gauger.includes(at + 1));
  const later =
    gauger === undefined ? undefined : marked.filter((finding) => !fixed.includes(finding));
  // Every step blocked by its findings now, a group's other children too, whose stop this answers.
  const blocked = [...batch.steps.values()].flatMap((step) => {
    const latest = latestAttempt(step);
    return latest?.phase === 'finished' && onFindings(latest.outcome) ? [{ step, latest }] : [];
  });
  // A parallel group's stop lists the findings of every blocked child: each finding goes with the
  // child whose attempt recorded it, and with the stop's step when none did. The stop's own step
  // comes first: a step an earlier answer closed may hold the same finding.
  const raised = blocked
    .flatMap(({ step, latest }) =>
      (latest.findings?.kept ?? []).map((finding) => ({
        stepId: step.id,
        attempt: latest.attempt,
        finding,
      })),
    )
    .sort((a, b) => Number(b.stepId === stepId) - Number(a.stepId === stepId));
  const ignored: Ignored[] = [];
  const fixedNow: Fixed[] = [];
  for (const [at, finding] of open.entries()) {
    const found = raised.findIndex((each) => isDeepStrictEqual(each.finding, finding));
    const [taken] = found < 0 ? [] : raised.splice(found, 1);
    if (ignore.includes(at + 1)) {
      ignored.push({ stepId: taken?.stepId ?? stepId, by, ...barkeepersVia(via), finding });
    }
    // A finding no attempt of the batch raised has no lens to count its word under.
    if (fix.includes(at + 1) && taken !== undefined) {
      const word = (['context', 'call', 'engine'] as const).find((each) =>
        words?.[each]?.includes(at + 1),
      );
      fixedNow.push({
        stepId: taken.stepId,
        attempt: taken.attempt,
        finding,
        ...(word === undefined ? {} : { word }),
      });
    }
  }
  const answered = new Map(batch.answered);
  for (const { step, latest } of blocked) answered.set(step.id, latest.attempt);
  return {
    ...batch,
    ...(answered.size === 0 ? {} : { answered }),
    ...(fixed.length === 0
      ? {}
      : {
          fixing: {
            stepId,
            findings: fixed,
            ...(later === undefined ? {} : { later }),
            ...(note === undefined ? {} : { note }),
            ...barkeepersVia(via),
          },
        }),
    ...(ignored.length === 0 ? {} : { ignored: [...(batch.ignored ?? []), ...ignored] }),
    ...(fixedNow.length === 0 ? {} : { fixed: [...(batch.fixed ?? []), ...fixedNow] }),
  };
};

/** `batch`'s decisions with `entries` added after them, none kept as absent. */
const appended = (batch: Batch, entries: readonly Decision[]): Pick<Batch, 'decisions'> =>
  entries.length === 0 ? {} : { decisions: [...(batch.decisions ?? []), ...entries] };

/**
 * The questions of the stop `lane` is, whose answers decide something about the work: those a
 * brewer asked. The answers that choose the recipe, a verdict or proposals only steer the engine.
 */
const askedByBrewer = (lane: Batch['lane']): readonly Question[] => {
  const asking = askingOf(lane);
  return asking === undefined || asking.choosesRecipe === true || asking.choosesVerdict === true
    ? []
    : asking.questions;
};

/**
 * `batch` with `stepId` added to its skipped steps, with the note of the skip when it has one, or
 * taken out of them; none is kept as absent.
 */
function skipping(batch: Batch, stepId: string, skipped: boolean, note?: string): Batch {
  const steps = new Set(batch.skipped);
  const notes = new Map(batch.skipNotes);
  notes.delete(stepId);
  if (skipped) steps.add(stepId);
  else steps.delete(stepId);
  if (note !== undefined) notes.set(stepId, note);
  const { skipped: _, skipNotes: _notes, ...rest } = batch;
  return {
    ...rest,
    ...(steps.size === 0 ? {} : { skipped: steps }),
    ...(notes.size === 0 ? {} : { skipNotes: notes }),
  };
}

/** `batch` without what it says of the earlier run of `stepId`, which runs again. */
function runningAgain(batch: Batch, stepId: string): Batch {
  if (batch.stands?.has(stepId) !== true) return batch;
  const { stands, ...rest } = batch;
  const left = new Map([...stands].filter(([id]) => id !== stepId));
  return left.size === 0 ? rest : { ...rest, stands: left };
}

/** `verdicts` with those of `pullRequest` ended: those on `head`, or all with none named. */
const endedVerdicts = (
  verdicts: readonly Verdict[],
  pullRequest: string,
  head?: string,
): Verdict[] =>
  verdicts.map((verdict) =>
    verdict.pullRequest === pullRequest && (head === undefined || verdict.head === head)
      ? { ...verdict, ended: true }
      : verdict,
  );

/**
 * `end` with a new number for each problem whose own is taken on the pull request `url`: a
 * session's numbers repeat, and a later review answers a problem by its number.
 */
const numbered = (end: ReviewEnd, reviews: readonly HeadReview[], url: string): ReviewEnd => {
  if (end.kind !== 'done') return end;
  const earlier = finishedReviews({ headReviews: reviews }, url).flatMap(
    (review) => review.end.problems,
  );
  const used = new Set(earlier.map(({ number }) => number));
  let most = [...earlier, ...end.problems].reduce((top, { number }) => Math.max(top, number), 0);
  return {
    ...end,
    problems: end.problems.map((problem) => {
      const number = used.has(problem.number) ? ++most : problem.number;
      used.add(number);
      return { ...problem, number };
    }),
  };
};

/** `update` applied to each wait of the batch that stands for the event's two pull requests. */
function updateWait(
  state: State,
  { batchId, pullRequest, other }: { batchId: string; pullRequest: string; other: string },
  update: (wait: MergeAfter) => MergeAfter,
): State {
  return updateBatch(state, batchId, (batch) => ({
    ...batch,
    mergeAfter: (batch.mergeAfter ?? []).map((wait) =>
      !wait.ended && same(wait.pullRequest, pullRequest) && same(wait.other, other)
        ? update(wait)
        : wait,
    ),
  }));
}

/** `update` applied to the `n`th review asked of the batch, counted from 1. */
function updateReview(
  state: State,
  batchId: string,
  n: number,
  update: (review: HeadReview, all: readonly HeadReview[]) => HeadReview,
): State {
  return updateBatch(state, batchId, (batch) => {
    const reviews = batch.headReviews ?? [];
    const found = reviews[n - 1];
    if (found === undefined) throw reject(`batch ${batchId} has no review ${n}`);
    return { ...batch, headReviews: reviews.with(n - 1, update(found, reviews)) };
  });
}

/** The task tree moves to the commit of a small fix that was pushed: a fix round starts there. */
function pushedFix(state: State, batchId: string, result: unknown): State {
  const end = FixEnd.parse(result);
  if (end.kind !== 'pushed') return state;
  const { repo, commit } = end;
  return updateBatch(state, batchId, (batch) => ({
    ...batch,
    taskTree: { kind: 'fixed', repo, commit, after: batch.path?.length ?? 0 },
  }));
}

function updateBatch(state: State, batchId: string, update: (batch: Batch) => Batch): State {
  const before = batchOf(state, batchId);
  const after = update(before);
  const stop = after.stops?.at(-1);
  // A stop that this update resolved, and `before` held open, takes the next place in `resolved`.
  const resolved =
    stop?.resolution !== undefined && before.stops?.at(-1)?.resolution === undefined
      ? {
          resolved: [
            ...(state.resolved ?? []),
            {
              batchId,
              order: stop.order,
              ...(after.recipe === undefined ? {} : { recipe: after.recipe.name }),
            },
          ],
        }
      : {};
  return { ...state, ...resolved, batches: put(state.batches, batchId, after) };
}

/**
 * The slot of a batch's merged-tree check after a record of `pullRequest`: the slot of another
 * pull request stays, and its own does when `keeps`.
 */
function slotAfter(
  slot: Batch['baseCheckSlot'],
  pullRequest: string,
  keeps: boolean,
): Pick<Batch, 'baseCheckSlot'> {
  return slot !== undefined && (slot.pullRequest !== pullRequest || keeps)
    ? { baseCheckSlot: slot }
    : {};
}

/**
 * The rerun of the checks of `head` marked as run, once a record of that head follows it: what
 * the checks say next is their rerun's. Nothing when no rerun of this head waits.
 */
function checksRan(batch: Batch, pullRequest: string, head: string): Partial<Batch> {
  const rerun = batch.pullRequestRerun?.[pullRequest];
  if (rerun?.head !== head) return {};
  return {
    pullRequestRerun: { ...batch.pullRequestRerun, [pullRequest]: { ...rerun, ran: true } },
  };
}

/** `batch` with its latest stop changed by `change`, or as it was where `change` gives none. */
function withLatestStop(batch: Batch, change: (stop: Stop) => Stop | undefined): Batch {
  const stops = batch.stops ?? [];
  const latest = stops.at(-1);
  const changed = latest === undefined ? undefined : change(latest);
  return changed === undefined ? batch : { ...batch, stops: [...stops.slice(0, -1), changed] };
}

/** `batch` with its open stop resolved by `resolution`: only a Stuck batch has an open stop. */
function resolving(batch: Batch, resolution: Resolution): Batch {
  return batch.lane.kind === 'stuck'
    ? withLatestStop(batch, (stop) => ({ ...stop, resolution }))
    : batch;
}

/** Stops that say nothing of whether a step's work held: a person's stop, a wait, a parked attempt. */
const NOT_THE_STEPS_WORK: ReadonlySet<StuckReason['kind']> = new Set([
  'stopped',
  'order_changed',
  'sanitize',
  'proof_changed',
  'waiting_for_session',
  'guest_brief',
  'broken_project',
]);

/** The step the stop `reason` names, if it names one. */
export const stepOfReason = (reason: StuckReason): string | undefined =>
  'stepId' in reason ? reason.stepId : undefined;

/**
 * `batch` with the result of its latest stop's resolution set, when that has none yet and went
 * back to `stepId`: the rewind's step, or the step a retry schedules again.
 */
function settle(batch: Batch, stepId: string | undefined, worked: boolean): Batch {
  return withLatestStop(batch, (stop) => {
    const { reason, resolution } = stop;
    if (resolution === undefined || resolution.worked !== undefined) return undefined;
    const { command, toStepId } = resolution;
    const went =
      command === 'rewind' ? toStepId : command === 'retry' ? stepOfReason(reason) : undefined;
    return went !== undefined && went === stepId
      ? { ...stop, resolution: { ...resolution, worked } }
      : undefined;
  });
}

function setLane(state: State, batchId: string, lane: Lane): State {
  return updateBatch(state, batchId, (batch) => ({ ...batch, lane }));
}

/**
 * `state` once the batch that was in `lane` no longer asks about its repository's broken files: the
 * orders that waited for it get until `routeBy` to be routed, and an answer that picked other
 * versions is kept for the files it was given for.
 */
function answered(
  state: State,
  lane: Lane | undefined,
  {
    batchId,
    via,
    routeBy,
    replaced,
  }: { batchId: string; via: Surface; routeBy?: string | undefined; replaced?: true },
): State {
  if (lane?.kind !== 'stuck' || lane.reason.kind !== 'broken_project' || routeBy === undefined) {
    return state;
  }
  const { repo, digest, files } = lane.reason;
  const held = [...state.batches.values()].filter(
    (batch) =>
      batch.lane.kind === 'ordered' &&
      (batch.repo === undefined || batch.repo.toLowerCase() === repo.toLowerCase()) &&
      Date.parse(batch.lane.routeBy) < Date.parse(routeBy),
  );
  const released = held.reduce(
    (next, batch) => setLane(next, batch.id, { kind: 'ordered', routeBy }),
    state,
  );
  if (replaced !== true) return released;
  const paths: ReadonlySet<string> = new Set(files.map(({ path }) => path));
  const replacements = put(released.replacements ?? new Map(), repo.toLowerCase(), {
    digest,
    paths,
    via,
    batchId,
  });
  return { ...released, replacements };
}

/**
 * `batch` once a choice of its recipe recorded `base` and whether the repository's files counted.
 * Another base than before is recorded only while nothing is committed, so the next attempt starts
 * there, not at a task tree with no commit.
 */
const rebased = (
  batch: Batch,
  base: string | undefined,
  projectFiles: boolean | undefined,
): Batch => {
  const counted = projectFiles === undefined ? batch : { ...batch, projectFiles };
  if (base === undefined || base === batch.base) return counted;
  const { taskTree: _tree, starts: _starts, ...rest } = counted;
  return { ...rest, base };
};

/**
 * `batch` started at `commit` in `repo` unless it has a start there already: its first attempt
 * there, until the first that succeeded replaces it.
 */
export const startAt = (
  batch: Batch,
  { repo, commit }: { repo: string; commit: string },
  succeeded: boolean,
): Batch => {
  const key = repo.toLowerCase();
  const current = batch.starts?.[key];
  if (current !== undefined && (current.succeeded || !succeeded)) return batch;
  return { ...batch, starts: { ...batch.starts, [key]: { commit, succeeded } } };
};

function updateAttempt(
  state: State,
  event: AttemptEvent,
  update: (attempt: Attempt, step: Step) => Attempt,
): State {
  return updateBatch(state, event.batchId, (batch) => {
    const step = batch.steps.get(event.stepId);
    const attempt = step?.attempts.get(event.attempt);
    if (step === undefined || attempt === undefined) {
      throw attemptError(event, 'was never scheduled');
    }
    return {
      ...batch,
      steps: put(batch.steps, step.id, {
        ...step,
        attempts: put(step.attempts, event.attempt, update(attempt, step)),
      }),
    };
  });
}

/** The attempts of `steps` that neither finished nor were abandoned before. */
function unfinished(steps: ReadonlyMap<string, Step>): StoppedAttempt[] {
  return [...steps.values()].flatMap((step) =>
    [...step.attempts.values()].flatMap((attempt) =>
      attempt.phase === 'finished' || attempt.abandoned === true
        ? []
        : [{ stepId: step.id, attempt: attempt.attempt }],
    ),
  );
}

/**
 * `steps` after a `foedrum mash --override` onto the recipe `asking`: an answer to the Innkeeper
 * that no earlier override cut reaches its step's latest attempt and no later one. An attempt of
 * mash-in is one of the Innkeeper's too, whatever defaultRecipe names by now.
 */
const withAnswersCut = (
  steps: ReadonlyMap<string, Step>,
  asking: string,
): ReadonlyMap<string, Step> =>
  new Map(
    [...steps].map(([id, step]) => {
      const latest = nextAttemptOf(step) - 1;
      const inputs = step.inputs.map((input) => {
        const { name } = recipeVersion(step.attempts.get(input.attempt)?.recipe ?? '');
        return input.cutAt === undefined && (name === asking || name === MASH_IN)
          ? { ...input, cutAt: latest }
          : input;
      });
      return [id, { ...step, inputs }];
    }),
  );

/** The first attempt number of each of `batch`'s steps in a run that begins now. */
const runStartsOf = (batch: Batch): Record<string, number> =>
  Object.fromEntries([...batch.steps].map(([id, step]) => [id, nextAttemptOf(step)]));

/** The number the next attempt of `step` gets: one above its highest. */
const nextAttemptOf = (step: Step): number => Math.max(0, ...step.attempts.keys()) + 1;

/**
 * Marks every attempt that has not finished as abandoned, and as `stopped` when a person's stop
 * abandons it; one an earlier Stuck abandoned keeps how it was abandoned. A started attempt a
 * deadline's or a stall's Stuck abandons (`limited`), whichever step it names, is marked
 * `limitStopped`. A started attempt it abandons records `at`, when its brewed time ends.
 */
function abandon(
  steps: ReadonlyMap<string, Step>,
  stopped: boolean,
  limited: boolean,
  at: string,
): ReadonlyMap<string, Step> {
  const abandoned = new Map<string, Step>();
  for (const [id, step] of steps) {
    const attempts = new Map<number, Attempt>();
    for (const [number, attempt] of step.attempts) {
      attempts.set(
        number,
        attempt.phase === 'finished' || attempt.abandoned === true
          ? attempt
          : {
              ...attempt,
              abandoned: true,
              ...(stopped ? { stopped: true } : {}),
              ...(attempt.phase === 'started' ? { abandonedAt: at } : {}),
              ...(attempt.phase === 'started' && limited ? { limitStopped: true } : {}),
            },
      );
    }
    abandoned.set(id, { ...step, attempts });
  }
  return abandoned;
}

/** Whether a person decided `event`: not the Barkeeper, and not Foedrum on its own. */
export const ofPerson = ({
  by,
  via,
}: {
  by?: string | undefined;
  via?: Surface | undefined;
}): boolean => by !== 'foedrum' && via !== 'barkeeper';

/** A recipe's label on the issue, which counts as a person's choice. */
export const LABEL_CHOICE: Stand = { row: 'recipe chosen', by: 'a label on the issue' };

type Decided = Pick<
  Stand,
  'row' | 'by' | 'stepId' | 'toStepId' | 'attempt' | 'questions' | 'proof' | 'reviews'
>;

/**
 * `after` with what `event` adds to what stands against the Barkeeper; `batch` is the event's as it
 * was before. It refuses no event, so a log that folded before still does.
 */
function withStanding(after: State, event: Event, batch: Batch | undefined): State {
  switch (event.type) {
    case 'order.ranked':
      return ofPerson(event)
        ? withOrderStand(after, orderKey(event.order), { row: 'ranked', by: event.by })
        : after;
    case 'order.continued': {
      if (!ofPerson(event)) return after;
      const { by, order } = event;
      if (order !== undefined) {
        const key = orderKey(order);
        // No later event of an order that is over would end the stand.
        return orderOver(after, key) ? after : withOrderStand(after, key, { row: 'continued', by });
      }
      const claims = claimsByOrder(after);
      const live = liveOrders(after, claims);
      const keys = [...after.batches.values()].map((batch) =>
        orderKey(orderOfBatch(after, batch, claims)),
      );
      const open = [...new Set(keys)].filter((key) => live.has(key));
      return open.reduce<State>(
        (state, key) => withOrderStand(state, key, { row: 'continued with --all', by }),
        { ...after, continuedAll: by },
      );
    }
    default:
      break;
  }
  if (!('batchId' in event) || event.batchId === undefined) return after;
  const { batchId } = event;
  const known = after.standing?.get(batchId);
  const reached = known?.tips ?? {};
  let tips = reached;
  if (event.type === 'step.finished' && event.tip !== undefined && batch !== undefined) {
    const step = stepOf(batch, event.stepId);
    const attempt = step.attempts.get(event.attempt);
    // A proof's attempt starts where an earlier batch did, so its tip is none of this batch's work.
    const repo = attempt && !attempt.proof && ranIn(step, attempt)?.worktree.repo;
    if (repo) tips = { ...tips, [repo.toLowerCase()]: event.tip };
  }
  if (event.type === 'batch.rewound') {
    const shas = Object.entries(event.shas).map(([repo, sha]) => [repo.toLowerCase(), sha]);
    tips = { ...tips, ...Object.fromEntries(shas) };
  }
  const stands = known?.stands ?? [];
  const made = decidedBy(batch, stands, event).map((decided) => ({
    ...decided,
    ran: batch?.path?.length ?? 0,
    held: tips,
  }));
  const ended = withoutEndedOrder(after, event.type, batchId, batch);
  if (made.length === 0 && tips === reached) return ended;
  return {
    ...ended,
    standing: put(ended.standing ?? new Map(), batchId, { tips, stands: [...stands, ...made] }),
  };
}

const withOrderStand = (state: State, key: string, stand: Stand): State => ({
  ...state,
  orderStands: put(state.orderStands ?? new Map(), key, [
    ...(state.orderStands?.get(key) ?? []),
    stand,
  ]),
});

const withoutOrderStands = (state: State, key: string): State => {
  const orderStands = new Map(state.orderStands);
  orderStands.delete(key);
  return { ...state, orderStands };
};

/**
 * Whether `batch` brews nothing more: ended, or on tap with no pull request to wait for and no
 * approved plan whose breakdown is still to be recorded.
 */
export const brewedOut = (batch: Batch): boolean =>
  batchEnded(batch) ||
  (batch.lane.kind === 'on_tap' &&
    batch.lane.pullRequests.length === 0 &&
    (batch.decomposed === true || approvedPlan(batch) === undefined));

/**
 * The orders with something left to do, by `orderKey`: one of its batches brews on, or it is split,
 * not cancelled, and has a sub-order left to start.
 */
const liveOrders = (state: State, claims: Claims): ReadonlySet<string> => {
  const brewing = [...state.batches.values()].filter((batch) => !brewedOut(batch));
  const starting = [...state.orders.values()].filter(
    ({ batchIds, subOrders }) =>
      subOrders.some((each) => toStart(state.subOrders.get(each))) &&
      // Only a batch splits an order, so one with a sub-order to start has its batch.
      foldedBatch(state, batchIds.at(-1) as string).lane.kind !== 'cancelled',
  );
  return new Set([
    ...brewing.map((batch) => orderKey(orderOfBatch(state, batch, claims))),
    ...starting.map(({ issue }) => orderKey(orderRefOf(state, issue, claims))),
  ]);
};

/** The orders of `state` with something left to do, by `orderKey`. */
export const ordersLeft = (state: State): ReadonlySet<string> =>
  liveOrders(state, claimsByOrder(state));

/** Whether nothing of the order `key` is left to do. */
export const orderOver = (state: State, key: string): boolean => !ordersLeft(state).has(key);

/** Whether the orders `key` and `other` may be one ticket: a number, and the same by an alias. */
const maybeSame = (key: string, other: string): boolean =>
  (key.startsWith('#') && other.endsWith(key)) || (other.startsWith('#') && key.endsWith(other));

/** Whether a batch is still to come for `subOrder`: a person's entry never gets one. */
const toStart = (subOrder: SubOrder | undefined): boolean =>
  subOrder !== undefined &&
  subOrder.batchIds.length === 0 &&
  subOrder.merged === undefined &&
  subOrder.dropped === undefined &&
  !forAPerson(subOrder.touches);

/**
 * `after` without what stood on the order of `batchId` once the event of `type` left it over. It
 * stays while an order that may be of the same ticket is left: no event names the Brewery, so only
 * `decide` can tell, which ends it with `order.ended`.
 */
function withoutEndedOrder(
  after: State,
  type: Event['type'],
  batchId: string,
  was: Batch | undefined,
): State {
  const batch = after.batches.get(batchId);
  if (was === undefined || batch === undefined) return after;
  // Only these can leave an order over, so no other event reads every batch.
  const settles =
    type === 'batch.cancelled' ||
    type === 'sub_order.merged' ||
    type === 'sub_order.dropped' ||
    (!brewedOut(was) && brewedOut(batch));
  if (!settles) return after;
  const key = orderKey(orderOfBatch(after, batch));
  if (!after.orderStands?.has(key)) return after;
  const left = [...ordersLeft(after)];
  if (left.some((other) => other === key || maybeSame(key, other))) return after;
  return withoutOrderStands(after, key);
}

/** What a person decided by `event` on `batch`, as it stood before it, whose stands are `stands`. */
function decidedBy(batch: Batch | undefined, stands: readonly Stand[], event: Event): Decided[] {
  const stop = batch?.lane.kind === 'stuck' ? batch.lane.reason : undefined;
  const stepId = stop === undefined ? undefined : stepOfReason(stop);
  const here = stepId === undefined ? {} : { stepId };
  switch (event.type) {
    // A label is a person's: only the router's choice is Foedrum's.
    case 'batch.recipe_chosen':
      if (event.source !== 'human') return event.source === 'label' ? [LABEL_CHOICE] : [];
      return ofPerson(event) ? [{ row: 'recipe chosen', by: event.by }] : [];
    case 'batch.ordered':
      return event.by !== undefined && ofPerson(event)
        ? [{ row: 'ordered by hand', by: event.by }]
        : [];
    case 'batch.stuck': {
      const { reason } = event;
      return reason.kind === 'stopped' && ofPerson(reason)
        ? [{ row: 'stopped', by: reason.by, stepId: reason.stepId }]
        : [];
    }
    case 'pull_request.reviews_read': {
      const { pullRequest } = event;
      const recorded = new Set(
        stands.flatMap(({ reviews }) => (reviews?.pullRequest === pullRequest ? reviews.ids : [])),
      );
      // The note the Barkeeper typed to send it back is no decision of a person.
      const added = event.reviews.filter(({ id, via }) => !recorded.has(id) && via !== 'barkeeper');
      const [first] = added;
      return first === undefined
        ? []
        : [
            {
              row: 'review that asks for changes',
              by: first.by,
              reviews: { pullRequest, ids: added.map(({ id }) => id) },
            },
          ];
    }
    default:
      break;
  }
  if (!('by' in event) || !ofPerson(event)) return [];
  const { by } = event;
  switch (event.type) {
    case 'input.received':
      return [
        {
          row: 'question answered',
          by,
          stepId: event.stepId,
          questions: event.answers.map(({ q }) => q),
        },
      ];
    case 'batch.resumed':
      switch (event.action) {
        case 'retry': {
          const retried: Decided = { row: 'retried', by, ...here };
          // Retried after a person's stop, the batch goes on as one they continued.
          return stands.some(({ row }) => row === 'stopped')
            ? [{ row: 'continued', by }, retried]
            : [retried];
        }
        case 'skip':
          return [{ row: 'skipped', by, ...here }];
        case 'lauter':
          return [{ row: 'plan corrected with lauter', by, ...here }];
        case 'recipe':
          return [];
        case 'answer': {
          if (stop?.kind === 'sanitize') {
            return [{ row: 'continued or kept at a sanitize stop', by }];
          }
          // A held proof's skip; a continue records its approval beside it.
          if (stop?.kind === 'proof_changed') return [{ row: 'skipped', by, ...here }];
          const { findings } = event;
          if (findings === undefined || stepId === undefined) return [];
          const step = batch?.steps.get(stepId);
          const blocked = step === undefined ? undefined : latestAttempt(step)?.attempt;
          const marked = { by, stepId, ...(blocked === undefined ? {} : { attempt: blocked }) };
          return [
            ...(findings.ignore.length > 0 ? [{ ...marked, row: 'finding ignored' as const }] : []),
            ...(findings.fix.length > 0 ? [{ ...marked, row: 'finding marked fix' as const }] : []),
          ];
        }
        default: {
          const unhandled: never = event.action;
          throw new Error(`Unhandled action ${JSON.stringify(unhandled)}`);
        }
      }
    case 'batch.rewound':
      return [{ row: 'rewound', by, stepId: stepId ?? event.toStepId, toStepId: event.toStepId }];
    case 'batch.approved':
      return [{ row: 'plan, scope or gate approved', by, stepId: event.stepId }];
    case 'order.approved':
      return [{ row: 'continued at a changed issue', by }];
    case 'push.allowed':
      return [{ row: 'refused push allowed', by, stepId: event.stepId }];
    case 'proof.approved': {
      const attempt = batch?.steps.get(event.stepId)?.attempts.get(event.attempt);
      const proof = attempt?.phase === 'scheduled' ? attempt.proof : undefined;
      if (proof === undefined) return [];
      // A retry records the approval again, which decides nothing anew.
      return stands.some((stand) => isDeepStrictEqual(stand.proof, proof))
        ? []
        : [{ row: 'held proof continued', by, stepId: event.stepId, proof }];
    }
    case 'batch.taken_over':
      return [{ row: 'taken over', by }];
    case 'sub_order.merged':
    case 'sub_order.dropped':
      return [{ row: 'sub-order merged or dropped', by }];
    default:
      return [];
  }
}

function unreachable(event: never): never {
  throw new Error(`Unhandled event: ${JSON.stringify(event)}`);
}
