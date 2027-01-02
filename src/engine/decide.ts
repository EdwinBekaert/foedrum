// The batch state machine: the core of the command layer (docs/design/engine/lifecycle.md).
// It takes the folded state and one command, and returns the events to append or a refusal.
// Pure: the caller passes the time, and the recipes through a small interface.

import { isDeepStrictEqual } from 'node:util';
import { refusedForNoKill } from '../checks/red-proof.ts';
import { survivorsSentBack } from '../checks/step-commits.ts';
import {
  allInClaudeFolder,
  findingInClaudeFolder,
  ownFoldersNamed,
} from '../schemas/claude-folder.ts';
import {
  type Answer,
  type AttemptReads,
  type BaselineRecord,
  type Cleaning,
  type CoverageListing,
  type Event,
  type FailingPass,
  type GravityReading,
  type HeardComments,
  MAX_REVIEW_PATH_LENGTH,
  MOST_FAILED_CHECKS,
  MOST_HAND_STEPS,
  MOST_OPEN_FINDINGS,
  MOST_RECORDED_FINDINGS,
  MOST_REVIEW_COMMENTS,
  MOST_REVIEWS,
  type MutantPlace,
  type MutantRecord,
  type OrderRef,
  type OrderSecret,
  type OutOfTokens,
  type PlanBlocker,
  type PlanOrigin,
  type ProgramReport,
  type PullRequestOrigin,
  type RankPlace,
  type Receipt,
  type ReviewComment,
  type RightKind,
  type RoundsOut,
  type RunRecord,
  type ScheduleRoute,
  SEND_BACK_IDS,
  type StaleMap,
  type StuckOption,
  type StuckReason,
  type Surface,
  type SurvivorAnswer,
  type UnreportedTests,
  type Usage,
  type WaitCondition,
} from '../schemas/events.ts';
import type { HouseYeastSelection } from '../schemas/house-yeast.ts';
import type { ProposalSource } from '../schemas/lesson.ts';
import { type BlockerKind, type StoredFinding, tastingOf } from '../schemas/out-doc.ts';
import { panelOf } from '../schemas/pilot-panel.ts';
import { scopeOf } from '../schemas/pilot-scope.ts';
import { ChosenBy } from '../schemas/recipe.ts';
import type { ReviewDone } from '../schemas/review.ts';
import type { InfectionVerdict, Question, StepOutcome } from '../schemas/step-outcome.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import {
  check,
  type Decision,
  laneRefusal,
  noLauterOfScope,
  nonTerminal,
  noPlanToReview,
  notAllowed,
  planDigest,
  stoppedEnd,
} from './admit.ts';
import { outputOf } from './approved-plan.ts';
import {
  barkeeperClass,
  type KindCommand,
  keptText,
  needOf,
  ONCE_MAY,
  type OnBatch,
  rightOf,
  standsAgainst,
} from './barkeeper.ts';
import { comparisons } from './barkeeper-picks.ts';
import {
  askerOf,
  BROKEN_QUESTION,
  type BrokenReason,
  replaceable,
  replacementFor,
} from './broken-project.ts';
import { checkOf } from './check-of.ts';
import { passedOn } from './check-readings.ts';
import { claimOfOrder, namesOf } from './claim-order-of.ts';
import {
  calledAs,
  claimedName,
  claimStandingOf,
  latestBatch,
  liveOrderOf,
  orderSaid,
} from './claim-orders.ts';
import { effectKey } from './effect-key.ts';
import { cutFindingText } from './finding-text.ts';
import { fixesOf, fixKey, openFix } from './fixes.ts';
import {
  type Attempt,
  attemptsUnderWay,
  type Batch,
  blockedBy,
  foldedBatch,
  inFixRound,
  inRewindRound,
  type Lane,
  latestAttempt,
  latestStopOrder,
  ofPerson,
  onFindings,
  orderKey,
  orderOfBatch,
  ordersLeft,
  type Proof,
  type ProofApproval,
  pauseOf,
  roundRouteOf,
  runningAttempt,
  type State,
  type Step,
  unendedPullRequests,
} from './fold.ts';
import { gaugerOf, handedBackOf, handOnOf, handOverOf, provenStepOf } from './guard-refusal.ts';
import { GUEST_BRIEF_QUESTION } from './guest-brief.ts';
import type { MissingCapability } from './handover.ts';
import { same } from './issue-claims.ts';
import {
  attemptSources,
  innkeeperSources,
  provable,
  readAccepted,
  withProofMarks,
} from './learning-list.ts';
import { changesPlan } from './lens-rounds.ts';
import { holdText, limitsOf, routeHold } from './limits.ts';
import { lostReason, lostToStoppedDriver } from './lost-reason.ts';
import { dismissedSurvivorsOf } from './mutant-rounds.ts';
import {
  ORDER_CHANGED_QUESTION,
  type OrderChanges,
  PROOF_CHANGED_QUESTION,
} from './order-changes.ts';
import { ORDER_CLEANED_QUESTION, ORDER_SECRET_QUESTION } from './order-secrets.ts';
import { latestPlan } from './plan-comment.ts';
import { askedOf, reviewsRecord, waitingNotes } from './pr-reviews.ts';
import { brewingOf, openedPullRequest, openOf } from './pull-request.ts';
import { claimedPullRequestsOf } from './pull-request-claims.ts';
import {
  causeOf,
  fixHeld,
  fixRoundEnded,
  judgedNotOurs,
  judgedRerunOf,
  mergedWhileStuck,
  neverRanAgain,
  neverRanDue,
  noRerunWhy,
  type PullRequestProblem,
  pullRequestProblem,
  pullRequestRoute,
  pullRequestWhy,
  wentBackFor,
} from './pull-request-fix.ts';
import { PUSH_REFUSED_QUESTION, type PushRefusal, pushRefusedReason } from './push-refused.ts';
import { committed, ranIn } from './ran-in.ts';
import { rankRefusal } from './ranks.ts';
import {
  type Recipe,
  type Recipes,
  ranPastTestFirst,
  reviewsPlan,
  skippedByWhen,
} from './recipes.ts';
import { ownRepoOf } from './repository-of.ts';
import { notRecorded, recordedProblems } from './review-follow-up.ts';
import { atScope, scopeAt } from './scope-review.ts';
import { unreached, unresumedAfterDriverStop, unresumedOnAnotherAgent } from './session-resume.ts';
import {
  askedOf as askedOfBatch,
  type Repositories,
  recipesAsked,
  recipesFor,
  withReplaced,
} from './shelf.ts';
import { remediesFor } from './stop-history.ts';
import {
  answerForms,
  answerFormsOf,
  FINDINGS_ANSWER,
  findingsAnswer,
  recommendationOf,
  typedAnswers,
  verdictOf,
  whyNoAnswer,
} from './stuck-text.ts';
import { droppedRefusal } from './sub-order-dropped.ts';
import { mergedRefusal } from './sub-order-merged.ts';
import { succeededIn } from './succeeded-attempt.ts';
import { codeStands, onlyTestsSince, tasterWaiting, testsTasterOf } from './survivor-round.ts';
import { editOf, survivorsOf } from './survivors.ts';
import { ranAfter } from './task-tree.ts';
import { typedByBarkeeper } from './typed-by.ts';

/** Who issued a human command, and from where. */
interface Issuer {
  batchId: string;
  by: string;
  via: Surface;
}

/** The commands a human issues, mostly to get a Stuck batch moving again. */
export type HumanCommand =
  | ({ kind: 'retry' } & Issuer)
  | ({ kind: 'skip' } & Issuer)
  /**
   * `why`: the reason given with `allow` to a refused push. `findings`: the open findings of a
   * findings stop to fix and to ignore, by their numbers, each in exactly one list, with no
   * `answers`, or one list `all` for every open finding; `note`: what the person adds to an answer
   * of questions, of proposals or of findings, which the fix round, the session that asked or the
   * step after a choice of proposals is given. `findings.gauger`: the numbers of the open findings
   * about a test file the batch's Gauger committed, as the reader of the batch's commits found them;
   * a `fix` of one goes to the Gauger; none when none is. `base`: on the answer that chooses a
   * recipe, as the `recipe` command's.
   */
  | ({
      kind: 'answer';
      base?: string;
      answers: readonly Answer[];
      why?: string;
      findings?: {
        fix: readonly number[] | 'all';
        ignore: readonly number[] | 'all';
        gauger?: readonly number[];
        words?: {
          context?: readonly number[];
          call?: readonly number[];
          engine?: readonly number[];
        };
      };
      note?: string;
      /** The comment on the Brewery issue the answer was read from. */
      reply?: number;
      labelled?: true;
    } & Issuer)
  /**
   * `labelled`, here, above and on cancel, and `orders`: as `KindCommand`'s, only on the
   * Barkeeper's.
   * `refusedText`: why its reader refuses it, so that it is never accepted. `base`: the commit the
   * base branch of the order's repository is at as the recipe is chosen.
   */
  | ({
      kind: 'recipe';
      base?: string;
      recipe: string;
      reason: string;
      labelled?: true;
      orders?: OrderRef;
      refusedText?: string;
    } & Issuer)
  /**
   * `shas`: the commit of each repository at `toStepId`, by `owner/name`; `note`: what the person
   * wants from the step. `refusedCommit`: why a commit of `shas` is not one the Barkeeper may
   * rewind to, as the reader of the batch's commits found; only its rewind has one.
   */
  | ({
      kind: 'rewind';
      toStepId: string;
      shas: Readonly<Record<string, string>>;
      note?: string;
      refusedCommit?: string;
    } & Issuer)
  | ({ kind: 'cancel'; labelled?: true } & Issuer)
  /**
   * A person's sign-off of the plan a batch Stuck as `plan_review` waits with. `blockedBy`: the
   * issues its sub-orders wait for, checked on the code host by whoever issues it.
   */
  | ({ kind: 'approve'; blockedBy?: PlanBlocker[] } & Issuer)
  /** A person's choice to correct the plan a batch waits with a review of in a session. */
  | ({ kind: 'lauter' } & Issuer)
  /**
   * A new batch of an issue a person orders by hand (`foedrum order`): refused while the issue has
   * a live batch, a pull request with no recorded end, or a last claim held or
   * being released, or when it is a sub-order (`orderRefusal`). `claimedPullRequest`: the pull
   * request `foedrum pr` claimed, which the batch's order records.
   */
  | ({ kind: 'order_again'; order: OrderRef; claimedPullRequest?: PullRequestOrigin } & Issuer)
  /**
   * Hands the batch from the driver `from`, whose live lease runs `until`, to the driver `to`:
   * the caller reads that lease in the transaction that appends.
   */
  | ({ kind: 'take_over'; from: string; to: string; until: string; resumes?: string } & Issuer);

/**
 * How an attempt ended: a step outcome, or a brewer's `blocked` out doc with its blocker kind, and
 * for a routed Taster's its findings, whatever its verdict.
 */
export type Ending =
  | StepOutcome
  | {
      kind: 'blocked';
      blockerKind: BlockerKind;
      summary: string;
      findings?: readonly StoredFinding[];
      /**
       * The numbers, from 0, of the `findings` that name a place the Gauger's tests guard keeps
       * (`gaugerFindings`): they go to the Gauger, the rest along the step's own route.
       */
      ofGauger?: readonly number[];
      /**
       * The numbers, from 0, of the `findings` that name a file of the base's docs part: a round
       * whose every finding is one goes to the recipe's docs step.
       */
      ofDocs?: readonly number[];
      /** The brewer asked for the base: the round its findings go to merges it at its start. */
      needsBase?: true;
      /** The limit that refused the run, which `step.finished` records. */
      outOfTokens?: OutOfTokens;
      /** The provider refused the agent's key, which `step.finished` records. */
      refusedKey?: true;
      /** No agent of the backup chain could serve, so the attempt never ran. */
      unserved?: true;
      /** The push the secret scan refused, on an openPullRequest action's end. */
      refused?: PushRefusal;
      /** The push the remote refused or another pull request's branch held, on an openPullRequest action's end: a retry pushes it again. */
      rejected?: true;
      /** The tip of the base a check step's base merge conflicted with: its route's cause. */
      conflict?: { tip: string };
    };

/**
 * Events the engine records as they happen; they decide nothing about a batch's lane, `step.skipped`
 * included, which the driver records for a batch that is brewing already.
 */
export type RecordedEvent = Extract<
  Event,
  {
    type:
      | 'step.started'
      | 'step.skipped'
      | 'attempt.session'
      | 'order.decomposed'
      | 'order.checked'
      | 'bottle.opened'
      | 'release.observed'
      | 'system.mapped'
      | 'batch.recovered'
      | 'pull_request.ended'
      | 'pull_request.base_checked'
      | 'pull_request.base_check_slot'
      | 'pull_request.pair_checked'
      | 'pull_request.checks_pending'
      | 'pull_request.checks_finished'
      | 'pull_request.reviews_read'
      | 'pull_request.verdict_given'
      | 'pull_request.review_asked'
      | 'pull_request.review_started'
      | 'pull_request.review_ended'
      | 'pull_request.merge_after_set'
      | 'pull_request.merge_after_cleared'
      | 'pull_request.awaited_read'
      | 'pull_request.problem_decided'
      | 'pull_request.missed'
      | 'helper.ran'
      | 'effect.applied';
  }
>;

/** The commands the engine issues itself: the drivers and the supervisor. */
export type EngineCommand =
  | { kind: 'record'; event: RecordedEvent }
  /** A new batch of an order or sub-order, Ordered until it is routed by its deadline. */
  | {
      kind: 'order';
      batchId: string;
      order: OrderRef;
      parentBatchId?: string;
      /** A sub-order's plan entry. */
      plan?: PlanOrigin;
      /** The claimed target issue's title, as the pass that claimed it listed it. */
      title?: string;
      /** The proven Dependabot bump serve claimed, as it stood: no person ordered it. */
      claimedPullRequest?: PullRequestOrigin;
    }
  | {
      kind: 'route';
      batchId: string;
      recipe: string;
      reason: string;
      source: 'label' | 'router';
      /** As the `recipe` command's. */
      base?: string;
    }
  | {
      kind: 'finish';
      batchId: string;
      stepId: string;
      attempt: number;
      ending: Ending;
      /** On a success: the numbers, from 0, of its out doc's findings that name a docs file. */
      ofDocs?: readonly number[];
      /** The tip of the branch a brewer's attempt that succeeded committed on. */
      tip?: string;
      usage?: Usage;
      /** A check step's gravity readings, or a brewer's setup's. */
      readings?: readonly GravityReading[];
      /** A check step's: the test map it found stale without failing for it. */
      staleMap?: StaleMap;
      /** What a check step's uncovered-line check did not measure. */
      coverage?: CoverageListing;
      /** A check step's: the tests the Gauger named that its run's reports hold under no name. */
      unreported?: UnreportedTests;
      /** A Brett attempt's mutants, with what the engine's runs found. */
      mutants?: readonly MutantRecord[];
      /** The mutants of the round before whose verdict it dropped, their line gone. */
      droppedMutants?: readonly MutantPlace[];
      /** A red proof's: the survivors no test killed in a round its own red test proved. */
      survivorsLeft?: readonly MutantRecord[];
      /** The claims of a brewer's out doc that a test file catches a survivor, with what the engine found. */
      survivorAnswers?: readonly SurvivorAnswer[];
      /** A Brett attempt's unmutated runs, in the order they ran. */
      baselines?: readonly BaselineRecord[];
      /** What claude reported in its init event, when it came. */
      claude?: ProgramReport;
      /** What a brewer's attempt took, once its stream was read. */
      receipt?: Receipt;
      /** What a brewer's attempt did; kept only when it is not recorded as succeeded. */
      runRecord?: RunRecord;
      /** The house-yeast rules the attempt's plan gave it. */
      houseYeast?: HouseYeastSelection;
      /** The highest comment id per issue the attempt's plan told it. */
      commentsHeard?: readonly HeardComments[];
      /** The digests of what the attempt's plan had it read. */
      read?: AttemptReads;
      /** What its out doc handed over. */
      handover?: readonly string[];
      /** The capabilities its out doc reported missing. */
      missing?: readonly MissingCapability[];
      /** Its runner read an out doc, kept on the state branch: a failed attempt's line links it. */
      wroteOutDoc?: true;
      /** The driver stopped it when its batch's pause reached its stopAt. */
      paused?: true;
      /** The agent it asked for names a backup, so a limit or a refused key moves the step on. */
      movesOn?: true;
    }
  /** The supervisor found the attempt past its deadline (invariant I5). */
  | { kind: 'expire'; batchId: string; stepId: string; attempt: number }
  /** The supervisor found the lease of a running attempt expired: its process is lost. */
  | { kind: 'lose'; batchId: string; stepId: string; attempt: number; reason: string }
  /** The runner reported no progress for the recipe's stall limit. */
  | {
      kind: 'stall';
      batchId: string;
      stepId: string;
      attempt: number;
      lastProgressAt: Date;
      turnsWithoutProgress: number;
    }
  | { kind: 'wait'; batchId: string; on: WaitCondition }
  /** The supervisor found an Ordered batch past its routing deadline. */
  | { kind: 'unrouted'; batchId: string }
  /**
   * A driver's passes failed on the batch for an hour: the mark, and with `reading` a
   * brewing batch Stuck, since a failing reading may hide its deadline.
   */
  | {
      kind: 'mark_failing';
      batchId: string;
      pass: FailingPass;
      summary: string;
      since: string;
      reading: boolean;
    }
  /** The supervisor found a Conditioning or Stuck reminder due. */
  | { kind: 'remind'; batchId: string }
  /**
   * A driver that opens no session met the scheduled attempt of an interactive step: the batch
   * waits for a person to run it.
   */
  | { kind: 'await_session'; batchId: string; stepId: string; attempt: number }
  /** A claimed order's issue changed since its approval, before `attempt` read it. */
  | ({ kind: 'order_changed'; batchId: string; stepId: string; attempt: number } & OrderChanges)
  /**
   * The head of the pull request a batch claimed is not the one a person approved, before
   * `attempt` read it.
   */
  | {
      kind: 'head_moved';
      batchId: string;
      stepId: string;
      attempt: number;
      approved: string;
      now: string;
    }
  /** The issue a prove attempt runs again changed since its approval, before `attempt` read it. */
  | ({
      kind: 'proof_changed';
      batchId: string;
      stepId: string;
      attempt: number;
      repo: string;
      issue: number;
    } & OrderChanges)
  /**
   * The secret scan of a claimed order's issue found what looks like a secret in the text its
   * brewers would read, before `attempt` read it: the first findings and how many more.
   */
  | {
      kind: 'sanitize';
      batchId: string;
      stepId: string;
      attempt: number;
      found: OrderSecret[];
      more: number;
      /** Instead of a finding: the sanitizer changed text aimed at an AI agent. */
      cleaning?: Cleaning;
    }
  /**
   * A driver first takes the batch with an attempt scheduled and not started: that attempt's
   * deadline, set when it was scheduled, may have run out while no driver ran. Or a driver holds
   * the next start back for `delayMs`, through which the deadline must not run.
   */
  | { kind: 'take'; batchId: string; delayMs?: number }
  /**
   * A check step's scheduled attempt gets a slot under the Brewery's cap on check steps: its
   * deadline counts from now, its start, not from when it was scheduled.
   */
  | { kind: 'check_slot'; batchId: string; stepId: string; attempt: number }
  /**
   * A started attempt's wait for an evaluation issue began (`waiting`) or ended: the time it
   * waits does not count against its deadline.
   */
  | {
      kind: 'evaluation_wait';
      batchId: string;
      stepId: string;
      attempt: number;
      waiting: boolean;
    }
  /**
   * The supervisor found the batch's open pull request failed on `head`, the commit of its latest
   * push: the batch goes back along its recipe's onPullRequestFail route, or Stuck.
   */
  | {
      kind: 'fix_pull_request';
      batchId: string;
      pullRequest: string;
      head: string;
      cause: FixCause;
    }
  /**
   * The supervisor found the failed checks on `head` of the batch's open pull request judged not
   * this change's by the round that went back for them: they run again, once.
   */
  | { kind: 'rerun_checks'; batchId: string; pullRequest: string; head: string }
  /** Every pull request a Stuck batch was sent back from merged: it is done, as one on tap is. */
  | { kind: 'end_merged'; batchId: string };

/**
 * What is wrong with an open pull request that sends its batch back
 * (docs/design/intake/open-pull-requests.md): failed checks on its head, a failing check on its
 * merged tree with the base at `tip`, or a conflict with the base at `tip`, or the `reviews` of
 * someone in the Brewery's `users` that ask for changes.
 */
export type FixCause =
  | { kind: 'checks' }
  | { kind: 'merged_check'; tip: string }
  | { kind: 'conflict'; tip: string }
  | { kind: 'review'; reviews: readonly number[] };

/**
 * A person's pause of an order, or with no `order` of the whole Brewery and its intake, and its
 * lifting (docs/design/humans/pause.md). `stopAt`: when what still runs is stopped, and the zone
 * it was given in.
 */
export type PauseOrContinue =
  | {
      kind: 'pause';
      order?: OrderRef;
      by: string;
      via: Surface;
      why?: string;
      stopAt?: { at: Date; zone: string };
    }
  | { kind: 'continue'; order?: OrderRef; by: string; via: Surface };

/** A person's stop of an order: each of its brewing batches goes Stuck at once. */
export type Stop = { kind: 'stop'; order: OrderRef; by: string; via: Surface; why?: string };

/**
 * A person's rank of an order of the intake's queue.
 * `place`: marked "finish first", or a position kept as the arrival of the order that was there.
 */
export interface RankOrder {
  kind: 'rank';
  order: OrderRef;
  place: RankPlace;
  by: string;
  via: Surface;
  why?: string;
}

/**
 * A person's wind-down of the Brewery: the intake starts nothing new, what brews goes on.
 * Serve ends it, as it stops on it, or at its start when an earlier serve ended another way.
 */
export type WindDown = { kind: 'wind-down'; by: string; via: Surface } | { kind: 'end-wind-down' };

/**
 * A person's record that the work of `subOrders` merged in `pullRequest`, which no batch of theirs
 * opened (`foedrum merged`): one event each, or none when one is refused.
 */
export interface RecordMerged {
  kind: 'merged';
  subOrders: readonly number[];
  pullRequest: string;
  by: string;
  via: Surface;
}

/**
 * A person's record that `subOrders` are not built, and `reason` why (`foedrum drop`):
 * one event each, or none when one is refused.
 */
export interface RecordDropped {
  kind: 'drop';
  subOrders: readonly number[];
  reason: string;
  by: string;
  via: Surface;
}

/** A person's hand-over of the right of each of `right` to the Barkeeper, or its taking back. */
export interface RightChange {
  kind: 'grant' | 'revoke';
  right: RightKind | readonly RightKind[];
  by: string;
  via: Surface;
}

/**
 * A change of the counts of foedrum.jsonc by the Barkeeper, with each count old and new; its
 * writer writes the file in the transaction that records it, so it appends nothing else.
 */
export interface ChangeSettings {
  kind: 'concurrency';
  changes: readonly string[];
  by: string;
  via: Surface;
}

/** What a command of the Barkeeper carries beside what it asks. */
interface FromBarkeeper {
  /** Why, in its words: a command of a kind without it is refused. */
  barkeeperReason?: string;
  /** Typed after `foedrum pick`: recorded as what it would do, and not run. */
  pick?: true;
}

/**
 * A command on issues. `effect` is what its writes on the code host did, kept in the ledger; without
 * it the command records nothing, so it only asks whether it may be given.
 */
export type IssueCommand = {
  by: string;
  via: Surface;
  effect?: { key: BatchEffectKey; result: unknown };
} & (
  | { kind: 'group'; orders: readonly OrderRef[]; ticket?: OrderRef }
  | { kind: 'file'; order?: OrderRef }
  | { kind: 'label'; order: OrderRef; labels: readonly string[] }
  | { kind: 'close'; order: OrderRef }
  | { kind: 'ticket'; order: OrderRef; change: 'size' | 'milestone'; value: string }
  /** The close of the milestone `name`. */
  | { kind: 'milestone'; name: string }
);

/** A note the Barkeeper keeps for its later sessions. */
export interface Note {
  kind: 'note';
  text: string;
  by: string;
  via: Surface;
}

/** A hand step added to those that wait on the engineer, or `done` taking that number off. */
export type Todo = { kind: 'todo'; by: string; via: Surface } & (
  | { text: string; issue?: OrderRef | undefined }
  | { done: number }
);

/** A note on a pull request the Brewery opened, which sends it back to its brewers. */
export interface SendBack {
  kind: 'send-back';
  batchId: string;
  pullRequest: string;
  note: string;
  /** Problems a review recorded that go back with the note, by number. */
  points?: readonly number[];
  by: string;
  via: Surface;
}

/** A small fix of a pull request ordered, or the change of its open one answered. */
export interface SmallFix {
  kind: 'fix';
  batchId: string;
  pullRequest: string;
  asks:
    | { kind: 'order'; head: string; brewer: string; order: string }
    | { kind: 'approve'; commit: string }
    | { kind: 'refuse'; why: string };
  by: string;
  via: Surface;
}

export type Command = FromBarkeeper &
  (
    | HumanCommand
    | IssueCommand
    | SendBack
    | SmallFix
    | Note
    | Todo
    | RightChange
    | ChangeSettings
    | PauseOrContinue
    | Stop
    | WindDown
    | RankOrder
    | RecordMerged
    | RecordDropped
    | EngineCommand
  );

export interface Context {
  now: Date;
  recipes: Recipes;
  /** The Brewery's repositories, which a batch with none of its own may ask the recipes with. */
  repositories?: Repositories | undefined;
  /** How long a Conditioning or Stuck batch waits before the next reminder, in milliseconds. */
  reminderMs: number;
  /** How long an Ordered batch may wait to be routed, in milliseconds. */
  routingMs: number;
  /**
   * The Brewery's `lessonRepeats`, which a learning list is marked by its proofs with;
   * without it the list is asked as its crop made it.
   */
  lessonRepeats?: number | undefined;
  /**
   * The Brewery, `owner/name`, which an alias may name too: what a person decided on a ticket by one
   * of its names stands by the other, against a command of the Barkeeper's, until the orders of both
   * ended.
   */
  brewery?: string | undefined;
}

/** The options a Stuck batch offers for `reason`. */
export function stuckOptions(reason: StuckReason): StuckOption[] {
  switch (reason.kind) {
    case 'needs_input':
      return ['answer', ...withoutAnswer];
    // A findings stop that lists every open finding waits for a fix or an ignore of each.
    case 'blocked':
      return reason.roundsOut !== undefined &&
        reason.roundsOut.open.length > 0 &&
        reason.roundsOut.more === 0
        ? ['answer', ...withoutAnswer]
        : [...withoutAnswer];
    case 'attempts_exhausted':
    case 'deadline_passed':
    case 'waiting_for_session':
    case 'stalled':
    case 'stopped':
    case 'failing':
    case 'pull_request_failed':
      return [...withoutAnswer];
    // A plan to review: sign it off, correct it in a session, plan it again, choose another
    // recipe, or end it. A skip or a rewind would end the recipe on the
    // same plan again.
    case 'plan_review':
      return ['approve', 'lauter', 'retry', 'recipe', 'cancel'];
    // No step yet to skip, answer or rewind to: route it again, choose a recipe, or cancel it.
    case 'routing':
      return ['retry', 'recipe', 'cancel'];
    // A moved head asks nothing: only the pull request ordered again, after a cancel, is at the
    // head a person approves.
    case 'head_moved':
      return ['cancel'];
    // The one question: continue with the issue as it is, or stop (or skip, for a proof).
    // The one question of a secret in the issue: continue, keep or stop.
    // The one question of a refused push: stop, or cancel.
    case 'order_changed':
    case 'proof_changed':
    case 'sanitize':
    case 'push_refused':
    case 'guest_brief':
    // The one question of a repository's broken files: look again, replace them, or cancel.
    case 'broken_project':
      return ['answer', 'cancel'];
    default: {
      const unhandled: never = reason;
      throw new Error(`Unhandled stuck reason ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * The step a brewing batch whose reading fails goes Stuck on, read from the fold, since
 * its recipe may be what throws: its first running attempt. None with no attempt running, which a
 * retry could not schedule again, and none while a person works in an interactive session.
 */
export function failingStep(batch: Batch): string | undefined {
  if (batch.lane.kind !== 'brewing') return undefined;
  const running = [...batch.steps.values()].flatMap((step) => {
    const attempt = runningAttempt(step);
    return attempt === undefined ? [] : [{ stepId: step.id, attempt }];
  });
  const open = running.some(
    ({ attempt }) => attempt.phase === 'started' && attempt.interactiveSince !== undefined,
  );
  return open ? undefined : running[0]?.stepId;
}

const withoutAnswer: readonly StuckOption[] = ['retry', 'skip', 'recipe', 'rewind', 'cancel'];

/** The events `command` appends to `state`, or why it is refused. */
export function decide(state: State, command: Command, context: Context): Decision {
  try {
    const draft = new Draft(state, context);
    const events = run(draft, command);
    recordEndedOrders(draft, state);
    if (command.pick) {
      return ofPick(state, command as Extract<Command, { via: Surface }>, context, events);
    }
    const decision: Decision =
      'via' in command && typedByBarkeeper(command.via)
        ? ofBarkeeper(state, command, context, events)
        : { kind: 'accepted', events };
    // A pick is compared with a person's command alone: not with the Barkeeper's own, and not with
    // one Foedrum gives by itself.
    if (decision.kind === 'refused' || !('via' in command) || !ofPerson(command)) {
      return decision;
    }
    const compared = comparisons(state, draft.state, events, {
      command: command.kind,
      answer: answerOf(command as OnBatch, events),
      by: command.by,
      via: command.via,
      at: context.now.toISOString(),
    });
    return { kind: 'accepted', events: [...decision.events, ...compared] };
  } catch (error) {
    if (error instanceof Refusal) return { kind: 'refused', reason: error.message };
    throw error;
  }
}

/**
 * Records each order the command left over that had something standing on it, by each name of its
 * ticket (`namesOf`) once none of them has anything left. A rank or a continue names no batch, so
 * without this it would stand again once the order's batches are forgotten.
 */
function recordEndedOrders(draft: Draft, before: State): void {
  const stood = before.orderStands ?? new Map();
  if (stood.size === 0 || draft.events.length === 0) return;
  const was = ordersLeft(before);
  const left = ordersLeft(draft.state);
  const ended = new Map<string, OrderRef>();
  // Only an event of one of its batches ends an order, so one of them is for it.
  for (const batch of draft.state.batches.values()) {
    const order = orderOfBatch(draft.state, batch);
    const key = orderKey(order);
    const dropped = stood.has(key) && !draft.state.orderStands?.has(key);
    if (!dropped && (!was.has(key) || left.has(key))) continue;
    const names = namesOf(order, draft.context.brewery);
    if (names.some((each) => left.has(orderKey(each)))) continue;
    for (const each of names) if (stood.has(orderKey(each))) ended.set(orderKey(each), each);
  }
  for (const order of ended.values()) draft.push({ type: 'order.ended', order });
}

/** The Barkeeper's `--reason`; refused when it gave none, or a blank one. */
function reasonOf({ barkeeperReason }: FromBarkeeper): string {
  if (barkeeperReason === undefined || !/\S/.test(barkeeperReason)) {
    throw new Refusal('the Barkeeper says why: give --reason "<why>"');
  }
  return barkeeperReason;
}

/**
 * What the Barkeeper gets of a command that would be accepted from anyone else, so any other
 * refusal is said first. A command the table does not class as of a kind is refused, and so is one
 * with no reason or against what a person decided; an accepted one is recorded. On the engineer's
 * word (`once`) it needs no right, may answer what shows the engineer a list, a changed issue or
 * outside facts, and may undo a person's decision.
 */
function ofBarkeeper(
  state: State,
  command: Extract<Command, { via: Surface }>,
  { recipes: shelved, repositories, now, brewery }: Context,
  events: readonly Event[],
): Decision {
  const refused = (reason: string): Decision => ({ kind: 'refused', reason });
  if (barkeeperClass(command.kind) === 'memory') return { kind: 'accepted', events: [...events] };
  if (barkeeperClass(command.kind) !== 'kind') {
    return refused(`${command.kind} is the engineer's: no right hands it to the Barkeeper`);
  }
  const because = reasonOf(command);
  const asked = command as typeof command & KindCommand;
  const recipes =
    'batchId' in asked ? recipesFor(shelved, state, asked.batchId, repositories) : shelved;
  const need = needOf(state, recipes, asked);
  const at = now.toISOString();
  const once = command.via === 'once';
  if (!once && 'kind' in need && rightOf(state, need.kind) === undefined) {
    return {
      kind: 'refused',
      reason: `the Barkeeper has no right ${need.kind}: the engineer hands it over with foedrum grant ${need.kind}`,
      record: {
        type: 'command.refused',
        kind: need.kind,
        command: command.kind,
        // A record names a batch the log has, which an order not yet made is not.
        ...('batchId' in command && !('orders' in command) ? { batchId: command.batchId } : {}),
        by: command.by,
        via: command.via,
        at,
      },
    };
  }
  if (need.kept !== undefined && !(once && ONCE_MAY.has(need.kept))) {
    return refused(keptText(need.kept));
  }
  const stands = once ? undefined : standsAgainst(state, recipes, asked, brewery);
  if (stands !== undefined) return refused(stands);
  if (command.kind === 'rewind' && command.refusedCommit !== undefined) {
    return refused(command.refusedCommit);
  }
  if (command.kind === 'recipe' && command.refusedText !== undefined) {
    return refused(command.refusedText);
  }
  return {
    kind: 'accepted',
    events: [
      ...events.map((event) => (event.type === 'batch.resumed' ? { ...event, at } : event)),
      {
        type: 'barkeeper.decided',
        // Only `once` gets here for what no kind names.
        kind:
          'kind' in need
            ? need.kind
            : command.kind === 'skip' || command.kind === 'milestone'
              ? command.kind
              : 'questions',
        command: command.kind,
        ...decisionOf(state, asked, events),
        reason: because,
        ...(once ? { engineerAsked: true as const } : {}),
        by: command.by,
        // The record is of what the Barkeeper typed; what the command recorded says it was `once`.
        via: 'barkeeper',
        at,
      },
    ],
  };
}

/**
 * A pick: the command read as anyone's would be, so it is one the stop takes, and recorded for that
 * stop instead of run. Only of a kind the engineer could hand over and has not.
 */
function ofPick(
  state: State,
  command: Extract<Command, { via: Surface }>,
  { recipes, repositories, now }: Context,
  events: readonly Event[],
): Decision {
  // A pause, a continue, a count of foedrum.jsonc and the order of a new issue answer no stop.
  if (!('batchId' in command) || 'orders' in command) {
    throw new Refusal(`this ${command.kind} answers no Stuck batch's stop, so it cannot be picked`);
  }
  const batch = foldedBatch(state, command.batchId);
  const { lane } = batch;
  if (lane.kind !== 'stuck') {
    throw new Refusal(`batch ${command.batchId} is ${lane.kind}, not Stuck: nothing to pick for`);
  }
  const because = reasonOf(command);
  const asked = command as typeof command & OnBatch;
  const need = needOf(state, recipesFor(recipes, state, command.batchId, repositories), asked);
  if (need.kept !== undefined) throw new Refusal(keptText(need.kept));
  if (rightOf(state, need.kind) !== undefined) {
    throw new Refusal(
      `the Barkeeper has the right ${need.kind}: it runs ${command.kind} itself, so no pick is taken`,
    );
  }
  const made = {
    kind: need.kind,
    command: command.kind,
    answer: answerOf(asked, events),
    reason: because,
  };
  // The pick its stop already holds records nothing, so a session that repeats it grows no log.
  if (isDeepStrictEqual(batch.pick, { stop: latestStopOrder(batch), ...made })) {
    return { kind: 'accepted', events: [] };
  }
  return {
    kind: 'accepted',
    events: [
      {
        type: 'barkeeper.picked',
        batchId: command.batchId,
        ...made,
        by: command.by,
        via: command.via,
        at: now.toISOString(),
      },
    ],
  };
}

type Decided = Extract<Event, { type: 'barkeeper.decided' }>;

/**
 * What the record of `command` says of it, read from `state` before it: the order, what was asked,
 * what Foedrum had suggested and what the command answers.
 */
function decisionOf(
  state: State,
  command: KindCommand,
  events: readonly Event[],
): Pick<Decided, 'order' | 'asked' | 'suggested' | 'answer'> {
  if (command.kind === 'pause' || command.kind === 'continue') {
    return { order: command.order ?? 'all', answer: [] };
  }
  if (command.kind === 'concurrency') {
    return { order: 'all', answer: [...(command as typeof command & ChangeSettings).changes] };
  }
  if (command.kind === 'recipe' && command.orders !== undefined) {
    return { order: command.orders, answer: answerOf(command, events) };
  }
  if (command.kind === 'group' || command.kind === 'file') {
    const asked = command as typeof command & Extract<IssueCommand, { kind: 'group' | 'file' }>;
    if (asked.kind === 'file') return { order: asked.order ?? 'all', answer: [] };
    return { order: asked.ticket ?? 'all', answer: asked.orders.map(({ issue }) => `#${issue}`) };
  }
  if (command.kind === 'label' || command.kind === 'close') {
    const asked = command as typeof command & Extract<IssueCommand, { kind: 'label' | 'close' }>;
    return { order: asked.order, answer: asked.kind === 'label' ? [...asked.labels] : [] };
  }
  if (command.kind === 'ticket' || command.kind === 'milestone') {
    const asked = command as typeof command &
      Extract<IssueCommand, { kind: 'ticket' | 'milestone' }>;
    return asked.kind === 'ticket'
      ? { order: asked.order, answer: [asked.change, asked.value] }
      : { order: 'all', answer: ['close', asked.name] };
  }
  const batch = foldedBatch(state, command.batchId);
  const { issue, repo } = batch;
  const order = { issue, ...(repo === undefined ? {} : { repo }) };
  const answer = answerOf(command, events);
  if (batch.lane.kind !== 'stuck') return { order, answer };
  const { reason } = batch.lane;
  if (reason.kind === 'needs_input') {
    const questions = reason.questions.map(({ q }) => q);
    const answers = reason.questions.map(({ recommended }) => recommended);
    return { order, asked: { questions }, suggested: { answers }, answer };
  }
  const { best } = recommendationOf(batch, reason, remediesFor(state, batch));
  return {
    order,
    asked: { stop: reason.kind, ...('stepId' in reason ? { stepId: reason.stepId } : {}) },
    ...(best === undefined
      ? {}
      : {
          suggested:
            best.command === 'retry'
              ? { command: 'retry' as const }
              : { command: 'rewind' as const, toStepId: best.toStepId as string },
        }),
    answer,
  };
}

/**
 * The answers given, the recipe chosen or the step rewound to; nothing for any other command. The
 * findings are read from `events`, which write `all` out as numbers.
 */
function answerOf(command: OnBatch, events: readonly Event[]): string[] {
  switch (command.kind) {
    case 'answer': {
      const [findings] = events.flatMap((event) =>
        event.type === 'batch.resumed' && event.findings !== undefined ? [event.findings] : [],
      );
      if (findings === undefined) return command.answers.map(({ answer }) => answer);
      // By number, so the order they were typed in makes no other answer.
      return (['fix', 'ignore'] as const).flatMap((word) =>
        findings[word].length > 0
          ? [`${word} ${findings[word].toSorted((a, b) => a - b).join(',')}`]
          : [],
      );
    }
    case 'recipe':
      return [(command as typeof command & { recipe: string }).recipe];
    case 'rewind':
      return [command.toStepId];
    default:
      return [];
  }
}

/** Why a command is refused; `decide` returns it as a refusal. */
class Refusal extends Error {}

/** The events decided so far, each checked against the state the ones before it lead to. */
class Draft {
  state: State;
  readonly events: Event[] = [];
  readonly context: Context;

  constructor(state: State, context: Context) {
    this.state = state;
    this.context = context;
  }

  push(event: Event): void {
    const checked = check(this.state, event);
    if (checked.kind === 'refused') throw new Refusal(checked.reason);
    this.state = checked.state;
    this.events.push(event);
  }

  batch(batchId: string): Batch {
    const batch = this.state.batches.get(batchId);
    if (batch === undefined) throw new Refusal(`batch ${batchId} was never ordered`);
    return batch;
  }

  /** The recipes as the batch `batchId` asks them. */
  recipes(batchId: string): Recipes {
    const { recipes, repositories } = this.context;
    return recipesFor(recipes, this.state, batchId, repositories);
  }

  /** `ms` from now, as the events write times. */
  after(ms: number): string {
    return new Date(this.context.now.getTime() + ms).toISOString();
  }
}

/**
 * A batch ends with the pull request it claimed (`foedrum pr`) when that merges or closes, as a
 * cancel ends it, signed `foedrum`: no person decided it. A batch on tap has ended already.
 */
function endWithPullRequest(draft: Draft, event: Event): void {
  if (event.type !== 'pull_request.ended') return;
  const { batchId, pullRequest } = event;
  const batch = draft.batch(batchId);
  if (!claimedPullRequestsOf(batch).includes(pullRequest)) return;
  if (!nonTerminal.includes(batch.lane.kind)) return;
  draft.push({
    type: 'batch.cancelled',
    batchId,
    by: 'foedrum',
    via: 'terminal',
    at: draft.after(0),
  });
}

/** A panel's scaled-up orders are filed: its batch goes on as the rest of its answer says. */
function goOnFromFiled(draft: Draft, event: Event): void {
  if (event.type !== 'order.decomposed' || event.plan === undefined) return;
  const { batchId, plan } = event;
  const batch = draft.batch(batchId);
  const answer = panelOf(outputOf(batch, plan));
  if (answer === undefined) return;
  if (leftRecipe(draft, recipeOf(draft, batch), batchId, plan.stepId)) return;
  goOnFromPanel(draft, batchId, plan.stepId, answer);
}

/**
 * A panel's batch goes back to try the points its answer sends back, along the step's route, or on
 * when it sends none back.
 */
function goOnFromPanel(
  draft: Draft,
  batchId: string,
  stepId: string,
  { moreTrials, rebrew }: NonNullable<ReturnType<typeof panelOf>>,
): void {
  if (moreTrials.length === 0 && rebrew.length === 0) {
    continueAfter(draft, batchId, stepId);
    return;
  }
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const back = recipe.loopBack(batch, stepId, 'panel');
  if (back === undefined) {
    const summary = `step ${stepId} sends points back to step ${recipe.routesTo(stepId, 'panel')}, past its ${recipe.maxRounds(stepId, 'panel')} rounds`;
    stick(draft, batchId, { kind: 'blocked', stepId, blockerKind: 'findings', summary });
    return;
  }
  goBack(draft, batchId, back, { from: stepId, why: 'panel' });
}

/** A problem sent back, as a comment of the note's review: its place, and what shows it. */
const pointComment = (problem: ReviewDone['problems'][number]): ReviewComment => {
  const { number, path, line, what, evidence, checked, command = '', notShown } = problem;
  const claimed = notShown ? `Said to be run, not shown: ${command}` : `Run: ${command}`;
  const how = checked === 'run' ? claimed : 'Not said to be run.';
  return {
    id: number,
    path: path.slice(0, MAX_REVIEW_PATH_LENGTH) || '(no file named)',
    ...(line !== undefined && line > 0 ? { line } : {}),
    body: [`Problem ${number}: ${what}`, `Evidence: ${evidence}`, how].join('\n'),
  };
};

/** The problems `numbers` names, as the reviews of `pullRequest` recorded them. */
const pointComments = (
  batch: Batch,
  pullRequest: string,
  numbers: readonly number[],
): ReviewComment[] => {
  if (numbers.length > MOST_REVIEW_COMMENTS) {
    throw new Refusal(
      `a note takes at most ${MOST_REVIEW_COMMENTS} points: send the rest with a second one`,
    );
  }
  const recorded = recordedProblems(batch, pullRequest);
  return numbers.map((number) => {
    const problem = recorded.find((each) => each.number === number);
    if (problem === undefined) {
      throw new Refusal(notRecorded(pullRequest, `${number}`));
    }
    return pointComment(problem);
  });
};

/** Throws for a Stuck batch, which nothing `does` anything to. */
function refuseStuck(batchId: string, { lane }: Batch, does: string): void {
  if (lane.kind !== 'stuck') return;
  const { reason } = lane;
  const why = reason.kind === 'stopped' ? `${reason.by} stopped it` : 'see foedrum stuck';
  throw new Refusal(`batch ${batchId} is Stuck, so nothing ${does}: ${why}`);
}

/**
 * Records the note as one more review that asks for changes, ahead of GitHub's, so it sends the
 * batch back as they do. Each point sent with it is a comment of that review, and is to be fixed.
 */
function sendBack(draft: Draft, command: SendBack): void {
  const { batchId, pullRequest, note, by, via } = command;
  const batch = draft.batch(batchId);
  if (batch.pullRequestEnds?.[pullRequest] !== undefined) {
    throw new Refusal(`pull request ${pullRequest} has ended: nothing is sent back`);
  }
  refuseStuck(batchId, batch, 'sends it back');
  const open = openOf(draft.state, batch) ?? brewingOf(draft.state, batch);
  if (open?.url !== pullRequest) {
    throw new Refusal(`batch ${batchId} has no open pull request ${pullRequest} of its own`);
  }
  const { name } = batch.recipe as NonNullable<Batch['recipe']>;
  // A recipe that does not load runs nothing until it does, as for a review left on GitHub.
  const recipe = draft.recipes(batchId).find(name);
  if (recipe !== undefined) {
    // A note takes a review's route, so a route back for a conflict alone takes none.
    const from = pullRequestRoute(recipe);
    if (from === undefined || recipe.routesTo(from, 'pull_request') === undefined) {
      throw new Refusal(`recipe ${name} has no onPullRequestFail: nothing takes a note back`);
    }
  }
  const left = batch.pullRequestLeft;
  if (left?.pullRequest === pullRequest && left.head === open.head) {
    throw new Refusal(
      `a person skipped what was wrong with ${pullRequest}: a note would wait unread until a new push`,
    );
  }
  const { reviews: waiting, more: leftOut } = askedOf(batch, pullRequest);
  const notes = waitingNotes(batch, pullRequest);
  const points = [...new Set(command.points)];
  const comments = pointComments(batch, pullRequest, points);
  if (notes.some((each) => each.body === note && isDeepStrictEqual(each.comments, comments))) {
    throw new Refusal('that note already waits for its round');
  }
  if (notes.length >= MOST_REVIEWS) {
    throw new Refusal(`${MOST_REVIEWS} notes already wait for a round: a new one would be dropped`);
  }
  const sent = (batch.reviewsKept?.[pullRequest] ?? []).filter(({ via }) => via !== undefined);
  const all = [
    ...notes,
    { id: SEND_BACK_IDS + sent.length + 1, by, body: note, comments, via },
    ...waiting.filter((review) => review.via === undefined),
  ];
  draft.push(reviewsRecord(batchId, pullRequest, all, leftOut));
  for (const number of points) {
    const type = 'pull_request.problem_decided';
    const point = { type, batchId, pullRequest, number, outcome: 'fix', by, via } as const;
    draft.push({ ...point, at: draft.after(0) });
  }
}

/**
 * Records the order of a small fix, or the answer to the change that waits for one. A pull request
 * has one open fix at a time, and only while its batch is on tap: a fix round pushes over it.
 */
function smallFix(draft: Draft, { batchId, pullRequest, asks, by, via }: SmallFix): void {
  const batch = draft.batch(batchId);
  refuseStuck(batchId, batch, 'fixes it');
  const { lane } = batch;
  if (lane.kind !== 'on_tap') {
    throw new Refusal(`batch ${batchId} is ${lane.kind}: a small fix waits until it is on tap`);
  }
  const open = openFix(draft.state, batchId, pullRequest);
  const record = (n: number, what: string | undefined, result: unknown): void => {
    const key = effectKey.encode(fixKey(batchId, n, what));
    draft.push({ type: 'effect.applied', key, result, by, via });
  };
  if (asks.kind === 'order') {
    if (open !== undefined) {
      throw new Refusal(
        `a fix of ${pullRequest} by ${open.brewer} is open already: one runs at a time`,
      );
    }
    const { head, brewer, order } = asks;
    const n = fixesOf(draft.state, batchId).length + 1;
    record(n, undefined, { pullRequest, head, brewer, order });
    return;
  }
  const waits = open?.approved === false ? open.change?.commit : undefined;
  if (open === undefined || waits === undefined) {
    throw new Refusal(`no change of a fix of ${pullRequest} waits for an answer`);
  }
  if (asks.kind === 'approve' && asks.commit !== waits) {
    throw new Refusal(
      `the change that waits is ${waits.slice(0, 7)}, not ${asks.commit.slice(0, 7)}: read it with foedrum fix --show`,
    );
  }
  const why = asks.kind === 'refuse' ? { why: asks.why } : {};
  record(open.n, `answer.${open.time}`, { commit: waits, ...why });
}

function todo(draft: Draft, command: Todo): void {
  const { by, via } = command;
  const at = draft.after(0);
  const { added, waiting } = draft.state.handSteps ?? { added: 0, waiting: new Map() };
  if ('done' in command) {
    if (!waiting.has(command.done)) throw new Refusal(`no hand step ${command.done} waits`);
    draft.push({ type: 'hand_step.done', number: command.done, by, via, at });
    return;
  }
  if (waiting.size >= MOST_HAND_STEPS) {
    throw new Refusal(
      `${MOST_HAND_STEPS} hand steps already wait: take one off with foedrum todo done before you add another`,
    );
  }
  const { text, issue } = command;
  const number = added + 1;
  const named = issue === undefined ? {} : { issue };
  draft.push({ type: 'hand_step.added', number, text, ...named, by, via, at });
}

function run(draft: Draft, command: Command): Event[] {
  switch (command.kind) {
    case 'grant':
    case 'revoke': {
      const { right, by, via } = command;
      const type = command.kind === 'grant' ? 'right.granted' : 'right.revoked';
      for (const kind of [right].flat()) {
        draft.push({ type, kind, by, via, at: draft.after(0) });
      }
      break;
    }
    case 'concurrency':
      break;
    case 'group':
    case 'file':
    case 'label':
    case 'close':
    case 'ticket':
    case 'milestone': {
      if (command.effect === undefined) break;
      const { by, via, effect } = command;
      const key = effectKey.encode(effect.key);
      draft.push({ type: 'effect.applied', key, result: effect.result, by, via });
      break;
    }
    case 'send-back':
      sendBack(draft, command);
      break;
    case 'fix':
      smallFix(draft, command);
      break;
    case 'note': {
      const { text, by, via } = command;
      draft.push({ type: 'barkeeper.noted', text, by, via, at: draft.after(0) });
      break;
    }
    case 'todo':
      todo(draft, command);
      break;
    case 'record':
      draft.push(command.event);
      endWithPullRequest(draft, command.event);
      goOnFromFiled(draft, command.event);
      break;
    case 'order': {
      const { batchId, order, parentBatchId, plan, title, claimedPullRequest } = command;
      // The intake's claim of a target issue waits on the code host between its read and this
      // order, so `foedrum order` may have ordered the issue in between.
      if (order.repo !== undefined) refuseOrder(draft.state, batchId, order, busy);
      // pause --all holds the intake: nothing is ordered or claimed.
      if (draft.state.pauses.all !== undefined && !draft.state.batches.has(batchId)) {
        throw new Refusal('the Brewery is paused: nothing is ordered until foedrum continue --all');
      }
      // A wind-down holds the intake the same way, until serve stops on it.
      if (draft.state.windDown !== undefined && !draft.state.batches.has(batchId)) {
        throw new Refusal(
          'the Brewery is winding down: nothing is ordered until serve has stopped',
        );
      }
      draft.push({
        type: 'batch.ordered',
        batchId,
        order: { ...order },
        ...(parentBatchId === undefined ? {} : { parentBatchId }),
        ...(plan === undefined ? {} : { plan: { ...plan } }),
        routeBy: draft.after(draft.context.routingMs),
        at: draft.after(0),
        ...(title === undefined ? {} : { title }),
        ...(claimedPullRequest === undefined
          ? {}
          : { claimedPullRequest: { ...claimedPullRequest } }),
      });
      break;
    }
    case 'rank': {
      const { order, place, by, via, why } = command;
      const refused = rankRefusal(draft.state, order);
      if (refused !== undefined) throw new Refusal(refused);
      draft.push({
        type: 'order.ranked',
        order: { ...order },
        place: { ...place },
        by,
        via,
        ...(why === undefined ? {} : { why }),
      });
      break;
    }
    case 'unrouted':
      unrouted(draft, command.batchId);
      break;
    case 'route': {
      requireLane(draft.batch(command.batchId), 'route', ['ordered', 'conditioning']);
      const { batchId, recipe, reason, source } = command;
      // Broken files of the repository: the order asks about them in place of starting.
      if (asksAboutFiles(draft, batchId, command.base)) break;
      const { recipeType, firstStep, recorded } = choosing(draft, batchId, command.base, recipe);
      draft.push({
        type: 'batch.recipe_chosen',
        batchId,
        recipe,
        recipeType,
        reason,
        source,
        ...recorded,
      });
      enter(draft, batchId, firstStep);
      break;
    }
    case 'recipe': {
      const { batchId, recipe, reason, by, via, orders } = command;
      if (orders !== undefined) {
        run(draft, { kind: 'order_again', batchId, order: orders, by, via });
      }
      const batch = draft.batch(batchId);
      requireLane(batch, 'recipe', ['ordered', 'conditioning', 'stuck']);
      requireOffer(batch, 'recipe');
      const { recipeType, firstStep, recorded } = choosing(draft, batchId, command.base, recipe);
      draft.push({
        type: 'batch.recipe_chosen',
        batchId,
        recipe,
        recipeType,
        reason,
        source: 'human',
        by,
        via,
        ...recorded,
      });
      if (batch.lane.kind === 'stuck') {
        draft.push({ type: 'batch.resumed', batchId, by, via, action: 'recipe' });
      }
      enter(draft, batchId, firstStep);
      break;
    }
    case 'finish':
      finish(draft, command);
      break;
    case 'expire':
      expire(draft, command);
      break;
    case 'lose':
      lose(draft, command);
      break;
    case 'stall': {
      const { batchId, stepId, attempt, lastProgressAt, turnsWithoutProgress } = command;
      started(requireLane(draft.batch(batchId), 'stall', ['brewing']), stepId, attempt);
      stick(draft, batchId, {
        kind: 'stalled',
        stepId,
        lastProgressAt: lastProgressAt.toISOString(),
        turnsWithoutProgress,
      });
      break;
    }
    case 'wait': {
      const { batchId, on } = command;
      requireLane(draft.batch(batchId), 'wait', ['ordered', 'conditioning']);
      if (on.kind === 'sibling') {
        if (on.batchId === batchId) throw new Refusal(`batch ${batchId} cannot wait for itself`);
        if (!draft.state.batches.has(on.batchId)) {
          throw new Refusal(`sibling batch ${on.batchId} was never ordered`);
        }
      }
      draft.push({
        type: 'batch.waiting',
        batchId,
        on,
        remindAt: draft.after(draft.context.reminderMs),
      });
      break;
    }
    case 'remind':
      remind(draft, command.batchId);
      break;
    case 'await_session':
      awaitSession(draft, command);
      break;
    case 'order_changed':
      orderChanged(draft, command);
      break;
    case 'head_moved':
      headMoved(draft, command);
      break;
    case 'sanitize':
      sanitize(draft, command);
      break;
    case 'proof_changed':
      proofChanged(draft, command);
      break;
    case 'mark_failing': {
      const { batchId, pass, summary, since, reading } = command;
      const batch = draft.batch(batchId);
      const stepId = reading ? failingStep(batch) : undefined;
      if (batch.failing !== undefined && stepId === undefined) {
        throw new Refusal(`batch ${batchId} is already marked failing`);
      }
      if (batch.failing === undefined) {
        draft.push({ type: 'batch.failing', batchId, pass, summary, since });
      }
      if (stepId !== undefined) {
        stick(draft, batchId, { kind: 'failing', stepId, pass, summary, since });
      }
      break;
    }
    case 'fix_pull_request':
      fixPullRequest(draft, command);
      break;
    case 'rerun_checks':
      rerunChecks(draft, command);
      break;
    case 'end_merged': {
      const { batchId } = command;
      const pullRequests = mergedWhileStuck(draft.batch(batchId));
      if (pullRequests.length === 0) {
        throw new Refusal(
          `batch ${batchId} is not Stuck with every pull request it was sent back from merged`,
        );
      }
      draft.push({ type: 'batch.on_tap', batchId, pullRequests });
      break;
    }
    case 'retry': {
      const { batchId, by, via } = command;
      const { reason } = stuckLane(draft.batch(batchId), 'retry');
      // Neither stop has a step: a stop about broken files offers no retry at all.
      if (reason.kind === 'routing' || reason.kind === 'broken_project') {
        // Back to Ordered, for the intake to route again by a new deadline.
        const routeBy = draft.after(draft.context.routingMs);
        draft.push({ type: 'batch.resumed', batchId, by, via, action: 'retry', routeBy });
        break;
      }
      draft.push({ type: 'batch.resumed', batchId, by, via, action: 'retry' });
      // Back along the route once more: a person's round past its rounds.
      if (reason.kind === 'pull_request_failed') {
        const { stepId, pullRequest, head, cause } = reason;
        const recipe = recipeOf(draft, draft.batch(batchId));
        const goto = recipe.routesTo(
          stepId,
          pullRequestWhy(recipe, stepId, cause?.kind === 'conflict'),
        );
        if (goto === undefined) {
          throw new Refusal(
            `step ${stepId} of batch ${batchId} has no onPullRequestFail route any more`,
          );
        }
        const tip = cause === undefined ? {} : routeCause(cause);
        schedule(draft, batchId, goto, {
          route: { from: stepId, why: 'pull_request', pullRequest, head, ...tip },
        });
        break;
      }
      // A plan again, in a session of its own: the attempt before it succeeded; after a lauter, in
      // the step that planned, never another session.
      if (reason.kind === 'plan_review') {
        schedule(draft, batchId, planStep(draft, batchId, reason.stepId));
        break;
      }
      const left = lensGroupLeft(
        draft.batch(batchId),
        recipeOf(draft, draft.batch(batchId)),
        reason.stepId,
      );
      if (left !== undefined) {
        resumeChildren(draft, batchId, left);
        settle(draft, batchId, left);
        break;
      }
      if (listProvedBy(recipeOf(draft, draft.batch(batchId)), reason.stepId) !== undefined) {
        resumeProofs(draft, batchId, reason.stepId, (each) =>
          each.phase === 'finished' || stoppedRunning(each) ? { retry: true } : {},
        );
        break;
      }
      schedule(draft, batchId, reason.stepId, { retry: true });
      resumeGroup(draft, batchId, reason.stepId);
      break;
    }
    case 'skip': {
      const { batchId, by, via } = command;
      const { reason } = stuckLane(draft.batch(batchId), 'skip');
      if (reason.kind === 'routing' || reason.kind === 'broken_project') {
        throw new Refusal(`batch ${batchId} has no step to skip`);
      }
      draft.push({ type: 'batch.resumed', batchId, by, via, action: 'skip' });
      const batch = draft.batch(batchId);
      const recipe = recipeOf(draft, batch);
      // The findings of the Taster beside Brett still wait for the round of survivors it skips.
      const waiting = besideRound(batch, reason.stepId);
      // Only a blocked stop says where its skip goes (`skipsTo`): the other stops go on in recipe
      // order, but for a round that findings wait for.
      const sender =
        reason.kind === 'blocked' || waiting !== undefined
          ? skipSender(recipe, batch, reason.stepId)
          : undefined;
      if (sender !== undefined && waiting !== undefined) {
        sendTaster(draft, batchId, waiting);
        break;
      }
      const from = sender ?? reason.stepId;
      if (skipBeside(draft, batchId, reason.stepId, from)) break;
      // A skipped prove attempt leaves its rule unproved: the list is still asked.
      const listed = listProvedBy(recipe, from);
      if (listed !== undefined) {
        askProved(draft, batchId, listed, from);
        break;
      }
      // A skip of a child skips the rest of its group.
      const left = lensGroupLeft(batch, recipe, from);
      continueAfter(draft, batchId, left ?? recipe.group(from) ?? from);
      break;
    }
    case 'answer':
      answer(draft, command);
      break;
    case 'rewind':
      rewind(draft, command);
      break;
    case 'approve':
      approve(draft, command);
      break;
    case 'lauter':
      lauter(draft, command);
      break;
    case 'cancel': {
      const { batchId, by, via } = command;
      const { lane } = requireLane(draft.batch(batchId), 'cancel', nonTerminal);
      // The orders that waited for its question are routed again by a new deadline.
      const asked = lane.kind === 'stuck' && lane.reason.kind === 'broken_project';
      draft.push({
        type: 'batch.cancelled',
        batchId,
        by,
        via,
        at: draft.after(0),
        ...(asked ? { routeBy: draft.after(draft.context.routingMs) } : {}),
      });
      break;
    }
    case 'order_again': {
      const { batchId, order, by, via, claimedPullRequest } = command;
      refuseOrder(draft.state, batchId, order, orderRefusal);
      draft.push({
        type: 'batch.ordered',
        batchId,
        order: { ...order },
        routeBy: draft.after(draft.context.routingMs),
        at: draft.after(0),
        by,
        via,
        ...(claimedPullRequest === undefined
          ? {}
          : { claimedPullRequest: { ...claimedPullRequest } }),
      });
      break;
    }
    case 'take_over': {
      const { batchId, by, via, from, to, until, resumes } = command;
      requireLane(draft.batch(batchId), 'take over', nonTerminal);
      const event = { type: 'batch.taken_over', batchId, by, via, from, to, until } as const;
      draft.push(resumes === undefined ? event : { ...event, resumes });
      break;
    }
    case 'pause':
      pause(draft, command);
      break;
    case 'continue':
      lift(draft, command);
      break;
    case 'stop':
      stop(draft, command);
      break;
    case 'wind-down':
      if (draft.state.windDown !== undefined) {
        throw new Refusal('the Brewery is already winding down: serve stops when no batch brews');
      }
      draft.push({ type: 'wind_down.started', by: command.by, via: command.via });
      break;
    case 'end-wind-down':
      draft.push({ type: 'wind_down.ended' });
      break;
    case 'take':
      rescheduleWaiting(draft, command.batchId, command.delayMs);
      break;
    case 'check_slot':
      rescheduleCheck(draft, command);
      break;
    case 'evaluation_wait':
      evaluationWait(draft, command);
      break;
    case 'merged': {
      const { subOrders, pullRequest, by, via } = command;
      const why = mergedRefusal(draft.state, subOrders, pullRequest);
      if (why !== undefined) throw new Refusal(why);
      for (const issue of subOrders) {
        const batchId = orderBatchOf(draft.state, issue);
        const at = draft.after(0);
        draft.push({ type: 'sub_order.merged', batchId, issue, pullRequest, by, via, at });
      }
      break;
    }
    case 'drop': {
      const { subOrders, reason, by, via } = command;
      const why = droppedRefusal(draft.state, subOrders, reason);
      if (why !== undefined) throw new Refusal(why);
      for (const issue of subOrders) {
        const batchId = orderBatchOf(draft.state, issue);
        const at = draft.after(0);
        draft.push({ type: 'sub_order.dropped', batchId, issue, reason, by, via, at });
      }
      break;
    }
    default: {
      const unhandled: never = command;
      throw new Error(`Unhandled command ${JSON.stringify(unhandled)}`);
    }
  }
  return draft.events;
}

/**
 * Why a person may not order `order` again now, or undefined: the issue is a sub-order,
 * which its decomposition orders, or `busy` says why.
 */
export function orderRefusal(state: State, order: OrderRef): string | undefined {
  const { issue, repo } = order;
  const subOrder = repo === undefined ? state.subOrders.get(issue) : undefined;
  if (subOrder !== undefined) {
    return `issue #${issue} is a sub-order of #${subOrder.order}; its decomposition orders it`;
  }
  // Its batches are the claimed issue's, which a new claim orders again.
  const claimed = repo === undefined ? claimOfOrder(state, issue) : undefined;
  if (claimed?.repo !== undefined) {
    return `issue #${issue} is the order of ${claimed.repo}#${claimed.issue}; foedrum order ${issue} orders it again`;
  }
  return busy(state, order);
}

/**
 * Why the issue of `order` may not get a new batch now, or undefined: one of its batches is live,
 * a Brewery issue's batch on tap has a pull request with no recorded end, or the claim of
 * a target issue's batch is still held or being released. A new claim made before
 * that release would lose its ref to it.
 */
function busy(state: State, order: OrderRef): string | undefined {
  const { issue, repo } = order;
  for (const batch of state.batches.values()) {
    if (batch.issue !== issue) continue;
    const ofRepo = batch.repo;
    if (ofRepo === undefined ? repo !== undefined : repo === undefined || !same(ofRepo, repo)) {
      continue;
    }
    const of = orderSaid(state, order);
    if (nonTerminal.includes(batch.lane.kind)) return `${of} is still ${batch.lane.kind}`;
    if (ofRepo === undefined) {
      // A number reaches its issue's one live batch, which a later batch would hide.
      const open = unendedPullRequests(batch);
      if (open.length === 0) continue;
      // Brew of the number reads the latest batch's ends, so an older batch's is serve's alone.
      const older = latestBatch(state.batches.values(), issue, undefined)?.id !== batch.id;
      const reads = older ? 'foedrum serve' : `foedrum brew ${issue} or foedrum serve`;
      return `${of} is on tap with a pull request with no recorded end, ${open.join(' ')}: ${reads} reads it if it ended; otherwise close it first`;
    }
    const standing = claimStandingOf(state, batch, ofRepo);
    switch (standing) {
      case 'held':
        return `${of} holds its claim until its pull requests end`;
      case 'releasing':
        return `the release of the claim of ${of} is still due: foedrum serve applies it, then foedrum order ${liveOrderOf(state, order) ?? claimedName(batch)} again`;
      case 'released':
        continue;
      default:
        return standing satisfies never;
    }
  }
  return undefined;
}

/** Refuses `order` for `why`, unless `batchId` was ordered before: the fold says so instead. */
function refuseOrder(
  state: State,
  batchId: string,
  order: OrderRef,
  why: (state: State, order: OrderRef) => string | undefined,
): void {
  if (state.batches.has(batchId)) return;
  const refusal = why(state, order);
  if (refusal !== undefined) throw new Refusal(refusal);
}

/** Records how the attempt ended, and moves the batch on as its recipe routes the ending. */
function finish(draft: Draft, command: Extract<Command, { kind: 'finish' }>): void {
  const {
    batchId,
    stepId,
    attempt,
    ending,
    tip,
    usage,
    readings,
    staleMap,
    coverage,
    unreported,
    mutants,
    droppedMutants,
    survivorsLeft,
    survivorAnswers,
    baselines,
    claude,
    receipt,
    runRecord,
    houseYeast,
    commentsHeard,
    read,
    handover,
    missing,
    wroteOutDoc,
    paused,
    movesOn,
  } = command;
  // The cancelled end of an attempt a person's stop abandoned is recorded, and the batch stays
  // Stuck: its retry resumes the session and spends no attempt.
  const byStop =
    ending.kind === 'cancelled' &&
    draft.batch(batchId).lane.kind === 'stuck' &&
    stoppedEnd(draft.state, { batchId, stepId, attempt, outcome: ending }) === undefined;
  const recipe = byStop
    ? undefined
    : recipeOf(draft, requireLane(draft.batch(batchId), 'finish', ['brewing']));
  // A blocked out doc is a final failure of its attempt; the blocker kind routes it below.
  const outcome: StepOutcome =
    ending.kind === 'blocked'
      ? {
          kind: 'failed',
          retryable: false,
          reason: `${blockedBy(ending.blockerKind)}${ending.summary}`,
        }
      : ending;
  const stopped = !byStop && paused === true && stoppedByPause(draft, command);
  // The findings the end names as the Gauger's or as about a doc, of those `step.finished` keeps.
  const recordedOf = (numbers: readonly number[] = []): number[] =>
    numbers.filter((number) => number < MOST_RECORDED_FINDINGS);
  const ofGauger = recordedOf(ending.kind === 'blocked' ? ending.ofGauger : []);
  const ofDocs = recordedOf(
    ending.kind === 'blocked' ? ending.ofDocs : ending.kind === 'succeeded' ? command.ofDocs : [],
  );
  // A blocked Taster's findings, and those of one that approves with a finding about a doc, which
  // is kept from the code round as a blocked one's is.
  const found =
    ending.kind === 'blocked'
      ? ending.findings
      : ending.kind === 'succeeded' && ofDocs.length > 0
        ? tastingOf(ending.output)?.findings
        : undefined;
  // The Gauger's round of an answer that fixes code findings too, read before its end is folded: the
  // code findings waiting for it go to the code round it hands on to.
  const waiting = draft.batch(batchId);
  const { fixing } = waiting;
  const handOn =
    fixing?.later !== undefined && inFixRound(waiting, stepId, attempt)
      ? { from: fixing.stepId, back: recipe?.routesTo(fixing.stepId, 'findings') }
      : undefined;
  // The Taster of the tests of a round Brett's survivors sent sends nothing back: that round was
  // the one send-back. Its findings are held for a later Taster.
  const proof = recipe?.proofBefore(stepId);
  const held =
    proof !== undefined &&
    ending.kind === 'blocked' &&
    ending.blockerKind === 'findings' &&
    survivorsSentBack(waiting, proof.proven, proof.red).length > 0;
  // A survivor round whose tests kill no survivor goes on, and its end says so.
  const wentOn = refusedForNoKill(outcome);
  // A blocking Brett step's end on survivors. A step its recipe lost has no route to ask about:
  // `leftRecipe` below stops the batch.
  const onSurvivors =
    ending.kind === 'blocked' &&
    ending.blockerKind === 'findings' &&
    survivorsOf(mutants).length > 0 &&
    recipe?.has(stepId) === true;
  // So does the end of a blocking Brett step whose send-backs are used up: its survivors are only
  // recorded, for the leftovers issue (mutants-cap.ts).
  const survivorsNoted =
    onSurvivors &&
    recipe.rounds(waiting, stepId, 'findings') !== undefined &&
    recipe.loopBack(waiting, stepId, 'findings') === undefined &&
    !allInClaudeFolder(ending.findings ?? []);
  // Survivors whose round goes past a step the batch skipped with test-first off: no red proof
  // runs there, so the step's next attempt runs them again.
  const past =
    onSurvivors && !survivorsNoted ? ranPastTestFirst(recipe, waiting, stepId) : undefined;
  // A limit or a refused key: the next start asks the chain, and stops the batch if none can serve.
  const movedOn =
    movesOn === true &&
    ending.kind === 'blocked' &&
    (ending.outOfTokens !== undefined || ending.refusedKey === true);
  if (read !== undefined) {
    draft.push({ type: 'attempt.read', batchId, stepId, attempt, at: draft.after(0), ...read });
  }
  draft.push({
    type: 'step.finished',
    batchId,
    stepId,
    attempt,
    at: draft.after(0),
    outcome,
    ...(tip === undefined ? {} : { tip }),
    ...(usage === undefined ? {} : { usage }),
    ...(readings === undefined ? {} : { readings: [...readings] }),
    ...(staleMap === undefined ? {} : { staleMap }),
    ...(unreported === undefined ? {} : { unreported }),
    ...(coverage === undefined ? {} : { coverage }),
    ...(mutants === undefined || mutants.length === 0 ? {} : { mutants: [...mutants] }),
    ...(droppedMutants === undefined ? {} : { droppedMutants: [...droppedMutants] }),
    ...(survivorsLeft === undefined ? {} : { survivorsLeft: [...survivorsLeft] }),
    ...(survivorAnswers === undefined ? {} : { survivorAnswers: [...survivorAnswers] }),
    ...(baselines === undefined ? {} : { baselines: [...baselines] }),
    ...(claude === undefined ? {} : { program: claude }),
    ...(ending.kind !== 'blocked' || ending.outOfTokens === undefined
      ? {}
      : { outOfTokens: ending.outOfTokens }),
    ...(ending.kind !== 'blocked' || ending.refusedKey === undefined
      ? {}
      : { refusedKey: ending.refusedKey }),
    ...(movedOn ? { movedOn } : {}),
    ...(ending.kind !== 'blocked' || ending.unserved === undefined
      ? {}
      : { unserved: ending.unserved }),
    ...(receipt === undefined ? {} : { receipt }),
    // No session takes over from an attempt that succeeded, so the log keeps none of what it did.
    ...(runRecord === undefined || outcome.kind === 'succeeded' ? {} : { runRecord }),
    ...(houseYeast === undefined ? {} : { houseYeast }),
    ...(commentsHeard === undefined ? {} : { commentsHeard: [...commentsHeard] }),
    ...(handover === undefined ? {} : { handover: [...handover] }),
    ...(missing === undefined ? {} : { missing: [...missing] }),
    ...(wroteOutDoc === undefined ? {} : { outDoc: true }),
    ...(stopped ? { paused: true } : {}),
    ...(byStop ? { stopped: true } : {}),
    ...(wentOn ? { wentOn } : {}),
    ...(survivorsNoted ? { survivorsNoted } : {}),
    ...(past === undefined ? {} : { survivorsSentPast: true as const }),
    // A routed Taster's findings, which no other event keeps unless its rounds run out, and the
    // numbers of those that went to the Gauger and of those about a doc.
    ...(found !== undefined
      ? {
          findings: {
            ...cutFindings(
              recipe?.has(stepId) && reviewsPlan(recipe, stepId) ? majorsFirst(found) : found,
              MOST_RECORDED_FINDINGS,
            ),
            ...(ofGauger.length === 0 ? {} : { ofGauger }),
            ...(held ? { held: true as const } : {}),
            ...(ofDocs.length === 0 ? {} : { ofDocs }),
          },
        }
      : {}),
  });
  if (recipe === undefined || leftRecipe(draft, recipe, batchId, stepId)) return;
  // A pause is a person's choice, no failure: the step runs again whatever attempts it has left.
  // So does a step that moves on to a backup.
  if (stopped || movedOn) {
    schedule(draft, batchId, stepId, { retry: true, of: attempt });
    return;
  }
  const batch = draft.batch(batchId);
  switch (ending.kind) {
    case 'succeeded': {
      // A gate's attempt ends at once, and a pilot's scope is for a person to sign off: the batch
      // waits for their approve.
      if (recipe.action(stepId) === 'gate' || scopeOf(ending.output) !== undefined) {
        stick(draft, batchId, { kind: 'plan_review', stepId, attempt });
        return;
      }
      // A panel's scaled-up points are filed as orders first, and their breakdown goes on
      // (`goOnFromFiled`), so no trial runs before the orders exist.
      const answered =
        recipe.routesTo(stepId, 'panel') === undefined ? undefined : panelOf(ending.output);
      if (answered !== undefined) {
        if (answered.scaleUp.length === 0) goOnFromPanel(draft, batchId, stepId, answered);
        return;
      }
      // A prove attempt's end: the list it proves is asked once none of its attempts is left.
      const proved = listProvedBy(recipe, stepId);
      if (proved !== undefined) {
        askProved(draft, batchId, proved, stepId);
        return;
      }
      // The code round follows at once, along the findings route of the step that stopped, without
      // the red proof between.
      if (handOn?.back !== undefined) {
        goBack(draft, batchId, handOn.back, { from: handOn.from, why: 'findings' });
        return;
      }
      // So does the code round of a lone Taster's findings that were not the Gauger's, along the
      // Taster's own route, whose rounds the Gauger's round counted.
      const handedOn = handOnOf(recipe, batch, stepId, attempt);
      if (handedOn !== undefined) {
        goBack(draft, batchId, handedOn.back, { from: handedOn.from, why: 'findings' });
        return;
      }
      // The Gauger's round the tests guard's hand-over sent goes back to the refused step as a retry
      // of its round, along the route that round had, and counted once.
      const handedBack = handedBackOf(batch, stepId, attempt);
      if (handedBack !== undefined) {
        schedule(draft, batchId, handedBack, { retry: true });
        return;
      }
      if (sendWaitingTaster(draft, batchId, stepId, attempt)) return;
      succeedWithoutCommit(draft, batchId, stepId, attempt);
      return;
    }
    case 'failed': {
      // GitHub was down, not the step: it runs again, counted against no retry.
      if (ending.unreachable === true) {
        schedule(draft, batchId, stepId, { retry: true, of: attempt });
        return;
      }
      // A prove attempt that fails for good ran no proof: its rule goes to its next source, or the
      // list is asked without it, and the batch never sticks on it.
      const proved = listProvedBy(recipe, stepId);
      if (proved !== undefined && !ending.retryable) {
        if (!proveNext(draft, batchId, proved, stepId, attempt)) {
          askProved(draft, batchId, proved, stepId);
        }
        return;
      }
      if (wentOn) {
        continueAfter(draft, batchId, stepId);
        return;
      }
      // An attempt the tests guard refused, of a step whose findings route goes to the Gauger, goes
      // there once in each pass, instead of trying again.
      const handOver = handOverOf(recipe, batch, stepId, ending.reason);
      if (handOver !== undefined) {
        goBack(draft, batchId, handOver, { from: stepId, why: 'failed' });
        return;
      }
      // A check killed at the step's deadline is never a failure of the tree, so never routed.
      retryOrStick(
        draft,
        batchId,
        stepId,
        attempt,
        ending.retryable,
        ending.reason,
        ending.timedOut !== true,
      );
      return;
    }
    case 'cancelled': {
      // An attempt the end cancelled at its start spends no retry: the batch goes on to the action,
      // a group's child once the group has nothing running.
      if (!fixRoundEnded(batch)) {
        retryOrStick(draft, batchId, stepId, attempt, true, 'the attempt was cancelled', false);
        return;
      }
      const group = recipe.group(stepId);
      if (group === undefined) schedule(draft, batchId, stepId);
      else settle(draft, batchId, group);
      return;
    }
    case 'needs_input': {
      // The Innkeeper ends every attempt with a question, so the proof of a guidance change that
      // asked it again is ended, not stopped.
      const proved = listProvedBy(recipe, stepId);
      const proposal = batch.steps.get(stepId)?.attempts.get(attempt)?.proof?.proposal;
      if (proved !== undefined && provesGuidance(batch, proved, proposal)) {
        askProved(draft, batchId, proved, stepId);
        return;
      }
      const asking = proveRules(draft, batchId, stepId, ending.questions);
      if (asking === undefined) return;
      stick(draft, batchId, {
        kind: 'needs_input',
        stepId,
        questions: asking,
        ...(recipe.choosesRecipe(stepId) ? { choosesRecipe: true } : {}),
        ...(recipe.choosesVerdict(stepId) ? { choosesVerdict: true } : {}),
      });
      return;
    }
    case 'blocked': {
      const { blockerKind, summary, conflict } = ending;
      const blocked: StuckReason = {
        kind: 'blocked',
        stepId,
        blockerKind,
        summary,
        ...(ending.rejected === undefined ? {} : { pushRejected: ending.rejected }),
      };
      // A conflict at a check's base merge goes back along its onConflict route, else its onFail
      // route, for the step it goes back to to resolve; when the batch skipped that step, the batch
      // is Stuck on the ending, which names the conflicting files.
      const conflictWhy = recipe.routesTo(stepId, 'conflict') === undefined ? 'failed' : 'conflict';
      const resolve =
        conflict === undefined ? undefined : recipe.loopBack(batch, stepId, conflictWhy);
      if (
        conflict !== undefined &&
        resolve !== undefined &&
        !skippedByWhen(recipe, batch, resolve)
      ) {
        goBack(draft, batchId, resolve, {
          from: stepId,
          why: 'failed',
          cause: { kind: 'conflict', tip: conflict.tip },
        });
        return;
      }
      switch (blockerKind) {
        case 'findings': {
          // The next round, until the route's rounds are used up (brewers-and-recipes §2).
          const back = recipe.loopBack(batch, stepId, 'findings');
          const group = recipe.group(stepId);
          const found = ending.findings ?? [];
          // A routed child's findings wait for its group's other children.
          if (group !== undefined && recipe.routesTo(stepId, 'findings') !== undefined) {
            settle(draft, batchId, group);
          } else if (back === undefined && reviewsLastPlan(batch, recipe, stepId)) {
            // The plan goes to its review with its findings open.
            continueAfter(draft, batchId, stepId);
          } else if (allInClaudeFolder(found) && !reviewsPlan(recipe, stepId)) {
            // Every finding is under an agent's own folder, which no brewer may change: a person
            // decides, with the route's rounds whatever they are.
            const rounds = recipe.rounds(batch, stepId, 'findings') ?? 0;
            stick(draft, batchId, {
              ...blocked,
              summary: everyUnderClaude(summary),
              roundsOut: roundsOut(rounds, found),
            });
          } else if (held || survivorsNoted) {
            // Held findings wait for a later Taster, and noted survivors go to the leftovers
            // issue, so the batch goes on, not Stuck.
            continueAfter(draft, batchId, stepId);
          } else if (back === undefined) {
            const rounds = recipe.rounds(batch, stepId, 'findings');
            stick(
              draft,
              batchId,
              rounds === undefined ? blocked : { ...blocked, roundsOut: roundsOut(rounds, found) },
            );
          } else {
            const route: ScheduleRoute = {
              from: stepId,
              why: 'findings',
              ...(ending.needsBase === true ? { needsBase: true } : {}),
            };
            const round = { kept: found, more: 0, ofGauger, ofDocs };
            sendFindings(draft, batchId, past ?? back, route, round);
          }
          return;
        }
        // Another round would hit the same wall, the plan does not match reality, or the brewer has
        // nothing to change, which only a red proof's round on built code gets past.
        case 'environment':
        case 'divergence':
        case 'unchanged': {
          const red =
            blockerKind === 'unchanged'
              ? redProofToPass(recipe, batch, stepId, attempt)
              : undefined;
          if (red !== undefined) {
            const when =
              'its red proof is passed over: the Gauger had nothing to change on code the Cellarman built';
            draft.push({ type: 'step.skipped', batchId, stepId: red, when });
            continueAfter(draft, batchId, red);
            return;
          }
          // A push the secret scan refused waits with what it found.
          stick(
            draft,
            batchId,
            ending.refused === undefined ? blocked : pushRefusedReason(stepId, ending.refused),
          );
          return;
        }
        default: {
          const unhandled: never = blockerKind;
          throw new Error(`Unhandled blocker kind ${JSON.stringify(unhandled)}`);
        }
      }
    }
    default: {
      const unhandled: never = ending;
      throw new Error(`Unhandled ending ${JSON.stringify(unhandled)}`);
    }
  }
}

/** What a step's round found, and which of it is the Gauger's or about a doc. */
interface FoundRound {
  kept: readonly StoredFinding[];
  more: number;
  ofGauger?: readonly number[] | undefined;
  ofDocs?: readonly number[] | undefined;
}

/**
 * Sends the findings `round` of the step `route.from` back to `back`, where its route goes. Those
 * that name tests the guard keeps go to the Gauger first, whose round the route counts, before the
 * rest go on; findings that all name a doc go to the docs step instead, which the route counts too.
 */
function sendFindings(
  draft: Draft,
  batchId: string,
  back: string,
  route: ScheduleRoute,
  round: FoundRound,
): void {
  const recipe = recipeOf(draft, draft.batch(batchId));
  const gauger = (round.ofGauger ?? []).length === 0 ? undefined : gaugerOf(recipe, route.from);
  const docs = docsStepFor(recipe, route.from, [round]);
  if (gauger === undefined && docs !== undefined) schedule(draft, batchId, docs, { route });
  else goBack(draft, batchId, gauger ?? back, route);
}

/**
 * The red step to pass over after the Gauger's attempt `attempt` of `stepId` ended with nothing to
 * change: the one right after it, when its failure sent this round back and the Cellarman's step
 * has succeeded, since no test can fail on code that is built. The Cellarman's step is the one a
 * later check's failure goes back to. A success any rewind ran again from before counts no more.
 */
function redProofToPass(
  recipe: Recipe,
  batch: Batch,
  stepId: string,
  attempt: number,
): string | undefined {
  const step = batch.steps.get(stepId);
  const next = recipe.after(batch, stepId);
  if (step === undefined || !recipe.proven(stepId) || next.kind !== 'step') return undefined;
  if (roundRouteOf(step, attempt)?.from !== next.stepId) return undefined;
  const later: string[] = [];
  for (let at = recipe.after(batch, next.stepId); at.kind === 'step'; ) {
    later.push(at.stepId);
    at = recipe.after(batch, at.stepId);
  }
  const latest = batch.rewinds.length - 1;
  const built = later.some((check) => {
    const writes = recipe.check(check) ? recipe.routesTo(check, 'failed') : undefined;
    if (writes === undefined || !later.includes(writes)) return false;
    const done = succeededIn(batch, writes);
    if (done === undefined) return false;
    return batch.rewinds.every(
      ({ toStepId, ranBefore }, at) =>
        pathBefore(recipe, batch, recipe.group(toStepId) ?? toStepId)?.includes(writes) === true ||
        // A recipe choice after the latest rewind began another run too.
        ranAfter(batch, writes, done.attempt, at === latest ? batch.runFrom : ranBefore),
    );
  });
  return built ? next.stepId : undefined;
}

/**
 * Schedules a prove attempt of the prove step of `stepId` for each rule or guidance change of its
 * list, `questions`, that cites a source a prove attempt can run again, the first it cites that one
 * can: the list is asked once they all ended. When it scheduled none, the questions to ask at once:
 * as they are when the recipe has no prove step or its prove step is skipped (recorded here, when its
 * `when` is false), or when no source is left in any repository. When only the learning batch's
 * repository took the sources away, the options say there is no source to prove.
 */
function proveRules(
  draft: Draft,
  batchId: string,
  stepId: string,
  questions: Question[],
): Question[] | undefined {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const proveId = recipe.proveStep(stepId);
  if (proveId === undefined) return questions;
  const when = recipe.skip(batch, proveId);
  if (when !== undefined) {
    draft.push({ type: 'step.skipped', batchId, stepId: proveId, when });
    return questions;
  }
  const proofsWithin = (repo: string | undefined) =>
    questions.flatMap((question) =>
      (question.lessons ?? []).flatMap(({ id }) => {
        const [source] = provableSources(draft, question, id, repo);
        return source === undefined ? [] : [{ proposal: id, source: { ...source } }];
      }),
    );
  const proofs = proofsWithin(ownRepoOf(draft.state, batchId));
  for (const proof of proofs) schedule(draft, batchId, proveId, { proof });
  if (proofs.length > 0) return undefined;
  return proofsWithin(undefined).length === 0
    ? questions
    : markedByProofs(draft, batchId, questions, []);
}

/**
 * `questions` with the marks of the prove attempts `proofs`, as the list of `batchId` is asked with;
 * as they are when no repeat setting is given.
 */
function markedByProofs(
  draft: Draft,
  batchId: string,
  questions: Question[],
  proofs: readonly Attempt[],
): Question[] {
  const { lessonRepeats } = draft.context;
  if (lessonRepeats === undefined) return questions;
  const repo = ownRepoOf(draft.state, batchId);
  return questions.map((question) =>
    withProofMarks(question, draft.state, proofs, lessonRepeats, repo),
  );
}

const sameSource = (a: ProposalSource, b: ProposalSource): boolean =>
  a.batch === b.batch && a.step === b.step && a.attempt === b.attempt;

/**
 * The sources the rule or guidance change `id` of `question` cites that a prove attempt can run
 * again, in its order: for a guidance change, the Innkeeper's attempt of each batch it cites. A
 * learning batch with a repository of its own `repo` proves only sources that ran in it.
 */
function provableSources(
  draft: Draft,
  question: Question,
  id: string,
  repo: string | undefined,
): ProposalSource[] {
  const lesson = question.lessons?.find((each) => each.id === id);
  if (lesson?.kind === 'guidance') {
    return innkeeperSources(
      draft.state,
      lesson.sources,
      (recipe, step, batch) => draft.recipes(batch).find(recipe)?.choosesRecipe(step) === true,
      repo,
    );
  }
  const sources = lesson !== undefined && 'sources' in lesson ? attemptSources(lesson.sources) : [];
  const recipe = question.rules?.find((rule) => rule.id === id)?.recipe;
  return recipe === undefined
    ? []
    : sources.filter((each) => provable(draft.state, each, recipe, repo));
}

/**
 * Schedules the proof of the prove attempt `attempt` of `proveId` again, on the next source its
 * proposal cites that a prove attempt can run and none of this round's attempts of that proof ran. Decide
 * reads no brewer file, so what a prove attempt cannot run again (the inputs of its source's brewer,
 * a commit no clone has) shows only when that attempt ends unrun. Whether it scheduled one.
 */
function proveNext(
  draft: Draft,
  batchId: string,
  listed: string,
  proveId: string,
  attempt: number,
): boolean {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const proving = batch.steps.get(proveId);
  const proof = proving?.attempts.get(attempt)?.proof;
  const step = batch.steps.get(listed);
  const asked = step && latestAttempt(step);
  if (
    proving === undefined ||
    proof === undefined ||
    asked?.phase !== 'finished' ||
    asked.outcome.kind !== 'needs_input'
  ) {
    return false;
  }
  const tried = [...proving.attempts.values()].flatMap((each) =>
    each.proof?.proposal === proof.proposal && inListRound(batch, recipe, proveId, each)
      ? [each.proof.source]
      : [],
  );
  const repo = ownRepoOf(draft.state, batchId);
  const next = asked.outcome.questions
    .flatMap((question) => provableSources(draft, question, proof.proposal, repo))
    .find((each) => !tried.some((was) => sameSource(was, each)));
  if (next === undefined) return false;
  schedule(draft, batchId, proveId, { proof: { proposal: proof.proposal, source: { ...next } } });
  return true;
}

/** Whether `proposal` is a guidance change of the list the latest attempt of `listed` asked. */
function provesGuidance(batch: Batch, listed: string, proposal: string | undefined): boolean {
  const step = batch.steps.get(listed);
  const asked = step && latestAttempt(step);
  return (
    asked?.phase === 'finished' &&
    asked.outcome.kind === 'needs_input' &&
    asked.outcome.questions.some(({ lessons = [] }) =>
      lessons.some(({ id, kind }) => id === proposal && kind === 'guidance'),
    )
  );
}

/** The step whose list the prove step `proveId` proves, when it is one. */
const listProvedBy = (recipe: Recipe, proveId: string): string | undefined =>
  recipe.steps.find((id) => recipe.proveStep(id) === proveId);

/**
 * Whether `each`, a prove attempt of step `proveId`, was scheduled once the latest attempt of the
 * list it proves had started: an earlier round's proofs are no part of this one.
 */
function inListRound(batch: Batch, recipe: Recipe, proveId: string, each: Attempt): boolean {
  const listed = listProvedBy(recipe, proveId);
  const at = (batch.path ?? []).findLastIndex(({ stepId }) => stepId === listed);
  return each.proofAfter !== undefined && each.proofAfter > at;
}

/** Whether `each` was running when a stop abandoned it, so a retry resumes its session. */
const stoppedRunning = (each: Attempt): boolean =>
  each.phase === 'started' && (each.limitStopped === true || each.stopped === true);

/**
 * Schedules again the proof of each rule of the round whose latest attempt of the prove step
 * `proveId` did not succeed, with the marks `marks` gives that attempt. A Stuck names a step, not an
 * attempt, and abandons the others still running, so the one it stopped is not the step's latest.
 * The proof of attempt `approving.attempt` is scheduled with its approval; a proof a person
 * skipped is left out.
 */
function resumeProofs(
  draft: Draft,
  batchId: string,
  proveId: string,
  marks: (each: Attempt) => { route?: ScheduleRoute; retry?: true; answered?: true },
  approving?: { attempt: number; approval: ProofApproval | undefined },
): void {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const latest = new Map<string, Attempt>();
  for (const each of batch.steps.get(proveId)?.attempts.values() ?? []) {
    if (each.proof !== undefined && inListRound(batch, recipe, proveId, each)) {
      latest.set(each.proof.proposal, each);
    }
  }
  const listed = listProvedBy(recipe, proveId);
  for (const each of latest.values()) {
    if (each.phase === 'finished' && each.outcome.kind === 'succeeded') continue;
    // A guidance change's proof ends with the Innkeeper's question: that is its result, not a stop.
    if (
      each.phase === 'finished' &&
      each.outcome.kind === 'needs_input' &&
      listed !== undefined &&
      provesGuidance(batch, listed, each.proof?.proposal)
    ) {
      continue;
    }
    const approved = approving?.attempt === each.attempt ? approving.approval : undefined;
    // The stop that held it is answered by now, whether the answer was a continue or a skip.
    if (approved === undefined && skipped(batch, proveId, each)) continue;
    schedule(draft, batchId, proveId, {
      ...marks(each),
      of: each.attempt,
      ...(approved === undefined ? {} : { approved }),
    });
  }
}

/**
 * Whether a person's skip left out the proof `each` of the prove step `proveId`: the stop that held
 * it was answered, and a continue would have scheduled a later attempt of the proof.
 */
const skipped = (batch: Batch, proveId: string, each: Attempt): boolean =>
  batch.stops?.some(
    ({ reason, resolution }) =>
      reason.kind === 'proof_changed' &&
      reason.stepId === proveId &&
      reason.attempt === each.attempt &&
      resolution?.command === 'answer',
  ) === true;

/**
 * Asks the list of `listed` with the question its attempt ended with, once no attempt of its prove
 * step `proveId` is left to end.
 */
function askProved(draft: Draft, batchId: string, listed: string, proveId: string): void {
  const batch = draft.batch(batchId);
  const attempts = [...(batch.steps.get(proveId)?.attempts.values() ?? [])];
  if (attempts.some((each) => each.phase !== 'finished' && each.abandoned !== true)) return;
  const step = batch.steps.get(listed);
  const asked = step && latestAttempt(step);
  if (asked?.phase === 'finished' && asked.outcome.kind === 'needs_input') {
    // This round's proofs only, as inListRound counts them: the list's latest attempt is this round.
    const at = (batch.path ?? []).findLastIndex(({ stepId }) => stepId === listed);
    const round = attempts.filter((each) => each.proofAfter !== undefined && each.proofAfter > at);
    stick(draft, batchId, {
      kind: 'needs_input',
      stepId: listed,
      questions: markedByProofs(draft, batchId, asked.outcome.questions, round),
    });
  } else {
    continueAfter(draft, batchId, proveId);
  }
}

/**
 * The step a skip of `stepId` goes on after instead of `stepId`: the step whose findings sent the
 * round `stepId` is Stuck in, when no attempt has committed since that step's latest attempt. Only a
 * success moves the task tree and a blocked attempt never succeeds, so the tree is the one the sender
 * checked, and recipe order after `stepId` would check it again. A sibling of the sender's
 * group that succeeded in between committed nothing. A sender the recipe no longer has leaves nothing
 * to go on after: its file changed under the batch.
 */
function skipSender(recipe: Recipe, batch: Batch, stepId: string): string | undefined {
  const step = batch.steps.get(stepId);
  const latest = step && latestAttempt(step);
  if (!step || !latest) return undefined;
  const route = roundRouteOf(step, latest.attempt);
  if (route?.why !== 'findings') return undefined;
  const path = batch.path ?? [];
  const later = path.slice(path.findLastIndex((each) => each.stepId === route.from) + 1);
  const moved = [...batch.steps.values()].some((each) =>
    [...each.attempts.values()].some(
      (attempt) =>
        later.some((at) => at.stepId === each.id && at.attempt === attempt.attempt) &&
        attempt.phase === 'finished' &&
        attempt.outcome.kind === 'succeeded' &&
        committed(each, attempt),
    ),
  );
  return moved || !recipe.has(route.from) ? undefined : route.from;
}

/** The Taster whose findings wait for the round `stepId` is in, one for the survivors beside it. */
function besideRound(batch: Batch, stepId: string): string | undefined {
  const step = batch.steps.get(stepId);
  const latest = step && latestAttempt(step);
  const route = step && latest && roundRouteOf(step, latest.attempt);
  return route?.why === 'findings' ? route.beside : undefined;
}

/** The step a skip of `stepId` goes on to, when it does not go on in recipe order from `stepId`. */
function skipsTo(recipe: Recipe, batch: Batch, stepId: string): string | undefined {
  const sender = skipSender(recipe, batch, stepId);
  if (sender === undefined || besideRound(batch, stepId) !== undefined) return undefined;
  const beside = reviewsOf(recipe, sender);
  if (beside?.taster === sender && survivorsBack(batch, recipe, beside.brett) !== undefined) {
    return undefined;
  }
  const next = recipe.after(batch, recipe.group(sender) ?? sender);
  return next.kind === 'step' ? next.stepId : undefined;
}

/**
 * The base a choice of a recipe for `batch` records, read by its caller as `base`, and whether the
 * repository's own files count (`counts`) for it: once an attempt committed, the batch's change is
 * built on the base it recorded and on the files it read there, which stay.
 */
const baseRecorded = (
  batch: Batch,
  base: string | undefined,
  counts: boolean | undefined,
): { base?: string; projectFiles?: boolean } => {
  const built = hasCommitted(batch);
  const kept = built ? batch.base : base;
  const files = built ? batch.projectFiles : counts;
  return {
    ...(kept === undefined ? {} : { base: kept }),
    ...(kept === undefined || files === undefined ? {} : { projectFiles: files }),
  };
};

/**
 * The recipe `name` that a choice for `batchId` starts, the recipes it reads it in, and what it
 * records: the base, whether the repository's own files count and whose file the recipe is. The
 * recipes are those at the base it records, which the batch has not recorded yet. Refuses a recipe
 * the Brewery turned off, or one of a repository whose files are broken; a batch already on it goes
 * on.
 */
function choosing(draft: Draft, batchId: string, base: string | undefined, name: string) {
  const { recipes: shelf, repositories } = draft.context;
  const batch = draft.batch(batchId);
  const { repo } = askedOfBatch(draft.state, batchId, repositories);
  // What a pull request's guest tasting brews is never read from the repository.
  const counts =
    repo === undefined || shelf.projectFiles === undefined
      ? undefined
      : batch.claimedPullRequest === undefined && shelf.projectFiles(repo);
  const kept = baseRecorded(batch, base, counts);
  const { replaced: _, ...bare } = askedOfBatch(
    draft.state,
    batchId,
    repositories,
    kept.base,
    kept.projectFiles,
  );
  // A batch with commits keeps the versions it built them on.
  const replaced = hasCommitted(batch) ? batch.replaced : replacementFor(draft.state, shelf, bare);
  const recipes = recipesAsked(shelf, withReplaced(bare, replaced));
  const off = recipes.turnedOff?.(name);
  if (off !== undefined) throw new Refusal(off);
  const { type: recipeType, firstStep } = recipeIn(recipes, name);
  const origin = recipes.origin?.(name);
  const recorded = {
    ...kept,
    ...(origin === undefined ? {} : { origin }),
    ...(replaced === undefined
      ? {}
      : { replaced: { files: [...replaced.files], via: replaced.via } }),
  };
  return { recipes, recipeType, firstStep, recorded };
}

/**
 * Whether the route of `batchId` at `base` asks about the broken files of its repository in place of
 * choosing a recipe; refused while another batch asks about them.
 */
function asksAboutFiles(draft: Draft, batchId: string, base: string | undefined): boolean {
  const { recipes: shelf, repositories } = draft.context;
  const batch = draft.batch(batchId);
  // A batch with a recipe is no new order, and a guest tasting reads nothing of the repository.
  if (batch.recipe !== undefined || batch.claimedPullRequest !== undefined) return false;
  const { repo } = askedOfBatch(draft.state, batchId, repositories);
  if (repo === undefined || shelf.projectFiles?.(repo) !== true) return false;
  const asker = askerOf(draft.state, repo);
  if (asker !== undefined) {
    throw new Refusal(
      `waits for batch ${asker.id}, which asks what to do about the broken files of ${repo}`,
    );
  }
  if (base === undefined) return false;
  const asked = { repo, commit: base };
  const broken = shelf.broken?.(asked);
  if (broken === undefined || replacementFor(draft.state, shelf, asked) !== undefined) return false;
  const askedAt = draft.after(0);
  stick(draft, batchId, { kind: 'broken_project', repo, commit: base, ...broken, askedAt });
  return true;
}

/** The answer to the question about a repository's broken files. */
function answerBroken(
  draft: Draft,
  { batchId, by, via, answers, reply }: Extract<Command, { kind: 'answer' }>,
  reason: BrokenReason,
): void {
  const [first] = answers;
  if (answers.length !== 1 || first?.q !== BROKEN_QUESTION) {
    throw new Refusal(`batch ${batchId} asks one question: "${BROKEN_QUESTION}"`);
  }
  if (first.answer === 'cancel') {
    run(draft, { kind: 'cancel', batchId, by, via });
    return;
  }
  if (first.answer !== 'again' && first.answer !== 'replace') {
    throw new Refusal(`answer again, replace or cancel, not "${first.answer}"`);
  }
  const replaced = first.answer === 'replace';
  if (replaced && !replaceable(reason)) {
    const alone = reason.files.filter(({ instead }) => instead === undefined);
    const why =
      alone.length === 0
        ? 'what is wrong is not all in files that could be replaced'
        : `${alone.map(({ path }) => path).join(', ')} has no other version`;
    throw new Refusal(`batch ${batchId} cannot replace: ${why}; answer again or cancel`);
  }
  // Back to Ordered, for the intake to route again by a new deadline.
  const routeBy = draft.after(draft.context.routingMs);
  draft.push({
    type: 'batch.resumed',
    batchId,
    by,
    via,
    action: 'answer',
    routeBy,
    ...(replaced ? { replaced: true as const } : {}),
    ...(reply === undefined ? {} : { reply }),
  });
}

/** Whether an attempt of `batch` ended with a commit of its own, as a choice of a recipe reads it. */
export const hasCommitted = (batch: Batch): boolean =>
  [...batch.steps.values()].some((step) =>
    [...step.attempts.values()].some((attempt) => committed(step, attempt)),
  );

/**
 * Goes on after the success of attempt `attempt` of `stepId`. An
 * attempt that committed nothing, its tip being the commit its worktree started at, leaves the tree
 * the steps before it checked: a round that answered findings goes straight back to the step whose
 * findings sent it, and the check step after it is skipped when it passed on that commit.
 */
function succeedWithoutCommit(
  draft: Draft,
  batchId: string,
  stepId: string,
  attempt: number,
): void {
  const batch = draft.batch(batchId);
  const step = batch.steps.get(stepId);
  const done = step?.attempts.get(attempt);
  const recipe = recipeOf(draft, batch);
  // The step a red proof proves is the Gauger's: its red proof runs after every round of it, since
  // that proof expects a failure and no earlier success of it stands for this tree. A
  // resumed attempt records no worktree of its own: it started where the attempt it resumes did.
  const unchanged =
    done?.phase === 'finished' &&
    step !== undefined &&
    done.tip !== undefined &&
    done.tip === ranIn(step, done)?.worktree.commit &&
    !recipe.proven(stepId)
      ? done.tip
      : undefined;
  const route =
    unchanged === undefined || step === undefined ? undefined : roundRouteOf(step, attempt);
  // The step whose findings sent the round ran on the tree the batch had then: a round of the
  // Gauger's in between may have committed, and then the tree this round left is a new one.
  const sentFrom = route?.why === 'findings' ? batch.steps.get(route.from) : undefined;
  const sentLatest = sentFrom === undefined ? undefined : latestAttempt(sentFrom);
  const sentOn =
    sentFrom === undefined || sentLatest === undefined
      ? undefined
      : ranIn(sentFrom, sentLatest)?.worktree.commit;
  if (route?.why === 'findings' && sentOn === unchanged) {
    const group = recipe.group(route.from);
    const beside = group === undefined ? undefined : recipe.reviews(group);
    // Brett judged this very tree beside the Taster, and only the Taster has an answer to read.
    if (beside?.taster === route.from && blockedChild(batch, recipe, beside.brett) === undefined) {
      schedule(draft, batchId, route.from);
    } else {
      enter(draft, batchId, group ?? route.from);
    }
    return;
  }
  continueAfter(draft, batchId, stepId, unchanged);
}

/**
 * The parallel group of plan lenses that `stepId`, a step the batch's recipe no longer has, was a
 * child of: the group with a plan lens it ran side by side with, which no step outside the group
 * does. The batch goes on with the lenses left. `undefined` for any other step, such as one after the
 * group.
 */
function lensGroupLeft(batch: Batch, recipe: Recipe, stepId: string): string | undefined {
  if (recipe.has(stepId)) return undefined;
  const step = batch.steps.get(stepId);
  const plan = latestPlan(batch);
  if (step === undefined || plan === undefined || !recipe.has(plan.stepId)) return undefined;
  const child = recipe.steps.find(
    (id) =>
      recipe.group(id) !== undefined &&
      reviewsPlan(recipe, id) &&
      (step.beside?.includes(id) || batch.steps.get(id)?.beside?.includes(stepId)),
  );
  return child === undefined ? undefined : recipe.group(child);
}

/**
 * Takes a batch on whose recipe no longer has `stepId`: the file was changed under the batch. A plan
 * lens that was removed leaves its group to the others (`lensGroupLeft`); any other step renamed or
 * removed makes the batch Stuck, since the recipe cannot say where it goes next.
 */
function leftRecipe(draft: Draft, recipe: Recipe, batchId: string, stepId: string): boolean {
  if (recipe.has(stepId)) return false;
  const group = lensGroupLeft(draft.batch(batchId), recipe, stepId);
  if (group !== undefined) {
    settle(draft, batchId, group);
    return true;
  }
  const name = draft.batch(batchId).recipe?.name;
  const summary = `recipe ${name} has no step ${stepId} any more: its file changed under the batch`;
  stick(draft, batchId, { kind: 'blocked', stepId, blockerKind: 'divergence', summary });
  return true;
}

/**
 * Another attempt at `stepId` while it has some left, then (when `routed`) the `onFail` route back,
 * then Stuck.
 */
function retryOrStick(
  draft: Draft,
  batchId: string,
  stepId: string,
  attempt: number,
  retryable: boolean,
  lastReason: string,
  routed: boolean,
): void {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  if (leftRecipe(draft, recipe, batchId, stepId)) return;
  // An attempt a pause, a person's stop or a stopped driver cut off counts against no retry.
  const counted = countedAttempts(ofSameProof(batch, recipe, stepId, attempt), stepId);
  if (retryable && recipe.mayRetry(counted, stepId)) {
    // An interactive step waits for a person to open its session again, never at once.
    if (recipe.interactive(stepId)) stick(draft, batchId, { kind: 'waiting_for_session', stepId });
    else schedule(draft, batchId, stepId, { retry: true, of: attempt });
    return;
  }
  const back = routed ? recipe.loopBack(batch, stepId, 'failed') : undefined;
  if (back === undefined) {
    const attempts = recipe.roundAttempts(counted, stepId);
    stick(draft, batchId, { kind: 'attempts_exhausted', stepId, attempts, lastReason });
  } else {
    goBack(draft, batchId, back, { from: stepId, why: 'failed' });
  }
}

/**
 * Schedules `back` along `route`, recorded on the schedule to count its rounds, or makes the
 * batch Stuck on a divergence when the batch skipped `back`.
 */
function goBack(draft: Draft, batchId: string, back: string, route: ScheduleRoute): void {
  const batch = draft.batch(batchId);
  // A batch whose fix round ended goes on to its action, whatever the route's step did.
  if (!fixRoundEnded(batch) && skippedByWhen(recipeOf(draft, batch), batch, back)) {
    const summary = `step ${route.from} routes back to step ${back}, which was skipped`;
    stick(draft, batchId, {
      kind: 'blocked',
      stepId: route.from,
      blockerKind: 'divergence',
      summary,
    });
    return;
  }
  schedule(draft, batchId, back, { route });
}

/**
 * A batch on tap whose open pull request failed its checks on `head`, the commit of its latest
 * push, or on its merged tree with that head, goes back along its recipe's
 * onPullRequestFail route, or Stuck once its rounds are used. Every fact the supervisor read is
 * checked again on the state decided on, the cause and its tip too.
 */
function fixPullRequest(
  draft: Draft,
  command: Extract<Command, { kind: 'fix_pull_request' }>,
): void {
  const { batchId, pullRequest, head, cause } = command;
  const batch = requireLane(draft.batch(batchId), 'fix_pull_request', ['on_tap']);
  const problem = pullRequestProblem(draft.state, batch);
  if (
    problem?.pullRequest !== pullRequest ||
    problem.head !== head ||
    !sameCause(causeOf(problem), cause)
  ) {
    const what =
      cause.kind === 'checks'
        ? 'no failed checks'
        : cause.kind === 'conflict'
          ? `no conflict with the base at ${cause.tip}`
          : cause.kind === 'review'
            ? 'no review that asks for changes and has not sent it back'
            : `no failed check on its merged tree with the base at ${cause.tip}`;
    throw new Refusal(
      `pull request ${pullRequest} of batch ${batchId} has ${what} on ${head}, the head of the batch's latest push`,
    );
  }
  if (fixHeld(draft.state, batch)) {
    throw new Refusal(fixHeldText(draft.state, batch, 'its pull request goes back'));
  }
  const recipe = recipeOf(draft, batch);
  const from = pullRequestRoute(recipe);
  if (from === undefined) {
    throw new Refusal(`recipe ${batch.recipe?.name} has no onPullRequestFail route`);
  }
  const why = pullRequestWhy(recipe, from, cause.kind === 'conflict');
  const stuck: Extract<StuckReason, { kind: 'pull_request_failed' }> = {
    kind: 'pull_request_failed',
    stepId: from,
    pullRequest,
    head,
    rounds: recipe.rounds(batch, from, why) ?? 0,
    ...stuckChecks(problem),
  };
  // Checks that never ran the tests never ran them on their rerun either: no round counted, however
  // many are left. Before the judged stop, which a judged rerun's kept mark would
  // otherwise give for a check that never ran.
  if (problem.kind === 'checks' && neverRanAgain(batch, problem)) {
    stick(draft, batchId, { ...stuck, cause: { kind: 'no_runner' } });
    return;
  }
  // The checks its round's brewer judged not this change's ran again and failed again: no further
  // round, however many are left.
  if (problem.kind === 'checks' && judgedRerunOf(batch, pullRequest, head)) {
    stick(draft, batchId, { ...stuck, cause: { kind: 'rerun' } });
    return;
  }
  // A round already saw these checks on this head and a failed one has no run to run again: another
  // round would only offer the same choice again.
  if (
    problem.kind === 'checks' &&
    noRerunWhy(batch, problem) === 'no_run' &&
    wentBackFor(batch, pullRequest, head)
  ) {
    stick(draft, batchId, { ...stuck, cause: { kind: 'no_rerun' } });
    return;
  }
  const back = recipe.loopBack(batch, from, why);
  // A step its when skipped runs no round: the batch is Stuck on its pull request instead, which
  // the admission allows from on tap, where goBack's divergence is not.
  if (back !== undefined && !skippedByWhen(recipe, batch, back)) {
    goBack(draft, batchId, back, {
      from,
      why: 'pull_request',
      pullRequest,
      head,
      ...routeCause(cause),
    });
    return;
  }
  stick(draft, batchId, stuck);
}

/**
 * A batch on tap whose failed checks on `head` the round that went back for them judged not this
 * change's runs them again, once, as do failed checks that never ran the tests, with no round
 * counted: `pull_request.checks_rerun` says so, and an effect asks the code host.
 * The facts the supervisor read are checked again on the state decided on.
 */
function rerunChecks(draft: Draft, command: Extract<Command, { kind: 'rerun_checks' }>): void {
  const { batchId, pullRequest, head } = command;
  const batch = requireLane(draft.batch(batchId), 'rerun_checks', ['on_tap']);
  const problem = pullRequestProblem(draft.state, batch);
  const never = problem?.kind === 'checks' ? neverRanDue(batch, problem) : undefined;
  if (
    problem?.kind !== 'checks' ||
    problem.pullRequest !== pullRequest ||
    problem.head !== head ||
    (never === undefined && !judgedNotOurs(batch, problem))
  ) {
    throw new Refusal(
      `pull request ${pullRequest} of batch ${batchId} has no failed checks on ${head} judged not this change's or that never ran the tests, that have not run again`,
    );
  }
  if (fixHeld(draft.state, batch)) {
    throw new Refusal(fixHeldText(draft.state, batch, 'its checks run again'));
  }
  draft.push({
    type: 'pull_request.checks_rerun',
    batchId,
    pullRequest,
    head,
    ...(never === undefined ? {} : { never }),
  });
}

/**
 * Why `fixHeld` holds `batch`: a person's pause waits for its continue, a wind-down for the next
 * serve.
 */
const fixHeldText = (state: State, batch: Batch, goes: string): string => {
  const { windDown: _winding, ...paused } = state;
  return fixHeld(paused, batch)
    ? `batch ${batch.id} is paused: ${goes} once it is continued`
    : `the Brewery is winding down: ${goes} at the next serve`;
};

const sameCause = (a: FixCause, b: FixCause): boolean => {
  switch (a.kind) {
    case 'checks':
      return b.kind === 'checks';
    case 'review':
      return b.kind === 'review' && a.reviews.join(',') === b.reviews.join(',');
    default:
      return (
        (b.kind === 'merged_check' || b.kind === 'conflict') && b.kind === a.kind && a.tip === b.tip
      );
  }
};

/**
 * What a `pull_request` route says of `cause`: nothing for the head's checks, the ids of the
 * reviews that ask for changes.
 */
const routeCause = (
  cause: FixCause | StuckCause,
): { cause?: 'merged_check' | 'conflict' | 'review'; tip?: string; reviews?: number[] } => {
  switch (cause.kind) {
    case 'checks':
    case 'rerun':
    case 'no_rerun':
    case 'no_runner':
      return {};
    case 'review':
      return {
        cause: 'review',
        reviews: cause.reviews.map((review) => (typeof review === 'number' ? review : review.id)),
      };
    default:
      return { cause: cause.kind, tip: cause.tip };
  }
};

type StuckCause = NonNullable<Extract<StuckReason, { kind: 'pull_request_failed' }>['cause']>;

/**
 * What a batch Stuck on its pull request names of `problem`: the failed checks, the one check, or
 * the files it conflicts in.
 */
function stuckChecks(
  problem: PullRequestProblem,
): Pick<Extract<StuckReason, { kind: 'pull_request_failed' }>, 'failed' | 'more' | 'cause'> {
  if (problem.kind === 'conflict') {
    const { branch, tip, conflicts } = problem.check;
    return { failed: [], more: 0, cause: { kind: 'conflict', branch, tip, files: [...conflicts] } };
  }
  if (problem.kind === 'review') {
    // A send-back's note keeps how it was typed: the texts of a Stuck batch name its typist by it.
    const reviews = problem.reviews.map(({ id, by, via }) => ({
      id,
      by,
      ...(via === undefined ? {} : { via }),
    }));
    return { failed: [], more: 0, cause: { kind: 'review', reviews, more: problem.more } };
  }
  if (problem.kind === 'merged_check') {
    const { branch, tip, failed } = problem.check;
    const cause = { kind: 'merged_check', branch, tip, check: checkOf(failed) } as const;
    return { failed: [], more: 0, cause };
  }
  const shown = problem.failed.slice(0, MOST_FAILED_CHECKS).map(({ name, conclusion, url }) => ({
    name,
    conclusion,
    ...(url === undefined ? {} : { url }),
  }));
  return { failed: shown, more: problem.failed.length - shown.length };
}

/** An Ordered batch past its routing deadline gets Stuck, so a human hears of it. */
function unrouted(draft: Draft, batchId: string): void {
  const batch = draft.batch(batchId);
  const { lane } = batch;
  if (lane.kind !== 'ordered') throw new Refusal(notAllowed(batch, 'unrouted', ['ordered']));
  if (draft.context.now.getTime() < Date.parse(lane.routeBy)) {
    throw new Refusal(`batch ${batchId} is not due to be routed until ${lane.routeBy}`);
  }
  stick(draft, batchId, { kind: 'routing', deadlineAt: lane.routeBy });
}

/** A running attempt past its deadline makes the batch Stuck (invariant I5). */
function expire(draft: Draft, command: Extract<Command, { kind: 'expire' }>): void {
  const { batchId, stepId, attempt } = command;
  const batch = requireLane(draft.batch(batchId), 'expire', ['brewing']);
  const current = running(batch, stepId, attempt);
  // Its wait is the pause's, not the step's: continue gives it a new deadline.
  if (current.phase === 'scheduled' && pauseOf(draft.state, batch) !== undefined) {
    throw new Refusal(`${attemptName(batch, stepId, attempt)} waits for its batch's pause`);
  }
  if (draft.context.now.getTime() < Date.parse(current.deadlineAt)) {
    throw new Refusal(
      `${attemptName(batch, stepId, attempt)} is not due until ${current.deadlineAt}`,
    );
  }
  stick(draft, batchId, { kind: 'deadline_passed', stepId, deadlineAt: current.deadlineAt });
}

/**
 * A started attempt whose lease expired is lost: it is recorded as a retryable failure,
 * and retried like a cancelled attempt, never along an `onFail` route, which is for failed checks.
 */
function lose(draft: Draft, command: Extract<Command, { kind: 'lose' }>): void {
  const { batchId, stepId, attempt } = command;
  started(requireLane(draft.batch(batchId), 'lose', ['brewing']), stepId, attempt);
  const reason = lostReason(command.reason);
  draft.push({
    type: 'step.finished',
    batchId,
    stepId,
    attempt,
    at: draft.after(0),
    outcome: { kind: 'failed', retryable: true, reason },
  });
  retryOrStick(draft, batchId, stepId, attempt, true, reason, false);
}

const attemptName = (batch: Batch, stepId: string, attempt: number): string =>
  `attempt ${stepId}#${attempt} of batch ${batch.id}`;

/**
 * The attempt, when it is the latest of its step, or a prove attempt, and neither finished nor
 * abandoned: the prove attempts of a step run side by side.
 */
function running(
  batch: Batch,
  stepId: string,
  attempt: number,
): Exclude<Attempt, { phase: 'finished' }> {
  const step = batch.steps.get(stepId);
  const found = step?.attempts.get(attempt);
  const current =
    found?.proof !== undefined && found.phase !== 'finished' && found.abandoned !== true
      ? found
      : step && runningAttempt(step);
  if (current?.attempt !== attempt) {
    throw new Refusal(`${attemptName(batch, stepId, attempt)} is not running`);
  }
  return current;
}

/** The running attempt, when its brewer has started. */
function started(
  batch: Batch,
  stepId: string,
  attempt: number,
): Extract<Attempt, { phase: 'started' }> {
  const current = running(batch, stepId, attempt);
  if (current.phase !== 'started') {
    throw new Refusal(`${attemptName(batch, stepId, attempt)} has not started`);
  }
  return current;
}

/**
 * Makes a batch wait for a person to run its interactive step: only the latest attempt,
 * scheduled and not started, of an interactive step, which a driver that opens no session met.
 */
function awaitSession(draft: Draft, command: Extract<Command, { kind: 'await_session' }>): void {
  const { batchId, stepId, attempt } = command;
  const batch = requireLane(draft.batch(batchId), 'await_session', ['brewing']);
  if (!recipeOf(draft, batch).interactive(stepId)) {
    throw new Refusal(`step ${stepId} of batch ${batchId} is not interactive`);
  }
  const step = batch.steps.get(stepId);
  const name = attemptName(batch, stepId, attempt);
  if (step === undefined || latestAttempt(step)?.attempt !== attempt) {
    throw new Refusal(`${name} is not the latest of its step`);
  }
  if (running(batch, stepId, attempt).phase !== 'scheduled')
    throw new Refusal(`${name} has started`);
  stick(draft, batchId, { kind: 'waiting_for_session', stepId });
}

/**
 * Refuses unless `attempt` of `stepId` is the latest of its step, scheduled and not started, in a
 * brewing batch: the moment before a brewer reads the issue.
 */
function requireUnreadAttempt(
  draft: Draft,
  kind: 'order_changed' | 'sanitize' | 'head_moved',
  { batchId, stepId, attempt }: { batchId: string; stepId: string; attempt: number },
): void {
  const batch = requireLane(draft.batch(batchId), kind, ['brewing']);
  const step = batch.steps.get(stepId);
  const name = attemptName(batch, stepId, attempt);
  if (step === undefined || latestAttempt(step)?.attempt !== attempt) {
    throw new Refusal(`${name} is not the latest of its step`);
  }
  if (running(batch, stepId, attempt).phase !== 'scheduled')
    throw new Refusal(`${name} has started`);
}

/**
 * Parks the scheduled attempt of a claimed order whose issue changed since its approval, before it
 * starts, with the question to the engineer.
 */
function orderChanged(draft: Draft, command: Extract<Command, { kind: 'order_changed' }>): void {
  const { batchId, stepId, changes, more, upTo } = command;
  requireUnreadAttempt(draft, 'order_changed', command);
  stick(draft, batchId, { kind: 'order_changed', stepId, changes: [...changes], more, upTo });
}

/**
 * Parks the scheduled attempt of a batch whose claimed pull request moved its head since a person
 * approved it, before it starts: only a cancel ends the stop.
 */
function headMoved(draft: Draft, command: Extract<Command, { kind: 'head_moved' }>): void {
  const { batchId, stepId, approved, now } = command;
  requireUnreadAttempt(draft, 'head_moved', command);
  stick(draft, batchId, { kind: 'head_moved', stepId, approved, now });
}

/**
 * Parks the scheduled attempt of a claimed order whose issue holds what looks like a secret, or text
 * the sanitizer changed, before it starts, with the question to the engineer. A stop on cleaned
 * text is written before Foedrum's edits and again once they are done: the second
 * replaces the first, on the same attempt.
 */
function sanitize(draft: Draft, command: Extract<Command, { kind: 'sanitize' }>): void {
  const { batchId, stepId, found, more, cleaning } = command;
  const { lane } = draft.batch(batchId);
  const replaces =
    cleaning !== undefined &&
    lane.kind === 'stuck' &&
    lane.reason.kind === 'sanitize' &&
    lane.reason.cleaning !== undefined &&
    lane.reason.stepId === stepId;
  if (!replaces) requireUnreadAttempt(draft, 'sanitize', command);
  stick(draft, batchId, {
    kind: 'sanitize',
    stepId,
    found: [...found],
    more,
    ...(cleaning === undefined ? {} : { cleaning }),
  });
}

/**
 * Parks the scheduled prove attempt whose source issue changed since its approval, before it starts.
 * The prove attempts of a step run side by side, so it need not be the latest.
 */
function proofChanged(draft: Draft, command: Extract<Command, { kind: 'proof_changed' }>): void {
  const { batchId, stepId, attempt, repo, issue, changes, more, upTo } = command;
  const batch = requireLane(draft.batch(batchId), 'proof_changed', ['brewing']);
  const name = attemptName(batch, stepId, attempt);
  const held = running(batch, stepId, attempt);
  if (held.phase !== 'scheduled') throw new Refusal(`${name} has started`);
  if (held.proof === undefined) throw new Refusal(`${name} proves nothing`);
  stick(draft, batchId, {
    kind: 'proof_changed',
    stepId,
    attempt,
    repo,
    issue,
    changes: [...changes],
    more,
    upTo,
  });
}

/**
 * Resumes the batch and schedules the attempt of `stepId` as it was scheduled, never as an answer a
 * brewer reads, with the group's other children abandoned with it: what a continue and an allow
 * do after their own event. The answer to a held proof names it in `held`: its continue, with the
 * approval it records, or its skip, with none, after which the list is asked once the other proofs
 * ended.
 */
function resumeAsScheduled(
  draft: Draft,
  { batchId, by, via }: Pick<Extract<Command, { kind: 'answer' }>, 'batchId' | 'by' | 'via'>,
  stepId: string,
  held?: { attempt: number; approval: ProofApproval | undefined },
): void {
  const batch = draft.batch(batchId);
  const step = batch.steps.get(stepId);
  const asked = step === undefined ? undefined : latestAttempt(step);
  draft.push({ type: 'batch.resumed', batchId, by, via, action: 'answer' });
  const listed = listProvedBy(recipeOf(draft, batch), stepId);
  if (listed !== undefined) {
    resumeProofs(
      draft,
      batchId,
      stepId,
      ({ route, retry, answered }) => ({
        ...(route === undefined ? {} : { route }),
        ...(retry === undefined ? {} : { retry }),
        ...(answered === undefined ? {} : { answered }),
      }),
      held,
    );
    if (held !== undefined && held.approval === undefined)
      askProved(draft, batchId, listed, stepId);
    return;
  }
  schedule(draft, batchId, stepId, {
    ...(asked?.route === undefined ? {} : { route: asked.route }),
    ...(asked?.retry === undefined ? {} : { retry: asked.retry }),
    ...(asked?.answered === undefined ? {} : { answered: asked.answered }),
    ...inRewound(batch, stepId),
  });
  resumeGroup(draft, batchId, stepId);
}

/**
 * The engineer's answer to a batch whose issue changed: `continue` approves the issue up
 * to the changes it was shown and schedules the step's attempt as it was scheduled, never as an
 * answer a brewer reads; `stop` ends the batch as a cancel does.
 */
function continueOrStop(
  draft: Draft,
  { batchId, by, via, answers }: Extract<Command, { kind: 'answer' }>,
  { stepId, upTo }: Extract<StuckReason, { kind: 'order_changed' }>,
): void {
  const [only, ...rest] = answers;
  if (only?.q !== ORDER_CHANGED_QUESTION || rest.length > 0) {
    throw new Refusal(`batch ${batchId} asks one question: ${ORDER_CHANGED_QUESTION}`);
  }
  switch (only.answer) {
    case 'continue': {
      draft.push({ type: 'order.approved', batchId, upTo, by, via });
      resumeAsScheduled(draft, { batchId, by, via }, stepId);
      return;
    }
    case 'stop':
      draft.push({
        type: 'batch.cancelled',
        batchId,
        by,
        via,
        at: draft.after(0),
      });
      return;
    default:
      throw new Refusal(`answer continue or stop, not "${only.answer}"`);
  }
}

/**
 * The engineer's answers to a batch whose issue holds what looks like a secret are continue, keep
 * or stop. `continue` schedules the step's attempt as it was scheduled, and the scan runs again
 * before it; `keep` records the parts it showed as checked as they stood, then does the same;
 * `stop` ends the batch as a cancel does. At a stop on text Foedrum cleaned there is no
 * `keep`, and `continue` records the parts that passed, as Foedrum's edit left them.
 */
function continueKeepOrStop(
  draft: Draft,
  { batchId, by, via, answers }: Extract<Command, { kind: 'answer' }>,
  reason: Extract<StuckReason, { kind: 'sanitize' }>,
): void {
  const [only, ...rest] = answers;
  const question = reason.cleaning === undefined ? ORDER_SECRET_QUESTION : ORDER_CLEANED_QUESTION;
  if (only?.q !== question || rest.length > 0) {
    throw new Refusal(`batch ${batchId} asks one question: ${question}`);
  }
  // `keep` judges a finding to be no secret: there is none at a stop on cleaned text.
  const word = reason.cleaning !== undefined && only.answer === 'keep' ? undefined : only.answer;
  switch (word) {
    case 'continue': {
      resumeAsScheduled(draft, { batchId, by, via }, reason.stepId);
      const checked = reason.cleaning?.checked ?? [];
      if (checked.length > 0) draft.push({ type: 'order.checked', batchId, parts: checked });
      return;
    }
    case 'keep': {
      const shown = new Map(
        reason.found.map(({ part, at }) => [JSON.stringify(part), { part, at }]),
      );
      draft.push({ type: 'order.kept', batchId, parts: [...shown.values()], by, via });
      resumeAsScheduled(draft, { batchId, by, via }, reason.stepId);
      return;
    }
    case 'stop':
      draft.push({ type: 'batch.cancelled', batchId, by, via, at: draft.after(0) });
      return;
    default: {
      const called = calledAs(draft.state, draft.batch(batchId));
      throw new Refusal(
        `type ${typedAnswers(called, answerFormsOf(reason))}, not "${only.answer}"`,
      );
    }
  }
}

/**
 * The engineer's answer to a held proof: `continue` approves its source issue up to the
 * changes it was shown, for that proof alone and never as the source's own approval, and schedules
 * the proof again; `skip` leaves that proof out and asks the list once the others ended.
 */
function continueOrSkip(
  draft: Draft,
  { batchId, by, via, answers }: Extract<Command, { kind: 'answer' }>,
  { stepId, attempt, upTo }: Extract<StuckReason, { kind: 'proof_changed' }>,
): void {
  const [only, ...rest] = answers;
  if (only?.q !== PROOF_CHANGED_QUESTION || rest.length > 0) {
    throw new Refusal(`batch ${batchId} asks one question: ${PROOF_CHANGED_QUESTION}`);
  }
  switch (only.answer) {
    case 'continue':
      resumeAsScheduled(draft, { batchId, by, via }, stepId, {
        attempt,
        approval: { upTo, by, via },
      });
      return;
    case 'skip':
      resumeAsScheduled(draft, { batchId, by, via }, stepId, { attempt, approval: undefined });
      return;
    default:
      throw new Refusal(`answer continue or skip, not "${only.answer}"`);
  }
}

/**
 * The answer to a batch whose push was refused: `stop` ends it as a cancel does; `allow`, with a
 * reason, lets the push of the refused commit go and schedules the step again as it was
 * scheduled, as an issue's continue does.
 */
function allowOrStop(
  draft: Draft,
  { batchId, by, via, answers, why }: Extract<Command, { kind: 'answer' }>,
  { stepId, commit }: Extract<StuckReason, { kind: 'push_refused' }>,
): void {
  const [only, ...rest] = answers;
  if (only?.q !== PUSH_REFUSED_QUESTION || rest.length > 0) {
    throw new Refusal(`batch ${batchId} asks one question: ${PUSH_REFUSED_QUESTION}`);
  }
  switch (only.answer) {
    case 'allow': {
      if (why === undefined || !/\S/.test(why)) {
        const called = calledAs(draft.state, draft.batch(batchId));
        throw new Refusal(`allow takes a reason: foedrum answer ${called} allow "<why>"`);
      }
      draft.push({ type: 'push.allowed', batchId, stepId, commit, why, by, via });
      resumeAsScheduled(draft, { batchId, by, via }, stepId);
      return;
    }
    case 'stop':
      draft.push({
        type: 'batch.cancelled',
        batchId,
        by,
        via,
        at: draft.after(0),
      });
      return;
    default:
      throw new Refusal(`answer allow "<why>" or stop, not "${only.answer}"`);
  }
}

/**
 * The answer to a guest tasting's brief: `post` puts the batch on tap, which the effect of the brief
 * reads as the word to comment it; `stop` ends the batch as a cancel does, and nothing is posted.
 */
function postOrStop(
  draft: Draft,
  { batchId, by, via, answers }: Extract<Command, { kind: 'answer' }>,
): void {
  const [only, ...rest] = answers;
  if (only?.q !== GUEST_BRIEF_QUESTION || rest.length > 0) {
    throw new Refusal(`batch ${batchId} asks one question: ${GUEST_BRIEF_QUESTION}`);
  }
  switch (only.answer) {
    case 'post':
      draft.push({ type: 'batch.resumed', batchId, by, via, action: 'answer' });
      draft.push({ type: 'batch.on_tap', batchId, pullRequests: [] });
      return;
    case 'stop':
      draft.push({ type: 'batch.cancelled', batchId, by, via, at: draft.after(0) });
      return;
    default:
      throw new Refusal(`answer post or stop, not "${only.answer}"`);
  }
}

/** The next reminder of a Conditioning or Stuck batch, once the current one is due. */
function remind(draft: Draft, batchId: string): void {
  const batch = draft.batch(batchId);
  const { lane } = batch;
  const due = (remindAt: string): void => {
    if (draft.context.now.getTime() < Date.parse(remindAt)) {
      throw new Refusal(`the reminder of batch ${batchId} is not due until ${remindAt}`);
    }
  };
  const remindAt = draft.after(draft.context.reminderMs);
  switch (lane.kind) {
    case 'conditioning':
      due(lane.remindAt);
      draft.push({ type: 'batch.waiting', batchId, on: lane.on, remindAt });
      return;
    case 'stuck':
      due(lane.remindAt);
      draft.push({
        type: 'batch.stuck',
        batchId,
        reason: lane.reason,
        options: [...lane.options],
        remindAt,
        at: draft.after(0),
      });
      return;
    case 'ordered':
    case 'brewing':
    case 'on_tap':
    case 'cancelled':
      throw new Refusal(notAllowed(batch, 'remind', ['conditioning', 'stuck']));
    default: {
      const unhandled: never = lane;
      throw new Error(`Unhandled lane ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * A person's answer to the open findings of a findings stop, each in exactly one of the
 * lists `fix` and `ignore` by its number in the stop's list: the batch goes back along the step's
 * findings route when any is marked fix, whatever rounds the route used, and otherwise on to the
 * step after, as a skip goes. A fix on a finding the command marked as about a test file the batch's
 * Gauger committed (`gauger`) goes to the Gauger instead, first when a code finding is fixed too.
 * Every wrong number is named in one refusal, with the line to type. A list `all` stands for every
 * open finding, and is read before the check.
 */
function answerFindings(
  draft: Draft,
  { batchId, by, via, note }: Extract<Command, { kind: 'answer' }>,
  lists: NonNullable<Extract<Command, { kind: 'answer' }>['findings']>,
  reason: StuckReason,
): void {
  if (reason.kind !== 'blocked' || reason.roundsOut === undefined) {
    throw new Refusal(`batch ${batchId} has no open findings to answer`);
  }
  const { stepId, roundsOut } = reason;
  const batch = draft.batch(batchId);
  const open = roundsOut.open.map((_, at) => at + 1);
  const fix = lists.fix === 'all' ? open : lists.fix;
  const ignore = lists.ignore === 'all' ? open : lists.ignore;
  const gauger = lists.gauger ?? [];
  const given = [...fix, ...ignore];
  const problems: string[] = [];
  const numbers = new Set([...given, ...open]);
  for (const number of [...numbers].sort((a, b) => a - b)) {
    const times = given.filter((each) => each === number).length;
    if (number < 1 || number > roundsOut.open.length)
      problems.push(`finding ${number} is not open`);
    else if (times === 0) problems.push(`finding ${number} is in neither list`);
    else if (times > 1) problems.push(`finding ${number} is given more than once`);
  }
  if (problems.length > 0) {
    throw new Refusal(
      `${problems.join('; ')}: every open finding goes in exactly one list, foedrum answer ${calledAs(draft.state, batch)} ${findingsAnswer(roundsOut)}`,
    );
  }
  const underClaude = roundsOut.open.flatMap((finding, at) =>
    fix.includes(at + 1) && findingInClaudeFolder(finding) ? [at + 1] : [],
  );
  if (underClaude.length > 0) {
    throw new Refusal(
      `finding ${underClaude.join(', ')} cannot be fixed: no brewer can change a file under ${ownFoldersNamed()}: ignore it with foedrum answer ${calledAs(draft.state, batch)} ignore <numbers>`,
    );
  }
  const worded = Object.values(lists.words ?? {}).flat();
  const wordProblems: string[] = [];
  for (const number of [...new Set(worded)].sort((a, b) => a - b)) {
    if (!fix.includes(number)) wordProblems.push(`finding ${number} is not marked fix`);
    else if (worded.filter((each) => each === number).length > 1)
      wordProblems.push(`finding ${number} is given more than one word`);
  }
  if (wordProblems.length > 0) {
    throw new Refusal(
      `${wordProblems.join('; ')}: a word goes with a finding marked fix, once, foedrum answer ${calledAs(draft.state, batch)} ${FINDINGS_ANSWER}`,
    );
  }
  if (note !== undefined && !/\S/.test(note)) {
    throw new Refusal('answer --note takes text: the note is blank');
  }
  if (note !== undefined && fix.length === 0) {
    throw new Refusal(
      'answer --note is for the fix round: mark a finding fix, or leave the note out',
    );
  }
  const recipe = recipeOf(draft, batch);
  // Its route left the recipe with it.
  if (lensGroupLeft(batch, recipe, stepId) !== undefined) {
    throw new Refusal(
      `recipe ${batch.recipe?.name} has no plan lens ${stepId} any more, so its findings take no answer: foedrum retry ${calledAs(draft.state, batch)} goes on without it`,
    );
  }
  requireStep(draft, batch, stepId);
  const back = fix.length === 0 ? undefined : recipe.routesTo(stepId, 'findings');
  if (fix.length > 0 && back === undefined) {
    throw new Refusal(`step ${stepId} has no onFindings route any more`);
  }
  const ways = `ignore them with foedrum answer ${calledAs(draft.state, batch)} ignore <numbers>, rewind the batch, or choose another recipe`;
  // A fix on a finding about a test file the batch's Gauger committed goes to the Gauger, which
  // runs first when a code finding is fixed too.
  const toGauger = fix.filter((number) => gauger.includes(number));
  const gaugerStep = toGauger.length === 0 ? undefined : provenStepOf(recipe);
  if (toGauger.length > 0 && gaugerStep === undefined) {
    throw new Refusal(
      `recipe ${batch.recipe?.name} has no Gauger step to take the findings about a test file the Gauger committed: ${ways}`,
    );
  }
  if (gaugerStep !== undefined && skippedByWhen(recipe, batch, gaugerStep)) {
    throw new Refusal(
      `findings about a test file the Gauger committed go to step ${gaugerStep}, which was skipped: ${ways}`,
    );
  }
  const first = gaugerStep ?? back;
  // The code findings wait for the Gauger's round when the findings route is another step's.
  const split = gaugerStep !== undefined && toGauger.length < fix.length && back !== gaugerStep;
  // Going back to a skipped step would make the batch Stuck on a divergence with the fix list kept,
  // which a later findings round of the step would take for its own, so nothing is recorded.
  if (
    back !== undefined &&
    (gaugerStep === undefined || split) &&
    skippedByWhen(recipe, batch, back)
  ) {
    throw new Refusal(
      `step ${stepId} sends its findings back to step ${back}, which was skipped: ${ways}`,
    );
  }
  draft.push({
    type: 'batch.resumed',
    batchId,
    by,
    via,
    action: 'answer',
    findings: {
      fix: [...fix],
      ignore: [...ignore],
      ...(split ? { gauger: toGauger } : {}),
      ...(worded.length === 0
        ? {}
        : {
            words: Object.fromEntries(
              Object.entries(lists.words ?? {}).map(([word, numbers]) => [word, [...numbers]]),
            ),
          }),
    },
    ...(note === undefined ? {} : { note }),
  });
  if (first !== undefined) {
    goBack(draft, batchId, first, { from: stepId, why: 'findings' });
    return;
  }
  // What was found beside a step whose findings were ignored still has its round.
  if (skipBeside(draft, batchId, stepId, stepId)) return;
  // A skip of a child skips the rest of its group, and so does an ignore of its findings.
  continueAfter(draft, batchId, recipe.group(stepId) ?? stepId);
}

/** The answers to the questions that made the batch Stuck resume the step that asked them. */
function answer(draft: Draft, command: Extract<Command, { kind: 'answer' }>): void {
  const { batchId, by, via, answers } = command;
  const stopped = draft.batch(batchId);
  // A findings stop that lists only some of its findings says why, and what to type.
  const noAnswer = whyNoAnswer(stopped, calledAs(draft.state, stopped));
  if (noAnswer !== undefined) throw new Refusal(noAnswer);
  const { reason } = stuckLane(stopped, 'answer');
  if (command.findings !== undefined) {
    answerFindings(draft, command, command.findings, reason);
    return;
  }
  // No brewer reads the answer to a changed order or proof, a secret in the issue, a refused push,
  // broken files or a recipe choice, so a note there is refused rather than lost.
  const noNote =
    reason.kind === 'order_changed' ||
    reason.kind === 'proof_changed' ||
    reason.kind === 'sanitize' ||
    reason.kind === 'push_refused' ||
    reason.kind === 'guest_brief' ||
    reason.kind === 'broken_project'
      ? answerFormsOf(reason)
      : reason.kind === 'needs_input' && recipeOf(draft, stopped).choosesRecipe(reason.stepId)
        ? [answerForms.recipe]
        : undefined;
  if (command.note !== undefined && noNote !== undefined) {
    throw new Refusal(
      `batch ${batchId} takes no --note at this stop: no brewer reads the answer to a changed order or proof, a secret in the issue, a refused push, a guest brief or a recipe choice; type ${typedAnswers(calledAs(draft.state, stopped), noNote)}`,
    );
  }
  if (reason.kind === 'sanitize') {
    continueKeepOrStop(draft, command, reason);
    return;
  }
  if (reason.kind === 'order_changed') {
    continueOrStop(draft, command, reason);
    return;
  }
  if (reason.kind === 'proof_changed') {
    continueOrSkip(draft, command, reason);
    return;
  }
  if (reason.kind === 'push_refused') {
    allowOrStop(draft, command, reason);
    return;
  }
  if (reason.kind === 'guest_brief') {
    postOrStop(draft, command);
    return;
  }
  if (reason.kind === 'broken_project') {
    answerBroken(draft, command, reason);
    return;
  }
  if (reason.kind !== 'needs_input') {
    throw new Refusal(`batch ${batchId} is not waiting for answers`);
  }
  const asked = new Set(reason.questions.map((question) => question.q));
  const answered = new Set<string>();
  for (const { q } of answers) {
    if (!asked.has(q)) throw new Refusal(`no question "${q}" was asked`);
    if (answered.has(q)) throw new Refusal(`question "${q}" has two answers`);
    answered.add(q);
  }
  for (const q of asked) {
    if (!answered.has(q)) throw new Refusal(`question "${q}" has no answer`);
  }
  const { stepId } = reason;
  // The answer to a recipe choice chooses the recipe; its session is done.
  if (recipeOf(draft, draft.batch(batchId)).choosesRecipe(stepId)) {
    chooseRecipe(draft, command, reason);
    return;
  }
  if (recipeOf(draft, draft.batch(batchId)).choosesProposals(stepId)) {
    acceptProposals(draft, command, reason);
    return;
  }
  if (recipeOf(draft, draft.batch(batchId)).choosesVerdict(stepId)) {
    answerVerdict(draft, command, reason);
    return;
  }
  draft.push({ type: 'input.received', batchId, stepId, by, via, answers: [...answers] });
  draft.push({
    type: 'batch.resumed',
    batchId,
    by,
    via,
    action: 'answer',
    ...(command.note === undefined ? {} : { note: command.note }),
  });
  if (listProvedBy(recipeOf(draft, draft.batch(batchId)), stepId) !== undefined) {
    resumeProofs(draft, batchId, stepId, (each) =>
      each.phase === 'finished' && each.outcome.kind === 'needs_input' ? { answered: true } : {},
    );
    return;
  }
  schedule(draft, batchId, stepId, { answered: true });
  resumeGroup(draft, batchId, stepId);
}

/**
 * The answer to the question of a step that chooses proposals: the numbers it accepts
 * and the person's note, recorded on the answer, and the batch goes on to the step after, as a skip
 * does, whose attempt is given the note. The question has an option for each proposal, then `none`.
 */
function acceptProposals(
  draft: Draft,
  { batchId, by, via, answers, note }: Extract<Command, { kind: 'answer' }>,
  { stepId, questions }: Extract<StuckReason, { kind: 'needs_input' }>,
): void {
  const proposals = questions.flatMap(({ options }) => options).length - questions.length;
  const called = calledAs(draft.state, draft.batch(batchId));
  const accepted = answers.flatMap(({ answer }) => {
    const read = readAccepted(answer, proposals);
    if ('refused' in read) {
      throw new Refusal(
        `step ${stepId} accepts proposals: ${read.refused}; type ${typedAnswers(called, answerForms.proposals)}`,
      );
    }
    return read.accepted;
  });
  draft.push({ type: 'input.received', batchId, stepId, by, via, answers: [...answers] });
  draft.push({
    type: 'batch.resumed',
    batchId,
    by,
    via,
    action: 'answer',
    accepted,
    ...(note === undefined ? {} : { note }),
  });
  // A list of a recipe with a prove step was proved before it was asked: the batch goes on past it.
  continueAfter(draft, batchId, recipeOf(draft, draft.batch(batchId)).proveStep(stepId) ?? stepId);
}

/**
 * The answer to the one question of a step that chooses a verdict: `brew` goes on to the
 * step after, as an accepted proposal does, whose attempt is given the note; `close` records the
 * verdict and its evidence on the answer and puts the batch on tap with no pull request, whatever
 * the recipe's `openPullRequest` says. A close takes no note, and only a claimed order with no
 * pull request opened is closed: any other batch is cancelled. A brew takes a note only when a
 * brewer is the step after.
 */
function answerVerdict(
  draft: Draft,
  { batchId, by, via, answers, note }: Extract<Command, { kind: 'answer' }>,
  { stepId, questions }: Extract<StuckReason, { kind: 'needs_input' }>,
): void {
  const batch = draft.batch(batchId);
  const called = calledAs(draft.state, batch);
  const word = answers[0]?.answer;
  if (word !== 'brew' && word !== 'close') {
    throw new Refusal(
      `step ${stepId} chooses a verdict: ${JSON.stringify(word)} is neither brew nor close; type ${typedAnswers(called, answerForms.verdict)}`,
    );
  }
  let closed: { verdict: InfectionVerdict; evidence: string[] } | undefined;
  if (word === 'brew' && note !== undefined) {
    // Only a brewer reads a note, as at a rewind.
    const recipe = recipeOf(draft, batch);
    const next = recipe.after(batch, stepId);
    if (
      next.kind === 'done' ||
      recipe.check(next.stepId) ||
      recipe.action(next.stepId) !== undefined
    ) {
      throw new Refusal(
        `batch ${batchId} takes no --note with brew: the step after ${stepId} is no brewer's, so none reads it; type ${typedAnswers(called, ['brew'])}`,
      );
    }
  }
  if (word === 'close') {
    if (note !== undefined) {
      throw new Refusal(
        `batch ${batchId} takes no --note with close: it ends the batch, and no brewer reads it; type ${typedAnswers(called, ['close'])}`,
      );
    }
    if (batch.repo === undefined) {
      throw new Refusal(
        `batch ${batchId} is no claimed order, so there is no report to close: end it with foedrum cancel ${called}`,
      );
    }
    // A pull request an earlier round opened stays open, unwatched, against a report that is closed.
    const opened = openedPullRequest(draft.state, batchId);
    if (opened !== undefined) {
      throw new Refusal(
        `batch ${batchId} has the open pull request ${opened}, which a close would leave open against a closed report: type ${typedAnswers(called, ['brew'])}, or end the batch with foedrum cancel ${called}`,
      );
    }
    const shown = verdictOf(questions);
    if (shown === undefined) {
      throw new Refusal(`batch ${batchId} has no verdict at ${stepId} to close with`);
    }
    closed = { verdict: shown.verdict, evidence: [...shown.evidence] };
  }
  draft.push({ type: 'input.received', batchId, stepId, by, via, answers: [...answers] });
  draft.push({
    type: 'batch.resumed',
    batchId,
    by,
    via,
    action: 'answer',
    ...(closed === undefined ? {} : { closed }),
    ...(note === undefined ? {} : { note }),
  });
  if (closed === undefined) continueAfter(draft, batchId, stepId);
  else draft.push({ type: 'batch.on_tap', batchId, pullRequests: [] });
}

/**
 * The answer to the one question of a step that chooses the recipe: one of its options,
 * a recipe the Brewery has, which the batch starts from its first step, as the recipe command does.
 * The step asked its one question and its job ended there, so its session is not resumed.
 */
function chooseRecipe(
  draft: Draft,
  { batchId, by, via, answers, base }: Extract<Command, { kind: 'answer' }>,
  { stepId, questions }: Extract<StuckReason, { kind: 'needs_input' }>,
): void {
  const [question] = questions;
  const recipe = answers[0]?.answer;
  if (question === undefined || recipe === undefined) {
    throw new Refusal(`batch ${batchId} has no question to answer at ${stepId}`);
  }
  const { options, recommended } = question;
  if (!options.includes(recipe)) {
    throw new Refusal(
      `step ${stepId} chooses the recipe: answer one of the options: ${options.join(', ')}`,
    );
  }
  // The question may have been asked before the recipe was turned off.
  const { recipes, recipeType, firstStep, recorded } = choosing(draft, batchId, base, recipe);
  // As the router holds a route at the recipe's limit: an answer is no way past it.
  const { repositories } = draft.context;
  const held = routeHold(
    draft.state,
    recipe,
    limitsOf(Number.POSITIVE_INFINITY, recipes, repositories),
    askedOfBatch(draft.state, batchId, repositories),
  );
  if (held !== undefined) {
    throw new Refusal(
      `step ${stepId} cannot start the recipe ${recipe} yet: ${holdText(held)}; answer again once one ends`,
    );
  }
  const taken = recipe === recommended ? 'as suggested' : `not the suggested ${recommended}`;
  draft.push({ type: 'input.received', batchId, stepId, by, via, answers: [...answers] });
  draft.push({
    type: 'batch.recipe_chosen',
    batchId,
    recipe,
    recipeType,
    reason: `the answer at ${stepId}: ${recipe}, ${taken}`,
    source: 'human',
    by,
    via,
    askedBy: stepId,
    suggested: recommended,
    ...recorded,
  });
  draft.push({ type: 'batch.resumed', batchId, by, via, action: 'answer' });
  enter(draft, batchId, firstStep);
}

/**
 * Goes to a step, back to an earlier one or on to the next the batch never reached once the work
 * before it is finished, only from Stuck: the attempts in flight were abandoned there and the
 * batch's deadlines replaced by its reminder.
 */
function rewind(draft: Draft, command: Extract<Command, { kind: 'rewind' }>): void {
  const { batchId, by, via, toStepId, shas, note } = command;
  const batch = draft.batch(batchId);
  stuckLane(batch, 'rewind');
  if (note !== undefined && !/\S/.test(note)) {
    throw new Refusal('rewind --note takes text: the note is blank');
  }
  // A step of an earlier recipe: the current one could not tell its deadline or what follows it.
  if (batch.recipe !== undefined && !recipeOf(draft, batch).has(toStepId)) {
    throw new Refusal(`recipe ${batch.recipe.name} has no step ${toStepId}`);
  }
  // No attempt runs a group: the batch rewinds to one of its children.
  if (batch.recipe !== undefined && recipeOf(draft, batch).children(toStepId) !== undefined) {
    throw new Refusal(
      `step ${toStepId} is a parallel group: rewind to one of its children, which runs the whole group again`,
    );
  }
  const recipe = recipeOf(draft, batch);
  // A prove attempt is scheduled with the proof it runs, which only the end of a list chooses.
  const proved = listProvedBy(recipe, toStepId);
  if (proved !== undefined) {
    throw new Refusal(
      `step ${toStepId} proves the list of step ${proved}: rewind to ${proved}, which asks the list again`,
    );
  }
  // A check step or an action has no brewer to give a note to.
  if (note !== undefined && (recipe.check(toStepId) || recipe.action(toStepId) !== undefined)) {
    throw new Refusal(
      `step ${toStepId} is a check step or an action, which no brewer runs: rewind to it without --note, or to a brewer step with it`,
    );
  }
  if (!batch.steps.has(toStepId)) {
    const goal = recipe.group(toStepId) ?? toStepId;
    const before = pathBefore(recipe, batch, goal);
    // A step or group the batch skipped, or the recipe passes over for it, never runs: a rewind
    // schedules without `enter`, so only the recipe can say so for a step the batch never reached.
    if (before === undefined || [toStepId, goal].some((id) => passedOver(batch, recipe, id))) {
      throw new Refusal(`step ${toStepId} of batch ${batchId} was never scheduled`);
    }
    const unfinished = before.find((stepId) => !finishedWork(batch, recipe, stepId));
    if (unfinished !== undefined) {
      throw new Refusal(
        `step ${toStepId} was never reached and step ${unfinished}, before it, is unfinished: rewind to ${unfinished} or an earlier step`,
      );
    }
  }
  draft.push({
    type: 'batch.rewound',
    batchId,
    toStepId,
    by,
    via,
    shas: { ...shas },
    ...(note === undefined ? {} : { note }),
  });
  // A rewind to a child runs its whole group again: the tree its children read changed.
  const group = recipe.group(toStepId);
  const children = group === undefined ? undefined : recipe.children(group);
  for (const stepId of children ?? [toStepId]) schedule(draft, batchId, stepId);
}

/**
 * The steps the recipe's line runs through before `goal`, a step or a parallel group, in order;
 * `undefined` when the line never reaches it.
 */
function pathBefore(recipe: Recipe, batch: Batch, goal: string): string[] | undefined {
  const before: string[] = [];
  let at = recipe.firstStep;
  while (at !== goal) {
    before.push(at);
    const next = recipe.after(batch, at);
    if (next.kind !== 'step') return undefined;
    at = next.stepId;
  }
  return before;
}

/** Whether `stepId` never runs for the batch: it skipped it, or its recipe passes over it. */
const passedOver = (batch: Batch, recipe: Recipe, stepId: string): boolean =>
  batch.skipped?.has(stepId) === true || recipe.skip(batch, stepId) !== undefined;

/**
 * Whether the batch holds finished work of `stepId`: it never runs for the batch, or an attempt of
 * it succeeded, though a later one failed. A step the recipe passes over has run when a route sent
 * the batch there, so then its attempts decide. A gate's or a scope's attempt succeeds before a
 * person looks at it, so such a step is finished only once its latest attempt is the one a person
 * approved. A parallel group is finished once each child is.
 */
function finishedWork(batch: Batch, recipe: Recipe, stepId: string): boolean {
  const done = (id: string) => {
    const step = batch.steps.get(id);
    const sent = (step?.attempts.size ?? 0) > 0;
    if (batch.skipped?.has(id) === true || (!sent && recipe.skip(batch, id) !== undefined)) {
      return true;
    }
    const scoped = [...(step?.attempts.keys() ?? [])].some(
      (attempt) => scopeAt(batch, { stepId: id, attempt }) !== undefined,
    );
    if (recipe.action(id) === 'gate' || scoped) {
      const latest = step === undefined ? undefined : latestAttempt(step);
      return (
        latest !== undefined &&
        batch.approval?.stepId === id &&
        batch.approval.attempt === latest.attempt
      );
    }
    return [...(step?.attempts.values() ?? [])].some(
      (attempt) => attempt.phase === 'finished' && attempt.outcome.kind === 'succeeded',
    );
  };
  return done(stepId) || (recipe.children(stepId)?.every(done) ?? false);
}

/**
 * Schedules the next attempt of `stepId`, with the deadline its recipe gives it, the route that
 * sent the batch there, if one did, and whether it runs because the attempt before it failed (a
 * retry) or a human answered its questions: then its brewer may resume that
 * attempt's session.
 */
function schedule(
  draft: Draft,
  batchId: string,
  stepId: string,
  {
    route,
    retry,
    answered,
    rewound,
    proof,
    approved,
    of,
  }: {
    route?: ScheduleRoute;
    retry?: true;
    answered?: true;
    rewound?: true;
    /** A prove attempt's: the proposal it proves and its source, recorded right after the schedule. */
    proof?: Proof;
    /** A held proof's: the approval of its source issue, recorded right after the proof. */
    approved?: ProofApproval;
    /** The attempt a retry runs again, the step's latest when none is named. */
    of?: number;
  } = {},
): void {
  const batch = draft.batch(batchId);
  requireStep(draft, batch, stepId);
  // A fix round whose pull request ended runs no further than the action, which pushes nothing.
  // Each child of a parallel group comes here: the action is scheduled once.
  const action = fixRoundEnded(batch) ? pullRequestRoute(recipeOf(draft, batch)) : undefined;
  if (action !== undefined && stepId !== action) {
    const scheduledHere = draft.events.some(
      (event) => event.type === 'step.scheduled' && event.stepId === action,
    );
    if (!scheduledHere) schedule(draft, batchId, action);
    return;
  }
  const attempts = [...(batch.steps.get(stepId)?.attempts.keys() ?? [])];
  const attempt = Math.max(0, ...attempts) + 1;
  // Any later attempt of a prove step proves what the attempt it follows proved, and holds the
  // approval it held, never what a later one does: only the end of a list chooses a proof.
  const before =
    proof === undefined ? batch.steps.get(stepId)?.attempts.get(of ?? attempt - 1) : undefined;
  const proved = proof ?? before?.proof;
  const approval = approved ?? before?.proofApproved;
  draft.push({
    type: 'step.scheduled',
    batchId,
    stepId,
    attempt,
    deadlineAt: draft.after(recipeOf(draft, batch).deadlineMs(stepId)),
    ...(route === undefined ? {} : { route }),
    ...(retry === undefined ? {} : { retry }),
    ...(answered === undefined ? {} : { answered }),
    ...(rewound === undefined ? {} : { rewound }),
  });
  if (proved !== undefined) {
    draft.push({ type: 'proof.chosen', batchId, stepId, attempt, ...proved });
    if (approval !== undefined) {
      draft.push({ type: 'proof.approved', batchId, stepId, attempt, ...approval });
    }
  }
}

/**
 * Schedules `stepId` as the batch reaches it, or, when the step's `when` is false, records it as
 * skipped and goes on to what follows, carrying `unchanged` past it. A human's retry, answer or
 * rewind names its step and schedules it without asking.
 */
function enter(draft: Draft, batchId: string, stepId: string, unchanged?: string): void {
  const batch = draft.batch(batchId);
  requireStep(draft, batch, stepId);
  const recipe = recipeOf(draft, batch);
  const when = recipe.skip(batch, stepId);
  if (when === undefined) {
    // A parallel group schedules every child at once, but those it leaves out after a round back
    // for findings.
    const children = recipe.children(stepId) ?? [stepId];
    const kept = keptChildren(draft.state, batch, recipe, children);
    for (const child of children) if (!kept.has(child)) schedule(draft, batchId, child);
    // Every plan lens left is kept when the one that sent the plan back is no longer in the recipe.
    if (kept.size === children.length) settle(draft, batchId, stepId);
    return;
  }
  draft.push({ type: 'step.skipped', batchId, stepId, when });
  continueAfter(draft, batchId, stepId, unchanged);
}

/**
 * A person's sign-off of the plan its batch waits Stuck with a review of, by its digest, and the
 * batch on tap in the same decision. Read by the lane's reason, not its options, so a
 * batch Stuck for a review whose options lack approve is approved too.
 */
function approve(
  draft: Draft,
  { batchId, by, via, blockedBy }: Extract<HumanCommand, { kind: 'approve' }>,
) {
  const batch = draft.batch(batchId);
  const { reason } = requireStuck(batch, 'approve');
  if (reason.kind !== 'plan_review') throw new Refusal(noPlanToReview(batchId, reason.kind));
  const { stepId, attempt } = reason;
  const plan = planDigest(batch, stepId, attempt);
  if (plan === undefined) {
    throw new Refusal(`the plan of ${stepId} #${attempt} of batch ${batchId} is not recorded`);
  }
  const goesOn =
    recipeOf(draft, batch).action(stepId) === 'gate' || scopeAt(batch, reason) !== undefined;
  // Only a plan that opens sub-orders has anything to hold: a sub-order's own plan opens none.
  const subOrder = batch.repo === undefined && draft.state.subOrders.has(batch.issue);
  if (blockedBy !== undefined && (goesOn || subOrder)) {
    throw new Refusal(
      `--blocked-by holds the sub-orders of an approved plan, and batch ${batchId} opens none`,
    );
  }
  draft.push({
    type: 'batch.approved',
    batchId,
    stepId,
    attempt,
    plan,
    by,
    via,
    at: draft.after(0),
    ...(blockedBy === undefined ? {} : { blockedBy }),
  });
  // An approved gate or scope lets the batch go on to its next step.
  if (goesOn) {
    continueAfter(draft, batchId, stepId);
    return;
  }
  draft.push({ type: 'batch.on_tap', batchId, pullRequests: [] });
}

/**
 * A person's choice to correct the plan its batch waits Stuck with a review of in a session: a fresh
 * attempt of the step the recipe has a lauter choose, never a retry of one before it. Read
 * by the lane's reason, as approve is.
 */
function lauter(draft: Draft, { batchId, by, via }: Extract<HumanCommand, { kind: 'lauter' }>) {
  const batch = draft.batch(batchId);
  const { reason } = requireStuck(batch, 'lauter');
  if (reason.kind !== 'plan_review') throw new Refusal(noPlanToReview(batchId, reason.kind));
  if (scopeAt(batch, reason) !== undefined) throw new Refusal(noLauterOfScope(batchId));
  const stepId = recipeOf(draft, batch).chosen('lauter');
  if (stepId === undefined) {
    throw new Refusal(
      `the recipe ${batch.recipe?.name} of batch ${batchId} has no step a lauter chooses`,
    );
  }
  draft.push({ type: 'batch.resumed', batchId, by, via, action: 'lauter' });
  schedule(draft, batchId, stepId);
}

/**
 * The step a retry of a plan's review plans again in: the plan's own step, or, when a person's
 * choice scheduled that step, the step of the batch's latest plan that no choice schedules.
 */
function planStep(draft: Draft, batchId: string, stepId: string): string {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const chosen = new Set(ChosenBy.options.map((option) => recipe.chosen(option)));
  if (!chosen.has(stepId)) return stepId;
  const planned = latestPlan(batch, (id) => !chosen.has(id));
  if (planned === undefined) throw new Refusal(`batch ${batchId} has no plan to plan again`);
  return planned.stepId;
}

/**
 * Enters the step that follows `stepId` in the batch's recipe, or puts the batch on tap. A check
 * step that follows is passed over when it already passed on `unchanged`, the commit `stepId`
 * left as it found it; so are the Cellarman's when a survivor round left him nothing to do and the
 * docs step when that round changed only tests. The findings of the Taster beside Brett that waited
 * for the round go back where the Cellarman's step is reached.
 */
function continueAfter(draft: Draft, batchId: string, stepId: string, unchanged?: string): void {
  const batch = draft.batch(batchId);
  requireStep(draft, batch, stepId);
  const recipe = recipeOf(draft, batch);
  // A child that succeeded waits for its group's other children.
  const group = recipe.group(stepId);
  if (group !== undefined) {
    settle(draft, batchId, group);
    return;
  }
  const next = recipe.after(batch, stepId);
  switch (next.kind) {
    case 'step': {
      if (
        unchanged !== undefined &&
        recipe.check(next.stepId) &&
        passedOn(draft.state, batch, next.stepId, unchanged)
      ) {
        continueAfter(draft, batchId, next.stepId);
        return;
      }
      const waiting = tasterWaiting(recipe, batch, next.stepId);
      if (waiting !== undefined && !onlyDocsFound(recipe, batch, waiting)) {
        sendTaster(draft, batchId, waiting);
        return;
      }
      const when =
        codeStands(recipe, batch, next.stepId) ??
        (next.stepId === recipe.docs && onlyTestsSince(draft.state, recipe, batch, next.stepId)
          ? 'only tests changed since'
          : undefined);
      if (when !== undefined) {
        draft.push({ type: 'step.skipped', batchId, stepId: next.stepId, when, stands: true });
        continueAfter(draft, batchId, next.stepId, unchanged);
        return;
      }
      enter(draft, batchId, next.stepId, unchanged);
      return;
    }
    case 'done': {
      const pullRequests = [...next.pullRequests];
      // A recipe with the openPullRequest action goes on tap only with its pull request, unless
      // its when skipped it.
      const { opens } = next;
      if (opens !== undefined && batch.skipped?.has(opens) !== true) {
        const opened = openedPullRequest(draft.state, batchId);
        if (opened === undefined) {
          throw new Refusal(
            `batch ${batchId} goes on tap only with the pull request of its step ${opens}, and the ledger has none`,
          );
        }
        pullRequests.push(opened);
      }
      // A claimed pull request's guest tasting ends at its brief, which a person says to post.
      if (pullRequests.length === 0 && batch.claimedPullRequest !== undefined) {
        stick(draft, batchId, { kind: 'guest_brief', stepId });
        return;
      }
      // A plan and nothing built from it waits for a person's review, not on tap: a
      // plan of this recipe's, not of one a person moved the batch away from.
      const plan = pullRequests.length === 0 ? latestPlan(batch) : undefined;
      if (plan !== undefined && recipe.has(plan.stepId)) {
        stick(draft, batchId, { kind: 'plan_review', stepId: plan.stepId, attempt: plan.attempt });
        return;
      }
      draft.push({ type: 'batch.on_tap', batchId, pullRequests });
      return;
    }
    default: {
      const unhandled: never = next;
      throw new Error(`Unhandled continuation ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * The first `most` of `findings`, on one line and cut to what the status comment reads of them, and
 * a count of the rest. A text the schema took has a character that is not blank, so it is never
 * blank once cut.
 */
const cutFindings = (findings: readonly StoredFinding[], most: number) => {
  const kept = findings
    .slice(0, most)
    .map(({ file, why, confidence: _confidence, ...finding }) => ({
      ...finding,
      ...(file === undefined ? {} : { file: cutFindingText(file) }),
      why: cutFindingText(why),
    }));
  return { kept, more: findings.length - kept.length };
};

/**
 * A plan review's findings with those that change the plan first, when an event cannot keep them all:
 * what is cut is then a note, not what its planner has to correct.
 */
const majorsFirst = (findings: readonly StoredFinding[]): readonly StoredFinding[] =>
  findings.length <= MOST_RECORDED_FINDINGS
    ? findings
    : findings.toSorted((a, b) => Number(changesPlan(b)) - Number(changesPlan(a)));

/** The summary of a findings stop whose findings are all under an agent's own folder. */
const everyUnderClaude = (summary: string): string =>
  `no brewer can change a file under ${ownFoldersNamed()}, and every finding of the round is under it: ${summary}`;

/**
 * What a findings route that used its `rounds` leaves open: the first findings of its
 * last round, cut, and a count of the rest. Every finding of the last round is open: no brewer has
 * disposed of it yet, and a Taster never raises a disposed finding again as it was, only a contest
 * of it, which stays open.
 */
const roundsOut = (rounds: number, findings: readonly StoredFinding[]): RoundsOut => {
  const { kept, more } = cutFindings(findings, MOST_OPEN_FINDINGS);
  return { rounds, open: kept, more };
};

/**
 * The latest attempt of the child `stepId` of a parallel group when it was blocked by findings it
 * has a route for.
 */
function blockedChild(
  batch: Batch,
  recipe: Recipe,
  stepId: string,
): Extract<Attempt, { phase: 'finished' }> | undefined {
  const step = batch.steps.get(stepId);
  const latest = step && latestAttempt(step);
  if (latest?.phase !== 'finished' || !onFindings(latest.outcome)) return undefined;
  // The batch goes on past survivors it only noted.
  if (latest.survivorsNoted === true) return undefined;
  return recipe.routesTo(stepId, 'findings') === undefined ? undefined : latest;
}

/**
 * The `children` of a parallel group the batch does not run again as it enters the group:
 * after a round back for findings, which a child blocked by them since the batch's
 * latest recipe choice or rewind shows, each child without `everyRound` whose latest attempt
 * succeeded with no finding; one that approved with minor findings runs again, as the round
 * answered them; none on any other entry. A plan's correction answers no minor finding, so a plan
 * lens that approved is kept with its notes, but none is once a person had the plan made again.
 * Beside Brett, the Taster alone is kept: after a round for survivors that changed only tests, which
 * the Taster of the tests read and found nothing in. That round answered none of its findings.
 */
function keptChildren(
  state: State,
  batch: Batch,
  recipe: Recipe,
  children: readonly string[],
): Set<string> {
  if (children.some((child) => reviewsPlan(recipe, child))) {
    if (plannedAfresh(batch, recipe, children)) return new Set();
    return new Set(
      children.filter((child) => !recipe.everyRound(child) && succeeded(batch, child)),
    );
  }
  const [first] = children;
  const beside = first === undefined ? undefined : reviewsOf(recipe, first);
  if (beside !== undefined) {
    const { taster } = beside;
    const tests = testsTasterOf(recipe);
    const read = tests !== undefined && foundNothing(batch, tests);
    const kept = read && !recipe.everyRound(taster) && onlyTestsSince(state, recipe, batch, taster);
    return new Set(kept ? [taster] : []);
  }
  const path = batch.path ?? [];
  const from = batch.runFrom ?? 0;
  const sentBack = children.some((child) => {
    const attempt = blockedChild(batch, recipe, child)?.attempt;
    const at = path.findIndex((ref) => ref.stepId === child && ref.attempt === attempt);
    return attempt !== undefined && at >= from;
  });
  if (!sentBack) return new Set();
  return new Set(
    children.filter((child) => !recipe.everyRound(child) && foundNothing(batch, child)),
  );
}

/** Whether no findings route of `children` scheduled the latest round of the step it goes back to. */
function plannedAfresh(batch: Batch, recipe: Recipe, children: readonly string[]): boolean {
  return children.every((child) => {
    const goto = recipe.routesTo(child, 'findings');
    const step = goto === undefined ? undefined : batch.steps.get(goto);
    const latest = step && latestAttempt(step);
    return !step || !latest || roundRouteOf(step, latest.attempt)?.why !== 'findings';
  });
}

/** Whether the latest attempt of `stepId` succeeded with no finding in its out doc. */
function foundNothing(batch: Batch, stepId: string): boolean {
  const step = batch.steps.get(stepId);
  const latest = step && latestAttempt(step);
  return (
    latest?.phase === 'finished' &&
    latest.outcome.kind === 'succeeded' &&
    (tastingOf(latest.outcome.output)?.findings.length ?? 0) === 0
  );
}

/** Whether the latest attempt of `stepId` succeeded. */
function succeeded(batch: Batch, stepId: string): boolean {
  const step = batch.steps.get(stepId);
  const latest = step && latestAttempt(step);
  return latest?.phase === 'finished' && latest.outcome.kind === 'succeeded';
}

/**
 * Whether the child `stepId` of a parallel group has ended: its latest attempt succeeded, or it
 * was blocked by findings it has a route for, whatever rounds are left, which its group decides
 * once every child ended, or by survivors the batch only noted, or a person skipped it. Every other
 * ending retries the child or makes the batch Stuck.
 */
function ended(batch: Batch, recipe: Recipe, stepId: string): boolean {
  const step = batch.steps.get(stepId);
  const latest = step && latestAttempt(step);
  return (
    succeeded(batch, stepId) ||
    blockedChild(batch, recipe, stepId) !== undefined ||
    (latest?.phase === 'finished' && latest.survivorsNoted === true) ||
    personDecided(batch, stepId)
  );
}

/** Whether a person skipped the stop of the latest attempt of `stepId`, or answered its findings. */
function personDecided(batch: Batch, stepId: string): boolean {
  const decided = batch.decided?.get(stepId);
  const step = batch.steps.get(stepId);
  return decided !== undefined && step !== undefined && latestAttempt(step)?.attempt === decided;
}

/**
 * Whether the plan lens step or group `stepId` reviews the batch's latest plan and nothing comes
 * after it: the plan then goes to its review by a person, whatever findings are left once the
 * rounds are used up.
 */
function reviewsLastPlan(batch: Batch, recipe: Recipe, stepId: string): boolean {
  const [first = stepId] = recipe.children(stepId) ?? [];
  if (!reviewsPlan(recipe, first)) return false;
  const next = recipe.after(batch, stepId);
  const plan = latestPlan(batch);
  return (
    next.kind === 'done' &&
    next.opens === undefined &&
    next.pullRequests.length === 0 &&
    plan !== undefined &&
    recipe.has(plan.stepId)
  );
}

/**
 * Ends the parallel group `group` once every child of it has ended: back once along
 * the route its children share when any of them was blocked by findings, from the first in the
 * recipe; Stuck with every such child's findings open when its rounds are used up, but on to a
 * person's review when they are of a plan (`reviewsLastPlan`); else on to the step after the group.
 * Brett and the Taster beside each other each have a route of their own (`settleReviews`).
 */
function settle(draft: Draft, batchId: string, group: string): void {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const children = recipe.children(group) ?? [];
  // Never past the group while an attempt of the batch runs: a sibling, or a child its recipe
  // dropped, whose finish then takes the batch on or makes it Stuck (`leftRecipe`).
  if ([...batch.steps.values()].some((step) => runningAttempt(step) !== undefined)) return;
  // A fix round whose pull request ended waits for no child that was cancelled at its start.
  const action = fixRoundEnded(batch) ? pullRequestRoute(recipe) : undefined;
  if (action !== undefined) {
    schedule(draft, batchId, action);
    return;
  }
  // A child the batch never scheduled joined the group after the batch entered it: its file
  // changed under the batch, and the group would wait for it with nothing in flight.
  const added = children.find((child) => !batch.steps.has(child));
  if (added !== undefined) {
    const summary = `the parallel group ${group} of recipe ${batch.recipe?.name} has a child ${added} the batch never scheduled: its file changed under the batch`;
    stick(draft, batchId, { kind: 'blocked', stepId: added, blockerKind: 'divergence', summary });
    return;
  }
  if (!children.every((child) => ended(batch, recipe, child))) return;
  const beside = recipe.reviews(group);
  if (beside !== undefined) {
    settleReviews(draft, batchId, group, beside);
    return;
  }
  const blocked = children.flatMap((child) => {
    const attempt = blockedChild(batch, recipe, child);
    return attempt === undefined ? [] : [{ child, attempt }];
  });
  const [first] = blocked;
  if (first === undefined) {
    continueAfter(draft, batchId, group);
    return;
  }
  const { outcome } = first.attempt;
  const reason = outcome.kind === 'failed' ? outcome.reason : '';
  const summary = reason.slice(blockedBy('findings').length);
  const findings = blocked.map(({ attempt }) => attempt.findings ?? { kept: [], more: 0 });
  const open = findings.flatMap(({ kept }) => kept);
  const kept = open.slice(0, MOST_OPEN_FINDINGS);
  const unrecorded = findings.reduce((sum, each) => sum + each.more, 0);
  const more = open.length - kept.length + unrecorded;
  const stuck = (said: string): StuckReason => ({
    kind: 'blocked',
    stepId: first.child,
    blockerKind: 'findings',
    summary: said,
    roundsOut: { rounds: recipe.rounds(batch, first.child, 'findings') ?? 0, open: kept, more },
  });
  // Every finding of the round is under an agent's own folder, which no brewer may change: a person
  // decides, with the route's rounds whatever they are, as a lone step's findings do. A finding the
  // event did not record has no path to read, so a round that left one out goes back.
  // A plan's planner can act on one, since it changes no file.
  if (unrecorded === 0 && allInClaudeFolder(open) && !reviewsPlan(recipe, first.child)) {
    stick(draft, batchId, stuck(everyUnderClaude(summary)));
    return;
  }
  const back = recipe.loopBack(batch, first.child, 'findings');
  if (back !== undefined) {
    const route = { from: first.child, why: 'findings' } as const;
    const docs = docsStepFor(recipe, first.child, findings);
    if (docs === undefined) goBack(draft, batchId, back, route);
    else schedule(draft, batchId, docs, { route });
    return;
  }
  if (reviewsLastPlan(batch, recipe, group)) {
    continueAfter(draft, batchId, group);
    return;
  }
  stick(draft, batchId, stuck(summary));
}

/** What the blocked attempt `attempt` of a step says it found, without the kind of its end. */
const summaryOf = ({ outcome }: Extract<Attempt, { phase: 'finished' }>): string =>
  outcome.kind === 'failed' ? outcome.reason.slice(blockedBy('findings').length) : '';

/** Whether no brewer may change any file the round `attempt` found something in. */
const allForPerson = ({ findings }: Extract<Attempt, { phase: 'finished' }>): boolean =>
  findings?.more === 0 && allInClaudeFolder(findings.kept);

/** Brett and the Taster of the parallel group that `stepId` is a child of, when it runs the two. */
function reviewsOf(recipe: Recipe, stepId: string): ReturnType<Recipe['reviews']> {
  const group = recipe.group(stepId);
  return group === undefined ? undefined : recipe.reviews(group);
}

/** The latest attempt of `stepId`, Brett or the Taster beside Brett, whose findings are open. */
const openFindings = (batch: Batch, recipe: Recipe, stepId: string) =>
  personDecided(batch, stepId) ? undefined : blockedChild(batch, recipe, stepId);

/**
 * Makes the batch Stuck on the findings of `stepId`, a child beside Brett or Brett itself, when no
 * round can answer them: its rounds are used up, or a person has to. Whether it did.
 */
function stickOnFindings(draft: Draft, batchId: string, stepId: string): boolean {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const attempt = openFindings(batch, recipe, stepId);
  if (attempt === undefined) return false;
  const forPerson = allForPerson(attempt);
  if (!forPerson && recipe.loopBack(batch, stepId, 'findings') !== undefined) return false;
  const { kept, more } = attempt.findings ?? { kept: [], more: 0 };
  const open = kept.slice(0, MOST_OPEN_FINDINGS);
  const summary = summaryOf(attempt);
  stick(draft, batchId, {
    kind: 'blocked',
    stepId,
    blockerKind: 'findings',
    summary: forPerson ? everyUnderClaude(summary) : summary,
    roundsOut: {
      rounds: recipe.rounds(batch, stepId, 'findings') ?? 0,
      open,
      more: kept.length - open.length + more,
    },
  });
  return true;
}

/**
 * Where the survivors the Brett step `brett` ended on go back to; none when it has none, only noted
 * them, a round dismissed each of them, it has no round left, or a person skipped them or has to
 * answer them.
 */
function survivorsBack(batch: Batch, recipe: Recipe, brett: string): string | undefined {
  const attempt = openFindings(batch, recipe, brett);
  if (attempt === undefined || allForPerson(attempt)) return undefined;
  const survivors = survivorsOf(attempt.mutants);
  const dismissed = new Set(dismissedSurvivorsOf(batch, brett).map(editOf));
  if (survivors.length > 0 && survivors.every((each) => dismissed.has(editOf(each)))) {
    return undefined;
  }
  return recipe.loopBack(batch, brett, 'findings');
}

/**
 * Sends the survivors the Brett step `brett` ended on back along its route, with the Taster `beside`
 * it whose findings wait for that round, if any. Whether it did (`survivorsBack`).
 */
function sendSurvivors(draft: Draft, batchId: string, brett: string, beside?: string): boolean {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const back = survivorsBack(batch, recipe, brett);
  if (back === undefined) return false;
  goBack(draft, batchId, ranPastTestFirst(recipe, batch, brett) ?? back, {
    from: brett,
    why: 'findings',
    ...(beside === undefined ? {} : { beside }),
  });
  return true;
}

/** Sends the findings of `taster`, the Taster beside Brett, back along its route. */
function sendTaster(draft: Draft, batchId: string, taster: string): void {
  if (stickOnFindings(draft, batchId, taster)) return;
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const round = blockedChild(batch, recipe, taster)?.findings ?? { kept: [], more: 0 };
  const back = recipe.loopBack(batch, taster, 'findings');
  if (back === undefined) throw new Error(`step ${taster} has no findings to send back`);
  sendFindings(draft, batchId, back, { from: taster, why: 'findings' }, round);
}

/** Whether every finding of `taster`, the Taster beside Brett, names a doc: the docs step's. */
function onlyDocsFound(recipe: Recipe, batch: Batch, taster: string): boolean {
  const { kept = [], more = 0, ofDocs } = blockedChild(batch, recipe, taster)?.findings ?? {};
  return docsStepFor(recipe, taster, [{ kept, more, ofDocs }]) !== undefined;
}

/**
 * Sends back the findings of the Taster beside Brett that waited for attempt `attempt` of `stepId`,
 * which answered the survivors in the Gauger's place, as test-first is off. Findings that all name a
 * doc wait for the docs step when that attempt committed, so its commits are checked on the way.
 * Whether it sent them.
 */
function sendWaitingTaster(
  draft: Draft,
  batchId: string,
  stepId: string,
  attempt: number,
): boolean {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const step = batch.steps.get(stepId);
  const done = step?.attempts.get(attempt);
  if (step === undefined || done === undefined || recipe.proven(stepId)) return false;
  const waiting = besideRound(batch, stepId);
  if (waiting === undefined) return false;
  if (committed(step, done) && onlyDocsFound(recipe, batch, waiting)) return false;
  sendTaster(draft, batchId, waiting);
  return true;
}

/**
 * Ends the parallel group `group` of Brett and one Taster on the one tree both judged. Survivors go
 * back first, along Brett's route: their round adds tests to the code as it is, so nothing it does
 * is lost to the Taster's round, which follows it before the checks run again. Without survivors
 * the Taster's findings go back at once. Findings no round can answer stop the batch before either.
 * What a person skipped or answered of one child sends nothing back (`openFindings`).
 */
function settleReviews(
  draft: Draft,
  batchId: string,
  group: string,
  { brett, taster }: { brett: string; taster: string },
): void {
  if (stickOnFindings(draft, batchId, taster)) return;
  const batch = draft.batch(batchId);
  const found = openFindings(batch, recipeOf(draft, batch), taster) !== undefined;
  if (sendSurvivors(draft, batchId, brett, found ? taster : undefined)) return;
  if (found) sendTaster(draft, batchId, taster);
  else if (!stickOnFindings(draft, batchId, brett)) continueAfter(draft, batchId, group);
}

/**
 * Goes on past the stop of `stepId` a person skipped, when that is Brett or the Taster beside Brett,
 * or the round that answers `from`, one of the two. Each judges on its own, so a skip of one skips
 * nothing of the other: the other runs when the stop ended it early, and what it found goes back.
 * Whether it did.
 */
function skipBeside(draft: Draft, batchId: string, stepId: string, from: string): boolean {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const group = recipe.group(from);
  const beside = reviewsOf(recipe, from);
  if (group === undefined || beside === undefined) return false;
  // The round of `from` had its findings; survivors that had none yet still get theirs.
  if (stepId !== from) {
    return from === beside.taster && sendSurvivors(draft, batchId, beside.brett);
  }
  const other = from === beside.brett ? beside.taster : beside.brett;
  if (ended(batch, recipe, other)) settleReviews(draft, batchId, group, beside);
  else resumeChildren(draft, batchId, group, from);
  return true;
}

/**
 * The recipe's docs step, when the round of `from` found something and every finding of `rounds`
 * (one per step that was blocked) names a doc, and the docs step comes before `from`: the findings
 * go there, not to the route's step. The docs step is scheduled whatever it skipped on the way.
 */
function docsStepFor(
  recipe: Recipe,
  from: string,
  rounds: readonly {
    kept: readonly unknown[];
    more: number;
    ofDocs?: readonly number[] | undefined;
  }[],
): string | undefined {
  const { docs } = recipe;
  if (docs === undefined || recipe.steps.indexOf(docs) > recipe.steps.indexOf(from)) {
    return undefined;
  }
  const only = rounds.every(
    ({ kept, more, ofDocs = [] }) => more === 0 && ofDocs.length === kept.length,
  );
  return only && rounds.some(({ kept }) => kept.length > 0) ? docs : undefined;
}

/**
 * Schedules again every other child of the group `stepId` is a child of that has not ended, so a
 * retry or an answer resumes the group where it stood. A child a limit's Stuck stopped is
 * scheduled as a retry, so it resumes its session.
 */
function resumeGroup(draft: Draft, batchId: string, stepId: string): void {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  const group = recipe.group(stepId);
  if (group !== undefined) resumeChildren(draft, batchId, group, stepId);
}

/** Schedules again every child of `group` that has not ended, but `except` (`resumeGroup`). */
function resumeChildren(draft: Draft, batchId: string, group: string, except?: string): void {
  const batch = draft.batch(batchId);
  const recipe = recipeOf(draft, batch);
  for (const child of recipe.children(group) ?? []) {
    if (child !== except && !ended(batch, recipe, child)) {
      const step = batch.steps.get(child);
      const latest = step && latestAttempt(step);
      const limited = latest?.phase === 'started' && latest.limitStopped === true;
      schedule(draft, batchId, child, {
        ...inRewound(batch, child),
        ...(limited ? { retry: true } : {}),
      });
    }
  }
}

/**
 * The mark of an attempt scheduled in place of the latest of `stepId`, when that is in the round a
 * rewind or a person's fix answer scheduled: it stays in it, and gets its note.
 */
function inRewound(batch: Batch, stepId: string): { rewound?: true } {
  const step = batch.steps.get(stepId);
  const latest = step === undefined ? undefined : latestAttempt(step);
  return latest !== undefined &&
    (inRewindRound(batch, stepId, latest.attempt) || inFixRound(batch, stepId, latest.attempt))
    ? { rewound: true }
    : {};
}

/**
 * Makes the batch Stuck with the options its reason offers and a reminder. A blocked reason says
 * where its skip goes, from the same rule the skip applies.
 */
function stick(draft: Draft, batchId: string, reason: StuckReason): void {
  let stuck = reason;
  if (reason.kind === 'blocked') {
    const batch = draft.batch(batchId);
    const goesTo = skipsTo(recipeOf(draft, batch), batch, reason.stepId);
    if (goesTo !== undefined) stuck = { ...reason, skipsTo: goesTo };
  }
  // No session corrects a scope: it is approved, or scoped again.
  const scoped = atScope(stuck, draft.batch(batchId));
  draft.push({
    type: 'batch.stuck',
    batchId,
    reason: stuck,
    options: stuckOptions(stuck).filter((option) => !scoped || option !== 'lauter'),
    remindAt: draft.after(draft.context.reminderMs),
    at: draft.after(0),
  });
}

function requireLane(batch: Batch, what: string, allowed: readonly Lane['kind'][]): Batch {
  const refusal = laneRefusal(batch, what, allowed);
  if (refusal !== undefined) throw new Refusal(refusal);
  return batch;
}

/** The Stuck lane of a batch `what` needs Stuck; refused, naming the lane it is in, when not. */
function requireStuck(batch: Batch, what: string): Extract<Lane, { kind: 'stuck' }> {
  if (batch.lane.kind !== 'stuck') throw new Refusal(notAllowed(batch, what, ['stuck']));
  return batch.lane;
}

function requireOffer(batch: Batch, option: StuckOption): void {
  if (batch.lane.kind === 'stuck' && !batch.lane.options.includes(option)) {
    throw new Refusal(`batch ${batch.id} does not offer ${option}`);
  }
}

/** The Stuck lane of `batch`, when it is Stuck and offers `option`. */
function stuckLane(batch: Batch, option: StuckOption): Extract<Lane, { kind: 'stuck' }> {
  const { lane } = batch;
  if (lane.kind !== 'stuck') throw new Refusal(notAllowed(batch, option, ['stuck']));
  requireOffer(batch, option);
  return lane;
}

function recipeIn(recipes: Recipes, name: string): Recipe {
  const recipe = recipes.find(name);
  if (recipe === undefined) throw new Refusal(`the Brewery has no recipe ${name}`);
  return recipe;
}

/** Refuses a step the batch's recipe does not have: its file changed under the batch. */
function requireStep(draft: Draft, batch: Batch, stepId: string): void {
  if (!recipeOf(draft, batch).has(stepId)) {
    throw new Refusal(`recipe ${batch.recipe?.name} has no step ${stepId}`);
  }
}

function recipeOf(draft: Draft, batch: Batch): Recipe {
  if (batch.recipe === undefined) throw new Refusal(`batch ${batch.id} has no recipe`);
  return recipeIn(draft.recipes(batch.id), batch.recipe.name);
}

/**
 * A person's pause of an order, or with no order of the whole Brewery: it holds any
 * order with a batch that has not ended, and replaces an earlier pause of the same order.
 */
function pause(draft: Draft, command: Extract<Command, { kind: 'pause' }>): void {
  const { order, by, via, why, stopAt } = command;
  if (order !== undefined) {
    const live = batchesOf(draft, order, 'pause').some((batch) =>
      nonTerminal.includes(batch.lane.kind),
    );
    if (!live) {
      throw new Refusal(
        `there is no batch of ${orderSaid(draft.state, order)} that has not ended to pause`,
      );
    }
  }
  draft.push({
    type: 'order.paused',
    ...(order === undefined ? {} : { order: { ...order } }),
    by,
    via,
    ...(why === undefined ? {} : { why }),
    ...(stopAt === undefined ? {} : { stopAt: stopAt.at.toISOString(), zone: stopAt.zone }),
  });
}

/**
 * The batches of `order` that a person's pause or stop (`verb`) names: its own and its
 * sub-orders'. A sub-order is refused with the order to name instead, since its batches are that
 * order's; the command layer reads a claimed order's number as its target issue first.
 */
function batchesOf(draft: Draft, order: OrderRef, verb: 'pause' | 'stop'): Batch[] {
  const { state } = draft;
  const name = orderSaid(state, order);
  const subOrder = order.repo === undefined ? state.subOrders.get(order.issue) : undefined;
  if (subOrder !== undefined) {
    throw new Refusal(`${name} is a sub-order of #${subOrder.order}; ${verb} #${subOrder.order}`);
  }
  const key = orderKey(order);
  return [...state.batches.values()].filter(
    (batch) => orderKey(orderOfBatch(state, batch)) === key,
  );
}

/**
 * A person's stop of an order: each of its brewing batches goes Stuck at the first step
 * with an attempt under way, so its attempts are abandoned and the driver stops their
 * runs, and a retry schedules that step again; in a parallel group it resumes the other children.
 */
function stop(draft: Draft, command: Stop): void {
  const { order, by, via, why } = command;
  const stops = batchesOf(draft, order, 'stop').flatMap((batch) => {
    if (batch.lane.kind !== 'brewing') return [];
    const stepId = [...batch.steps.values()].find((step) => attemptsUnderWay(step).length > 0)?.id;
    return stepId === undefined ? [] : [{ batchId: batch.id, stepId }];
  });
  if (stops.length === 0) {
    throw new Refusal(`there is no brewing batch of ${orderSaid(draft.state, order)} to stop`);
  }
  for (const { batchId, stepId } of stops) {
    stick(draft, batchId, {
      kind: 'stopped',
      stepId,
      by,
      via,
      ...(why === undefined ? {} : { why }),
    });
  }
}

/**
 * Lifts a pause: an order's, or with no order every one. Each scheduled attempt that had
 * not started in a batch it lifts gets a new deadline from its step, as if just scheduled.
 */
function lift(draft: Draft, command: Extract<Command, { kind: 'continue' }>): void {
  const { order, by, via } = command;
  const { pauses } = draft.state;
  if (order === undefined) {
    if (pauses.all === undefined && pauses.orders.size === 0) {
      throw new Refusal('nothing is paused');
    }
  } else if (pauses.all !== undefined) {
    throw new Refusal(
      `the whole Brewery is paused: foedrum continue --all lifts it, ${orderSaid(draft.state, order)} with it`,
    );
  } else if (!pauses.orders.has(orderKey(order))) {
    throw new Refusal(`${orderSaid(draft.state, order)} is not paused`);
  }
  const held = [...draft.state.batches.values()].filter(
    (batch) => pauseOf(draft.state, batch) !== undefined,
  );
  draft.push({
    type: 'order.continued',
    ...(order === undefined ? {} : { order: { ...order } }),
    by,
    via,
  });
  for (const { id } of held) rescheduleWaiting(draft, id);
}

/**
 * Gives each scheduled attempt of `batchId` that has not started a new deadline from its step, as
 * if just scheduled, when the batch is brewing and no pause holds it: when a person continues it,
 * or a driver first takes it. With `delayMs`, as if scheduled that much later.
 */
function rescheduleWaiting(draft: Draft, batchId: string, delayMs = 0): void {
  const batch = draft.batch(batchId);
  if (pauseOf(draft.state, batch) !== undefined || batch.lane.kind !== 'brewing') return;
  const recipe = batch.recipe && draft.recipes(batchId).find(batch.recipe.name);
  for (const [stepId, step] of batch.steps) {
    if (recipe === undefined) continue;
    // A plan lens its recipe file dropped waits as long as a lens left, so that it starts, ends with
    // no brewer and leaves its group. Any other step the file dropped keeps its deadline: the recipe
    // cannot give it another.
    const group = lensGroupLeft(batch, recipe, stepId);
    const timed = recipe.has(stepId)
      ? stepId
      : group === undefined
        ? undefined
        : recipe.children(group)?.[0];
    if (timed === undefined) continue;
    // The step's latest attempt, and each prove attempt, which run side by side.
    for (const each of attemptsUnderWay(step)) {
      if (each.phase !== 'scheduled') continue;
      draft.push({
        type: 'step.rescheduled',
        batchId,
        stepId,
        attempt: each.attempt,
        deadlineAt: draft.after(delayMs + recipe.deadlineMs(timed)),
      });
    }
  }
}

/**
 * Holds the deadline of a started attempt as its wait begins, and moves it on by the time it
 * waited as the wait ends.
 */
function evaluationWait(
  draft: Draft,
  { batchId, stepId, attempt, waiting }: Extract<Command, { kind: 'evaluation_wait' }>,
): void {
  const current = started(draft.batch(batchId), stepId, attempt);
  const { now } = draft.context;
  const since = current.waitingSince ?? now.toISOString();
  const waited = waiting ? 0 : now.getTime() - Date.parse(since);
  draft.push({
    type: 'step.rescheduled',
    batchId,
    stepId,
    attempt,
    deadlineAt: new Date(Date.parse(current.deadlineAt) + waited).toISOString(),
    ...(waiting ? { waitingSince: since } : {}),
  });
}

/** Gives the scheduled attempt a check slot was given a deadline from now. */
function rescheduleCheck(
  draft: Draft,
  { batchId, stepId, attempt }: Extract<Command, { kind: 'check_slot' }>,
): void {
  const batch = draft.batch(batchId);
  const current = batch.steps.get(stepId)?.attempts.get(attempt);
  // The recipe the attempt was scheduled under, which a later choice does not change.
  // The fold refuses the event for an attempt that is not waiting to start.
  const named =
    current?.recipe === undefined ? undefined : draft.recipes(batchId).find(current.recipe);
  const recipe = named?.has(stepId) === true ? named : recipeOf(draft, batch);
  draft.push({
    type: 'step.rescheduled',
    batchId,
    stepId,
    attempt,
    deadlineAt: draft.after(recipe.deadlineMs(stepId)),
  });
}

/**
 * Whether the end of an attempt the driver stopped as its batch's pause reached its stopAt
 * is recorded as the pause's: it counts against no retry. The driver's flag decides,
 * not the pause's state when the end is recorded, so a continue or a new pause that lands between
 * the stop and the end spends no retry either. Only a cancelled end can be the pause's.
 */
function stoppedByPause(draft: Draft, command: Extract<Command, { kind: 'finish' }>): true {
  const { batchId, stepId, attempt, ending } = command;
  if (ending.kind !== 'cancelled') {
    const name = attemptName(draft.batch(batchId), stepId, attempt);
    throw new Refusal(`${name} was not stopped by a pause: it ended ${ending.kind}`);
  }
  return true;
}

/**
 * `batch` with the attempts of `stepId` that prove another proposal or another source than
 * `attempt`, or the same ones for an earlier round of its list, left out: the prove attempts of
 * one step run side by side, and each rule on each source has retries of its own in each round.
 */
function ofSameProof(batch: Batch, recipe: Recipe, stepId: string, attempt: number): Batch {
  const step = batch.steps.get(stepId);
  const proof = step?.attempts.get(attempt)?.proof;
  if (step === undefined || proof === undefined) return batch;
  const own = [...step.attempts].filter(
    ([, each]) =>
      each.proof?.proposal === proof.proposal &&
      sameSource(each.proof.source, proof.source) &&
      inListRound(batch, recipe, stepId, each),
  );
  return { ...batch, steps: new Map(batch.steps).set(stepId, { ...step, attempts: new Map(own) }) };
}

/** The losses to a stopped driver in a row that count against no retry; the next ones count. */
const MAX_UNCOUNTED_LOSSES = 2;

/**
 * `batch` as a recipe counts the attempts of `stepId`: without those a pause stopped, those a
 * Stuck abandoned before they started, those a person's stop abandoned, whether their end was
 * recorded or not, those that never ran, those lost because their driver stopped until the step
 * has lost two in a row, the resume of one of those that claude could not set up, those that moved
 * on to a backup, and a resume on a backup that could not be made.
 */
function countedAttempts(batch: Batch, stepId: string): Batch {
  const step = batch.steps.get(stepId);
  if (step === undefined) return batch;
  // Any attempt that is not such a loss ends the run of them.
  let lossesInARow = 0;
  // Nor does one a Stuck abandoned before it started, a wait for a session's too.
  const attempts = [...step.attempts].filter(([, attempt]) => {
    // Before the losses are counted: an attempt that never ran ends no run of them.
    if (unreached(attempt)) return false;
    const lost = attempt.phase === 'finished' && lostToStoppedDriver(attempt.outcome);
    lossesInARow = lost ? lossesInARow + 1 : 0;
    return (
      attempt.stopped !== true &&
      (attempt.phase === 'finished'
        ? attempt.paused !== true &&
          attempt.movedOn !== true &&
          (!lost || lossesInARow > MAX_UNCOUNTED_LOSSES) &&
          !unresumedAfterDriverStop(step, attempt) &&
          !unresumedOnAnotherAgent(step, attempt)
        : attempt.phase !== 'scheduled' || attempt.abandoned !== true)
    );
  });
  if (attempts.length === step.attempts.size) return batch;
  const counted: Step = { ...step, attempts: new Map(attempts) };
  return { ...batch, steps: new Map(batch.steps).set(stepId, counted) };
}

/** The latest batch of sub-order `issue`'s order, which a person's record of it goes under and rack archives it with. */
export function orderBatchOf(state: State, issue: number): string {
  const order = state.subOrders.get(issue)?.order;
  const batchId = order === undefined ? undefined : state.orders.get(order)?.batchIds.at(-1);
  // The fold gives every sub-order an order with a batch: none would be a broken state.
  if (batchId === undefined) throw new Error(`sub-order #${issue}'s order has no batch`);
  return batchId;
}
