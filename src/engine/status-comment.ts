// The status comment of a batch of a Brewery issue (docs/design/humans/github.md): its text
// rendered from the folded state alone, and its edits as revisions in the ledger,
// `[batchId, "status.<n>"]`, each found by its marker on the Brewery's own comment before it is
// applied.

import { passed, settleReadings, shortCommand, testsFailing } from '../checks/gravity.ts';
import type { IsCommit } from '../formats/secrets.ts';
import {
  type CoverageListing,
  type GravityReading,
  type PlanBlocker,
  type RoundsOut,
  reviewName,
  type StuckOption,
  type StuckReason,
  type Surface,
  type WaitCondition,
} from '../schemas/events.ts';
import { finingOf, gaugeOf, labTechOf, OutDocAssumptions, tastingOf } from '../schemas/out-doc.ts';
import { planOf } from '../schemas/plan.ts';
import { ChosenBy } from '../schemas/recipe.ts';
import type { MergeBrief } from '../schemas/status-comment.ts';
import { MAX_REFUSED, type SensitiveFiles } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { followedPullRequests } from './approved-plan.ts';
import {
  type BatchState,
  batchState,
  type DoneHow,
  readyWords,
  stateWords,
  subOrdersDoneWords,
  waitingWords,
} from './batch-state.ts';
import {
  BROKEN_QUESTION,
  type BrokenReason,
  replaceable,
  waitsForAsker,
} from './broken-project.ts';
import type { MarkedComment } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { calledAs } from './claim-orders.ts';
import { commentRevisions, cutForComment, type DueRevision } from './comment-revisions.ts';
import { code, longest, shortSha } from './comment-text.ts';
import { decisionLines } from './decision-lines.ts';
import type { DriverEffects } from './driver.ts';
import {
  type Batch,
  baseChecksOn,
  batchEnded,
  type Input,
  type Pause,
  type State,
  stuckOnFailing,
} from './fold.ts';
import { handoversOf } from './handover.ts';
import { groupedLabel } from './issue-claims.ts';
import { keptRound } from './lens-rounds.ts';
import { awaitingOf, namedIn } from './merge-after.ts';
import { briefLine } from './merge-brief.ts';
import { mergeWaits, type Unready, unreadyOnTap, unreadyWords } from './merge-wait.ts';
import { type FiledLeftovers, filedLeftovers } from './mutants-cap.ts';
import { unreportedLine, unreportedOf } from './named-tests.ts';
import { changesText, issueUrl } from './order-changes.ts';
import { batchRows, type SubOrderRow } from './order-end.ts';
import { orderEnd } from './order-end-rows.ts';
import { cleanedWhat, cleaningLines, SECRET_TO_DO, secretLines } from './order-secrets.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { stopAtText } from './pauses.ts';
import { plainWithin } from './plain-within.ts';
import { allSubIssues, atGate, planApproval } from './plan-applied.ts';
import { planWaits, waitsFor } from './plan-waits.ts';
import { checkPassed } from './pr-checks.ts';
import { type FiledIssue, filedIssues, latestSucceeded } from './pre-existing-issues.ts';
import { proofStepLink } from './proof.ts';
import {
  answerer,
  changeText,
  digestOf,
  findingText,
  headNotPushed,
  knownCommits,
  latestBody,
  latestPush,
  leftOpenLines,
  openedPullRequest,
  openOf,
  testFirstOffText,
  unlinked,
} from './pull-request.ts';
import { claimedPullRequestUrl } from './pull-request-claims.ts';
import { shownPause } from './pull-request-fix.ts';
import { type PairConflict, pairsOf } from './pull-request-pairs.ts';
import { counted, engineParts, receiptLinesOf, receiptParts, totalParts } from './receipt.ts';
import type { Recipe, Recipes } from './recipes.ts';
import { reviewedAt, scopeAt, scopeLines } from './scope-review.ts';
import { resumedAfterOverrun, unreached } from './session-resume.ts';
import { type Repositories, recipesFor } from './shelf.ts';
import { stateText, type VisibilityOf } from './sibling-pull-requests.ts';
import { pastBySkip, pastLine } from './skip-past.ts';
import { outDocLink, outDocPlace } from './state-branch.ts';
import { filesHeading, statusFileLines } from './step-file-lines.ts';
import { type Remedy, remediesFor } from './stop-history.ts';
import {
  answerFormsOf,
  cannotTellText,
  decidesWhat,
  findingsAnswer,
  forAPersonHeading,
  latestFirst,
  leftForPerson,
  listsProposals,
  optionDoes,
  PUSH_AGAIN,
  ROUTING_DOES,
  stuckLines,
  takes,
  verdictAt,
} from './stuck-text.ts';
import { plainReason } from './supervisor.ts';
import { mutantLines, notedSurvivors, unjudgedTexts } from './survivors.ts';
import { decider, deciderBy, deciderVia, typedByBarkeeper } from './typed-by.ts';
import { utcMinute } from './wall-clock.ts';

/**
 * What the status comment says of a pull request's merge brief: the current one, or the open pull
 * request that has none, with the brief of its head that no longer holds.
 */
export type BriefLine = MergeBrief | { pullRequest: string; held?: MergeBrief };

/** The status comments on the code host, as the Brewery's own identity sees and makes them. */
export interface StatusComments {
  /** The Brewery's own comment on the issue whose body ends with `marker`: its id and body. */
  find(
    repo: string,
    issue: number,
    marker: string,
    signal?: AbortSignal,
  ): Promise<{ id: number; body: string } | undefined>;
  /** The body of the comment `comment`, or undefined when it is gone or not the Brewery's own. */
  read(repo: string, comment: number, signal?: AbortSignal): Promise<string | undefined>;
  /** Comments on the issue; the new comment's id. */
  create(repo: string, issue: number, body: MarkedComment, signal?: AbortSignal): Promise<number>;
  /** Replaces the body of `comment`; `gone` when it was deleted. */
  edit(
    repo: string,
    comment: number,
    body: MarkedComment,
    signal?: AbortSignal,
  ): Promise<'edited' | 'gone'>;
}

/**
 * How much of such a text is read for secrets: what can be shown, and room past it for
 * a match that starts there, so a token cut at `longest` is still found whole.
 */
const scanned = 1_000;
/**
 * How long an option of a question may be in the comment, after escaping: a learning list's proposal
 * whole (up to 620 characters), its five sources with up to three handover lines each cut at 160
 * characters, and the count of more sources, about 3,400 characters.
 * The options shown of all its questions share `optionsBudget`, so the comment stays within GitHub's
 * limit however many there are: at most 100, each with at least 300 characters.
 */
const longestOption = 4_000;
const optionsBudget = 30_000;
/** How many assumptions of one step the comment shows, beside each report left out. */
const mostAssumptions = 10;
/** How many questions of a batch Stuck for input the comment shows, and options of each. */
const mostQuestions = 10;
const mostOptions = 10;

/** `text` as `plainWithin` shows it, within the longest a text may be. */
export const plain = (text: string): string => plainWithin(text, longest);

/** Who did something, as the comments name them: the login gh uses, else "a person", as plain text. */
export const person = (login: string | undefined): string => plain(answerer(login));

/**
 * Who a public text names for a review: GitHub's own login, and for a send-back's note, whose `by`
 * is the terminal's user name, the login gh uses.
 */
export const reviewer = (
  { by, via }: { by: string; via?: Surface | undefined },
  login: string | undefined,
): string => (via === undefined ? plain(by) : decider(person(login), via));

/**
 * What the status comment and `foedrum stuck` recommend when a findings route ran out of rounds,
 * until the analyse recipe can plan the order again itself.
 */
export const STEP_BACK = 'Another round is unlikely to help: plan the order again, or split it.';

/**
 * What a person does with a plan that waits for its review: `command` writes a command
 * as the reader shows it.
 */
export const planNextStep = (called: string, command: (text: string) => string): string =>
  `read the plan and its assumptions; sign it off with ${command(`foedrum approve ${called}`)}, correct it in a session with ${command(`foedrum lauter ${called}`)}, plan it again with ${command(`foedrum retry ${called}`)}, or end it with ${command(`foedrum cancel ${called}`)}.`;

/** What a person does with a pilot's scope that waits for its review. */
const scopeNextStep = (called: string, command: (text: string) => string): string =>
  `read the scope's points; sign it off with ${command(`foedrum approve ${called}`)}, scope it again with ${command(`foedrum retry ${called}`)}, or end it with ${command(`foedrum cancel ${called}`)}.`;

/** The next step of a review of attempt `ref`: a plan's or a pilot's scope's. */
export const reviewNextStep = (batch: Batch, ref: { stepId: string; attempt: number }) =>
  scopeAt(batch, ref) === undefined ? planNextStep : scopeNextStep;

/** What a person does with a batch that waits at a human gate. */
export const gateNextStep = (called: string, command: (text: string) => string): string =>
  `go on with ${command(`foedrum approve ${called}`)}, or end it with ${command(`foedrum cancel ${called}`)}.`;

/**
 * An option as a line offers it: its name, under a comment that says its number, or the whole command
 * for a batch a number would not reach.
 */
const optionOffered = (option: string, called: string, batchId: string): string =>
  called === batchId ? `foedrum ${option} ${called}` : option;

/**
 * The options that get a Stuck batch moving again, but for an answer and a plan's review: what each
 * takes after the batch's number is `takes` and what it does is `optionDoes`.
 */
const movingOptions = ['retry', 'skip', 'recipe', 'rewind', 'cancel'] as const;

const isMovingOption = (option: StuckOption): option is (typeof movingOptions)[number] =>
  (movingOptions as readonly string[]).includes(option);

/** The options of a plan's review that `planNextStep` names. */
const planCommands: ReadonlySet<string> = new Set(['approve', 'lauter', 'retry', 'cancel']);

/**
 * The text of the `Next:` line of a plan that waits for its review, in the status comment and the
 * plan comment alike: `planNextStep`, then the lane's `options` it does not name. A pilot's scope
 * has its `scopeNextStep` instead.
 */
export const planNextLine = (
  called: string,
  options: readonly string[],
  batchId: string,
  nextStep = planNextStep,
): string => {
  const others = options.filter((option) => !planCommands.has(option));
  const also =
    others.length === 0
      ? ''
      : ` Its other ${others.length === 1 ? 'option' : 'options'}: ${others.map((option) => code(optionOffered(option, called, batchId))).join(', ')}.`;
  return `Next: ${nextStep(called, code)}${also}`;
};

/** `rounds` rounds of a findings route, in words. */
export const roundsText = (rounds: number): string =>
  `${rounds} ${rounds === 1 ? 'round' : 'rounds'}`;

/**
 * A text a brewer wrote at `stepId` as one plain line of at most `most` characters, or a fixed line
 * when it looks like a secret; `cut` shortens a text that does not, before it is escaped.
 */
type Told = (text: string, stepId: string, most?: number, cut?: (text: string) => string) => string;

/** How long an answer is on the path. */
const mostAnswer = 40;
/** How long a failed attempt's reason is on the path. */
const mostReason = 48;

/**
 * `text` without its parenthesised parts, nested ones in them, and the space before each: one pass,
 * so a reason a brewer shaped costs no more than its length. A parenthesis never closed would take
 * the rest with it, so then `text` stays whole.
 */
const withoutParentheses = (text: string): string => {
  let kept = '';
  let depth = 0;
  for (const char of text) {
    if (char === '(') {
      if (depth === 0) kept = kept.trimEnd();
      depth++;
    } else if (char === ')' && depth > 0) depth--;
    else if (depth === 0) kept += char;
  }
  return depth === 0 ? kept : text;
};

/**
 * A failed attempt's reason as the path says it: its first clause, the one the engine starts
 * each reason with, without a parenthesised command when it is too long, cut at a word.
 */
const reasonClause = (reason: string): string => {
  const [clause = reason] = reason.split(': ');
  return clauseWithin(clause);
};

/** A clause within `mostReason`: without a parenthesised part when it is too long, cut at a word. */
const clauseWithin = (clause: string): string => {
  if (clause.length <= mostReason) return clause;
  const bare = withoutParentheses(clause);
  if (bare.length <= mostReason) return bare;
  const cut = bare.slice(0, mostReason - 1);
  const word = cut.lastIndexOf(' ');
  return `${word > 0 ? cut.slice(0, word) : cut}…`;
};

/**
 * A URL as an autolink of its normalized form: the schema keeps the text it was given, and `new URL`
 * encodes the spaces and angle brackets that would let the rest of it render as Markdown.
 */
export const link = (url: string): string => `<${new URL(url).href}>`;

/**
 * A URL behind Foedrum's own `text`, as an out doc's place on the state branch: the URL in angle
 * brackets inside the parentheses, so a `)` or a space in it cannot end the link early.
 */
export const labelled = (text: string, url: string): string => `[${plain(text)}](${link(url)})`;

const waitText = (on: WaitCondition): string => {
  switch (on.kind) {
    case 'merge':
      return `the merge of ${link(on.pullRequest)}`;
    case 'release':
      return `a release of ${plain(on.package)} ${plain(on.minVersion)} or later in ${plain(on.repo)}`;
    case 'sibling':
      return `the batch ${code(on.batchId)}`;
    default:
      return on satisfies never;
  }
};

/**
 * The command that opens the session a batch waits for: `foedrum brew` of its issue, as
 * `calledAs` names it, in a terminal, taking the batch from the driver that parked it.
 */
export const sessionCommand = (called: string): string => `foedrum brew ${called} --take`;

const stuckText = (
  reason: StuckReason,
  told: Told,
  called: string,
  batch: Batch,
  login: string | undefined,
  planComment?: string,
): string => {
  const { repo, issue } = batch;
  switch (reason.kind) {
    case 'needs_input':
      return `${code(reason.stepId)} needs input`;
    case 'blocked':
      return `${code(reason.stepId)} is blocked (${reason.blockerKind}): ${told(reason.summary, reason.stepId)}`;
    // How many times the step ran in all, which the round's count in the reason is not.
    case 'attempts_exhausted': {
      const ran = batch.steps.get(reason.stepId)?.attempts.size ?? reason.attempts;
      return `${code(reason.stepId)} ran ${ran} time${ran === 1 ? '' : 's'} in all and has no attempt left; the last: ${told(plainReason(reason.lastReason), reason.stepId)}`;
    }
    case 'deadline_passed':
      return `${code(reason.stepId)} passed its deadline of ${utcMinute(reason.deadlineAt)}`;
    case 'waiting_for_session':
      return `${code(reason.stepId)} waits for its session: run ${code(sessionCommand(called))} in a terminal`;
    // What failed and since when, never blaming the batch: an outage fails it too.
    case 'failing':
      return `${code(reason.stepId)} could not go on: the ${reason.pass} pass has failed since ${utcMinute(reason.since)}: ${told(reason.summary, reason.stepId)}`;
    case 'stalled':
      return `${code(reason.stepId)} stalled: no line from claude since ${utcMinute(reason.lastProgressAt)}`;
    case 'routing':
      return `no recipe was chosen by its routing deadline, ${utcMinute(reason.deadlineAt)}`;
    // A check's name and link are whoever runs CI's words, shown as plain text and a link.
    case 'pull_request_failed': {
      const after = `after ${roundsText(reason.rounds)}`;
      // The check's name and command are the Brewery's configuration.
      if (
        reason.cause !== undefined &&
        reason.cause.kind !== 'rerun' &&
        reason.cause.kind !== 'no_rerun' &&
        reason.cause.kind !== 'no_runner'
      ) {
        // The files are the repository's names.
        if (reason.cause.kind === 'conflict') {
          const { branch, tip, files } = reason.cause;
          return `${code(reason.stepId)}: ${link(reason.pullRequest)} conflicts with ${code(branch)} at ${code(shortSha(tip))} ${after}: ${files.map(plain).join(', ')}`;
        }
        if (reason.cause.kind === 'review') {
          const { reviews, more } = reason.cause;
          const asked = reviews.map(
            (review) => `${reviewName(review.id)} by ${reviewer(review, login)}`,
          );
          const rest = more > 0 ? [`and ${more} more`] : [];
          return `${code(reason.stepId)}: ${link(reason.pullRequest)} got changes asked for on ${code(shortSha(reason.head))} ${after}: ${[...asked, ...rest].join(', ')}`;
        }
        const { branch, tip, check } = reason.cause;
        return `${code(reason.stepId)}: ${link(reason.pullRequest)} fails its checks on the merged tree with ${code(branch)} at ${code(shortSha(tip))} ${after}: ${plain(check)}`;
      }
      const checks = reason.failed.map(
        ({ name, conclusion, url }) =>
          `${plain(name)} (${conclusion})${url === undefined ? '' : ` ${link(url)}`}`,
      );
      const more = reason.more > 0 ? [`and ${reason.more} more`] : [];
      const failed = [...checks, ...more].join(', ');
      // Its round judged them not this change's, they ran again, and failed again.
      if (reason.cause?.kind === 'rerun') {
        return `${code(reason.stepId)}: ${link(reason.pullRequest)} failed again on ${code(reason.head)} when its checks ran again ${after}: ${failed}`;
      }
      // A failed check has no Actions run to run again, so no round can judge it not this change's.
      if (reason.cause?.kind === 'no_rerun') {
        return `${code(reason.stepId)}: ${link(reason.pullRequest)} failed its checks on ${code(reason.head)} ${after}, and a failed check has no Actions run to run again: ${failed}`;
      }
      // Checks that never ran the tests never ran them on their rerun either.
      if (reason.cause?.kind === 'no_runner') {
        return `${code(reason.stepId)}: ${link(reason.pullRequest)} never ran the tests of its checks on ${code(reason.head)}, not even when they ran again ${after}: ${failed}`;
      }
      return `${code(reason.stepId)}: ${link(reason.pullRequest)} failed its checks on ${code(reason.head)} ${after}: ${failed}`;
    }
    case 'plan_review': {
      // A human gate waits for a go, with no plan.
      if (atGate(batch, reason)) return `run ${code(`foedrum approve ${called}`)}`;
      // The plan comment shows no scope: its points are in this comment.
      return planComment === undefined || scopeAt(batch, reason) !== undefined
        ? `${code(reason.stepId)} #${reason.attempt}`
        : labelled('plan comment', planComment);
    }
    // Who stopped it and why are a person's words, shown as plain text.
    case 'stopped': {
      const why = reason.why === undefined ? '' : `: ${plain(reason.why)}`;
      return `at ${code(reason.stepId)}, from the ${reason.via}${why}`;
    }
    // The issue's link and the logins GitHub gave, as plain text.
    case 'order_changed': {
      const where = labelled(`${repo ?? ''}#${issue}`, issueUrl(repo ?? '', issue));
      const answer = (word: string) => code(`foedrum answer ${called} ${word}`);
      return `${code(reason.stepId)}: ${where} changed after its approval: ${changesText(reason, plain)}. Run ${answer('continue')} to brew it as it is now, or ${answer('stop')} to end the batch`;
    }
    // Two commits the code host gave; a person orders the pull request again at the head it has now.
    case 'head_moved':
      return `${code(reason.stepId)}: the head of ${link(claimedPullRequestUrl(repo ?? '', issue))} moved after its approval, from ${code(shortSha(reason.approved))} to ${code(shortSha(reason.now))}`;
    // What the scan found, never the text, and the logins GitHub gave, as plain text.
    case 'sanitize': {
      const where = labelled(`${repo ?? ''}#${issue}`, issueUrl(repo ?? '', issue));
      const answer = (word: string) => code(`foedrum answer ${called} ${word}`);
      // The lines are a stranger's text: shown as plain text, with no secret in them.
      if (reason.cleaning !== undefined) {
        const lines = cleaningLines(
          reason.cleaning,
          (text) => told(text, reason.stepId, 200),
          plain,
        );
        return `${code(reason.stepId)}: ${where} held text aimed at an AI agent in what its brewers read, and ${cleanedWhat(reason.cleaning)} (${lines.join('; ')}). Run ${answer('continue')} to brew it as it is now, or ${answer('stop')} to end the batch`;
      }
      const found = secretLines(reason, plain).join('; ');
      return `${code(reason.stepId)}: ${where} holds what looks like a secret in the text its brewers read (${found}). ${SECRET_TO_DO} Run ${answer('continue')} once it is edited out, ${answer('keep')} if it is no secret, or ${answer('stop')} to end the batch`;
    }
    case 'proof_changed': {
      const where = labelled(`${reason.repo}#${reason.issue}`, issueUrl(reason.repo, reason.issue));
      const answer = (word: string) => code(`foedrum answer ${called} ${word}`);
      return `${code(reason.stepId)} #${reason.attempt}: ${where} changed after its approval: ${changesText(reason, plain)}. Run ${answer('continue')} to run the proof on it as it is now, or ${answer('skip')} to leave the proof out`;
    }
    // Its findings follow, a line each.
    case 'push_refused':
      return `${code(reason.stepId)}: the push of ${code(shortSha(reason.commit))} was refused before anything left the machine: its commits hold what looks like a secret, or what the scan cannot read`;
    case 'guest_brief':
      return `${code(reason.stepId)}: the guest tasting ended, and its brief waits for your say whether it is posted on ${link(claimedPullRequestUrl(repo ?? '', issue))}`;
    case 'broken_project':
      return `the files of ${code(reason.repo)} at ${code(shortSha(reason.commit))} do not load. ${BROKEN_QUESTION}`;
    default:
      return reason satisfies never;
  }
};

/**
 * The sentence of what happened at a stop: `stuckText`, but for the three reasons whose
 * line names only where the batch waits, which say what happened and by whom.
 */
const happenedText = (
  reason: StuckReason,
  told: Told,
  called: string,
  batch: Batch,
  login: string | undefined,
  planComment?: string,
): string => {
  switch (reason.kind) {
    case 'needs_input': {
      const { length } = reason.questions;
      return `${code(reason.stepId)} needs input: the brewer asked ${length} ${length === 1 ? 'question' : 'questions'}`;
    }
    case 'plan_review':
      return atGate(batch, reason)
        ? `${code(reason.stepId)} waits for your go`
        : `the ${reviewedAt(batch, reason)} of ${code(reason.stepId)} #${reason.attempt} is ready for your review`;
    case 'stopped': {
      const why = reason.why === undefined ? '' : `: ${plain(reason.why)}`;
      return `stopped at ${code(reason.stepId)} by ${person(login)} from the ${reason.via}${why}`;
    }
    default:
      return stuckText(reason, told, called, batch, login, planComment);
  }
};

/**
 * What a Stuck batch says in full after its first block: what happened, what the person
 * decides, each option with its command and what it does, and what Foedrum recommends, or that it
 * cannot tell which is right.
 */
const stuckSection = (
  batch: Batch,
  told: Told,
  called: string,
  login: string | undefined,
  remedies: readonly Remedy[],
  planComment?: string,
): string[] => {
  const { lane } = batch;
  if (lane.kind !== 'stuck') return [];
  const { reason, options } = lane;
  return [
    `**What happened**: ${happenedText(reason, told, called, batch, login, planComment)}`,
    `**You decide**: ${decidesWhat(reason, batch)}`,
    '**Options**:',
    ...stuckLines(reason, options, called, batch).map(
      ({ command, does }) => `- ${code(command)} (${does})`,
    ),
    // A blank line ends the list: after the last bullet, GitHub would read this line as part of it.
    '',
    cannotTellText(batch, reason, called, code, told, remedies),
  ];
};

/**
 * What a findings route that ran out of rounds left open, as the Findings section shows findings,
 * and the recommendation to step back; numbered from 1 when the stop offers answer, as
 * `foedrum answer` takes them.
 */
const openLines = (
  stepId: string,
  { rounds, open, more }: RoundsOut,
  told: Told,
  numbered: boolean,
): string[] => {
  const after = roundsText(rounds);
  const listed = open.map(
    (finding, at) =>
      `${numbered ? `${at + 1}.` : '-'} ${code(stepId)}: ${told(findingText(finding), stepId)}: ${told(finding.why, stepId)}`,
  );
  if (more > 0) listed.push(`- ${code(stepId)}: and ${more} more`);
  if (leftForPerson({ rounds, open, more })) return [`${forAPersonHeading()}:`, ...listed];
  return [
    ...(listed.length === 0
      ? [`Still open after ${after}: no finding was recorded.`]
      : [`Still open after ${after}:`, ...listed]),
    STEP_BACK,
  ];
};

/** A commit as the comments show it: its first eight digits. */
export { shortSha };

/**
 * Each finding of a refused push as `<kind> on line <n> of <commit> in <place>`, the place last,
 * so a path like an assignment key never makes the line read as one; then how many more:
 * at least that many when the ledger's list is full, since the push keeps no more.
 */
export const refusedLines = ({
  findings,
  more,
}: Extract<StuckReason, { kind: 'push_refused' }>): string[] => [
  ...findings.map(
    ({ commit, place, line, kind }) =>
      `${kind} ${line === undefined ? '' : `on line ${line} `}of ${shortSha(commit)} in ${place}`,
  ),
  ...(more > 0
    ? [`and ${findings.length + more >= MAX_REFUSED ? 'at least ' : ''}${more} more`]
    : []),
];

/**
 * How the pull request `url` of `batch` merges with its base, by its latest check
 * (docs/design/intake/open-pull-requests.md): the tip and the files of a conflict, or that it
 * merges cleanly again after an earlier conflict; on the merged tree, the check that failed and
 * how, why the checks did not run, or that they pass again after either; `undefined` when every
 * check was clean or none ran. Only the checks of the head of `open`, the pull request `openOf`
 * reads, when it is `url`: an older head's failure is not this one's.
 */
const baseCheckLine = (
  batch: Batch,
  url: string,
  open?: OpenPullRequest,
  theirs?: string,
): string | undefined => {
  // A head someone else pushed is read by its own checks against the base, once it has one.
  const checks = baseChecksOn(batch, url, theirs ?? open?.head);
  const latest = checks.at(-1);
  // An ended pull request is checked no more: its last check says nothing now.
  if (latest === undefined || batch.pullRequestEnds?.[url] !== undefined) return undefined;
  // The branch comes from the Brewery's config; a file's name from whoever committed it.
  const branch = code(latest.branch);
  // Before the filter below: `openOf` passes this pull request over, and this line says why.
  if (latest.branchMoved !== undefined) {
    return `- ${link(url)} is not checked against ${branch} since someone else pushed to its branch`;
  }
  // A pull request `openOf` passes over is checked no more: its last check says nothing now.
  if (theirs === undefined && url !== open?.url) return undefined;
  const tip = code(shortSha(latest.tip));
  if (latest.conflicts !== undefined) {
    const files = latest.conflicts.map(plain).join(', ');
    return `- ${link(url)} conflicts with ${branch} at ${tip} in ${files}`;
  }
  // A reason may quote git's output.
  const merged = `on the merged tree with ${branch}`;
  if (latest.failed !== undefined) {
    return `- ${link(url)} fails ${merged} at ${tip}: ${plain(readingText(latest.failed))}`;
  }
  if (latest.unchecked !== undefined) {
    return `- ${link(url)} is not checked ${merged} at ${tip}: ${plain(latest.unchecked)}`;
  }
  if (checks.some((check) => check.failed !== undefined || check.unchecked !== undefined)) {
    return `- ${link(url)} passes its checks ${merged} again at ${tip}`;
  }
  return checks.some((check) => check.conflicts !== undefined)
    ? `- ${link(url)} merges cleanly with ${branch} again at ${tip}`
    : undefined;
};

/**
 * The check a reading's line is of: a named check by its name alone, the setup or a literal
 * command cut by `shortCommand`, so a long command never cuts off how it ended.
 */
const shortCheckOf = (reading: GravityReading): string => {
  if (reading.result === 'skipped' || reading.check !== undefined) {
    return `the check "${reading.check}"`;
  }
  const command = shortCommand(reading.command);
  return reading.setup === true ? `the setup "${command}"` : `the check "${command}"`;
};

type FailingTests = Extract<GravityReading, { result: 'exited' }>['failing'];

/**
 * The failing tests a reading's line names, their count first, so a line cut at `longest` still
 * says how many failed: `5 tests failing: a, b, …`.
 */
const failingCount = ({ tests, more }: NonNullable<FailingTests>): string => {
  const names = `${tests.join(', ')}${more === 0 ? '' : ', …'}`;
  return `${testsFailing({ tests, more })}: ${names}`;
};

/**
 * A failed check step's attempt as the path says it when its readings named failing tests: the
 * check and their count, `the check "test" failed, 5 tests failing`, read from the readings, never
 * from the reason. Only when the readings settle to the reason itself: an attempt that
 * failed for another reason after its checks keeps that reason's clause.
 */
const failingClause = (
  reason: string,
  readings: readonly GravityReading[] = [],
): string | undefined => {
  const settled = settleReadings(readings);
  if (settled.kind !== 'failed' || settled.reason !== reason) return undefined;
  const decisive = readings.find((reading) => !passed(reading));
  if (decisive?.result !== 'exited' || decisive.failing === undefined) return undefined;
  return `${shortCheckOf(decisive)} failed, ${testsFailing(decisive.failing)}`;
};

/**
 * A reading that did not pass, as its line in a comment says it: a named check by its name alone,
 * unlike a check step's reason (`checkOf`), then how it ended and the failing tests its reports
 * named.
 */
export const readingText = (reading: GravityReading): string => {
  const what = shortCheckOf(reading);
  switch (reading.result) {
    case 'skipped':
      return `${what} was skipped`;
    case 'exited': {
      if (reading.errorLine !== undefined)
        return `${what} printed the error line: ${reading.errorLine}`;
      const failed = `${what} failed with exit code ${reading.exitCode}`;
      return reading.failing === undefined ? failed : `${failed}, ${failingCount(reading.failing)}`;
    }
    case 'signaled':
      return `${what} was ended by ${reading.signal}`;
    case 'unstarted':
      return `${what} could not start`;
    case 'killed':
      switch (reading.killed) {
        case 'timed-out':
          return `${what} did not finish by its deadline`;
        case 'too-much-output':
          return `${what} wrote more output than the process runner's limit`;
        case 'stopped':
          return `${what} was stopped`;
        default: {
          const unhandled: never = reading.killed;
          throw new Error(`Unhandled kill ${JSON.stringify(unhandled)}`);
        }
      }
    default: {
      const unhandled: never = reading;
      throw new Error(`Unhandled reading ${JSON.stringify(unhandled)}`);
    }
  }
};

/** A conflict of two open pull requests' heads; a file's name is whoever committed it. */
const pairLine = ({ pullRequest, other, conflicts }: PairConflict): string =>
  `- ${link(pullRequest)} conflicts with the open pull request ${link(other)} in ${conflicts.map(plain).join(', ')}`;

/** The pull request of a batch that `openOf` reads, and the commit its latest push recorded. */
type OpenPullRequest = { url: string; head: string };

/** The lines of the pull requests of a batch on tap that its base checks have something to say of. */
export const baseCheckLines = (state: State, batch: Batch): string[] => {
  const open = openOf(state, batch);
  const theirs = handChecked(state, batch);
  return batch.lane.kind === 'on_tap'
    ? batch.lane.pullRequests.flatMap(
        (url) => baseCheckLine(batch, url, open, theirs.get(url)) ?? [],
      )
    : [];
};

/** The heads someone else pushed that have a check of their own against the base, by pull request. */
const handChecked = (state: State, batch: Batch): ReadonlyMap<string, string> =>
  new Map(
    Object.entries(batch.pullRequestChecks ?? {}).flatMap(([url, { head }]) =>
      headNotPushed(state, batch, url) &&
      batch.baseChecks?.some((check) => check.pullRequest === url && check.head === head) === true
        ? [[url, head] as const]
        : [],
    ),
  );

/**
 * The line of the open pull request of a batch on tap whose checks on its head were recorded:
 * waiting for them since when, passed, failed with a link to a failing one, or none.
 */
export const checkLines = (state: State, batch: Batch): string[] =>
  openCheckLines(batch, openOf(state, batch));

/** The check line of `open`, the pull request `openOf` reads: no other is read any more. */
const openCheckLines = (batch: Batch, open?: OpenPullRequest): string[] => {
  const line = open === undefined ? undefined : checkLine(batch, open.url);
  return line === undefined ? [] : [line];
};

/** What the latest record of the checks on the head of the pull request `url` says. */
const checkLine = (batch: Batch, url: string): string | undefined => {
  const record = batch.pullRequestChecks?.[url];
  if (record === undefined) return undefined;
  const head = code(shortSha(record.head));
  if (record.kind === 'pending') {
    return `- ${link(url)} waits for its checks on ${head} since ${utcMinute(record.since)}`;
  }
  if (record.checks.length === 0) return `- ${link(url)} has no checks on ${head}`;
  const failed = record.checks.filter(({ conclusion }) => !checkPassed(conclusion));
  // The first failing check with a link, else the first; its name comes from whoever runs CI.
  const named = failed.find((check) => check.url !== undefined) ?? failed[0];
  if (named === undefined) return `- ${link(url)} passed its checks on ${head}`;
  const at = named.url === undefined ? '' : ` ${link(named.url)}`;
  // Failed checks are kept first: when every kept one failed, some left out may have failed too.
  const atLeast = failed.length === record.checks.length && record.more !== undefined;
  const more =
    failed.length > 1 ? `, and ${atLeast ? 'at least ' : ''}${failed.length - 1} more` : '';
  return `- ${link(url)} failed its checks on ${head}: ${plain(named.name)} (${named.conclusion})${at}${more}`;
};

/**
 * A sub-order of the batch's order: its pull request by its state, and the release after its
 * merge; before it has one, its state, or that its plan entry needs refinement; or why a person
 * dropped it, never who: the terminal's user name stays out of public text.
 */
const subOrderPullLine = (row: SubOrderRow, login: string | undefined): string => {
  const { subOrder, repo, pullRequest, state, now, release, left, byHand, dropped } = row;
  const where = `- #${subOrder} in ${plain(repo)}`;
  if (dropped !== undefined) return `${where}: dropped, ${plain(dropped.reason)}`;
  if (pullRequest === undefined) {
    if (now !== undefined) return `${where}: ${stateWords[now.kind]}, no pull request yet`;
    return `${where}: ${left === 'needs refinement' ? left : 'not ordered yet'}`;
  }
  const at = release?.url === undefined ? '' : ` ${link(release.url)}`;
  const releasedAs = release === undefined ? '' : `, released as ${plain(release.version)}${at}`;
  // A person recorded its merge: the row names the login gh uses, never the terminal's user name
  // the event keeps.
  const how =
    byHand === undefined ? stateText[state] : `merged by hand (${person(login)} via ${byHand.via})`;
  return `${where}: ${link(pullRequest)}, ${how}${releasedAs}`;
};

/**
 * Which of the order's sub-orders keep it open and why; a done order says so on its state line.
 */
const orderEndLines = (rows: readonly SubOrderRow[]): string[] => {
  const end = orderEnd(rows);
  if (end === undefined || end.kind === 'done' || end.left.length === 0) return [];
  const named = end.left.map(({ subOrder, why }) => `#${subOrder} (${why})`);
  return [`Keeps the order open: ${named.join(', ')}`];
};

/** Issue `numbers` as `#1, #2`. */
export const issueNumbers = (numbers: readonly number[]): string =>
  numbers.map((number) => `#${number}`).join(', ');

/** A batch's mark, in a lane it changes nothing in; a Stuck reason on it says it itself. */
const failingLines = ({ failing, lane }: Batch, told: Told): string[] =>
  failing === undefined || stuckOnFailing(lane)
    ? []
    : [
        `⚠️ **Failing**: the ${failing.pass} pass has failed since ${utcMinute(failing.since)}: ${told(failing.summary, '')}`,
      ];

/** A state's own words as a comment's line starts them, in bold: `**Waiting for you**`. */
const stateHead = (state: BatchState): string => {
  const words = stateWords[state.kind];
  return `**${words.charAt(0).toUpperCase()}${words.slice(1)}**`;
};

/**
 * The batch's state (docs/design/humans/states.md), and what it waits for or how it ended; for
 * Stuck why. Never a
 * reminder's time, which changes alone. The mark follows the state (🔔 for a person's action).
 */
const laneText = (
  batch: Batch,
  told: Told,
  called: string,
  login: string | undefined,
  planComment?: string,
  subIssues?: readonly number[],
  rows: readonly SubOrderRow[] = [],
  /** What it waits for while none of its open pull requests is ready to merge. */
  unready?: Unready,
  /** The issues its approved plan still waits for. */
  awaited: readonly PlanBlocker[] = [],
  /** The batch whose question about broken files an Ordered one waits for. */
  asker?: string,
): string[] => {
  const { lane } = batch;
  const state = batchState(batch, rows);
  const head = stateHead(state);
  switch (lane.kind) {
    case 'ordered':
      return asker === undefined
        ? [`📥 ${head}: waiting for a recipe`]
        : [
            `📥 ${head}: waiting for batch ${code(asker)}, which asks what to do about the broken files of its repository`,
          ];
    case 'brewing':
      return [state.kind === 'ready' ? `🍺 ${head}: ${readyWords(batch)}` : `🍺 ${head}`];
    case 'conditioning':
      return [`⏳ ${head}: waiting for ${waitText(lane.on)}`];
    case 'stuck': {
      const { reason } = lane;
      const questions = reason.kind === 'needs_input' ? questionLines(reason, told) : [];
      const what = state.kind === 'waiting' ? waitingWords(state.for, () => person(login)) : '';
      return [
        `🔔 ${head}: ${what}: ${stuckText(reason, told, called, batch, login, planComment)}`,
        ...(reason.kind === 'attempts_exhausted' ? passedLines(batch, reason.stepId, told) : []),
        ...questions,
        ...verdictLines(reason, told),
        ...(reason.kind === 'blocked' && reason.roundsOut !== undefined
          ? openLines(reason.stepId, reason.roundsOut, told, lane.options.includes('answer'))
          : []),
        ...(reason.kind === 'push_refused'
          ? refusedLines(reason).map((line) => `- ${told(line, reason.stepId)}`)
          : []),
        ...(reason.kind === 'broken_project' ? brokenLines(reason, told) : []),
      ];
    }
    case 'on_tap': {
      // A plan a person signed off is on tap with no pull request.
      const approval = planApproval(batch);
      const waiting = awaited.length === 0 ? '' : `, ${waitsFor(awaited)}`;
      const approved =
        approval === undefined
          ? []
          : [`plan approved by ${deciderVia(person(login), approval.via)}${waiting}`];
      switch (state.kind) {
        case 'waiting': {
          const what =
            unready === undefined
              ? waitingWords(state.for, () => person(login))
              : unreadyWords[unready];
          return [`🔔 ${head}: ${[what, ...(waiting === '' ? [] : approved)].join('; ')}`];
        }
        case 'running': {
          const numbers = (state.subOrders?.length ?? 0) > 0 ? state.subOrders : subIssues;
          const named =
            numbers === undefined || numbers.length === 0 ? '' : ` (${issueNumbers(numbers)})`;
          // While the plan waits, no sub-order of it brews.
          const said =
            waiting === ''
              ? [`the sub-orders brew${named}`, ...approved]
              : [...approved, ...(named === '' ? [] : [`sub-orders${named}`])];
          return [`🍺 ${head}: ${said.join('; ')}`];
        }
        case 'done':
          return [`🍻 ${head}: ${doneWords(state.how, login)}`];
        // batchState never queues or readies an on-tap batch: shown as it would be, never thrown.
        case 'ready':
        case 'queued':
          return [`📥 ${head}`];
        default:
          return state satisfies never;
      }
    }
    case 'cancelled':
      return [`🚫 ${head}: ${doneWords({ kind: 'cancelled', by: lane.by, via: lane.via }, login)}`];
    default:
      return lane satisfies never;
  }
};

/** Each broken file a stop names and what is wrong with it: a repository's text, shown as plain. */
const brokenLines = ({ files, rest = [], more }: BrokenReason, told: Told): string[] => [
  ...files.map(({ path, problem, instead }) => {
    const other =
      instead === undefined ? 'no other version' : `there is a ${VERSION_NAMES[instead]} version`;
    return `- ${told(path, '')}: ${told(problem, '')} (${other})`;
  }),
  ...rest.map((line) => `- ${told(line, '')}`),
  ...(more > 0 ? [`- and ${more} more`] : []),
];

const VERSION_NAMES = { brewery: 'Brewery', default: 'default' } as const;

/** The broken files of its repository the batch runs other versions of, a line each. */
const replacedLines = ({ replaced }: Batch, login: string | undefined): string[] =>
  replaced === undefined
    ? []
    : [
        `**Broken files** of the repository, by the answer of ${deciderVia(person(login), replaced.via)}:`,
        ...replaced.files.map(
          ({ path, instead }) =>
            `- ${plain(path)}: the ${VERSION_NAMES[instead]} version is used instead`,
        ),
      ];

/** The questions a batch Stuck for input asked, each with its options, within the comment's bounds. */
const questionLines = (
  { stepId, questions: asked }: Extract<StuckReason, { kind: 'needs_input' }>,
  told: Told,
): string[] => {
  const tell = (text: string, most?: number): string => told(text, stepId, most);
  const shownQuestions = asked.slice(0, mostQuestions);
  const shownOptions = shownQuestions.reduce(
    (sum, { options }) => sum + Math.min(options.length, mostOptions),
    0,
  );
  const optionLength = Math.min(longestOption, Math.floor(optionsBudget / shownOptions));
  const lines = shownQuestions.map((question) => {
    const options = question.options
      .slice(0, mostOptions)
      .map((option) => tell(option, optionLength));
    const more = question.options.length - options.length;
    if (more > 0) options.push(`and ${more} more options`);
    return `- ${tell(question.q)} Options: ${options.join(', ')} (recommended: ${tell(question.recommended)})`;
  });
  if (asked.length > lines.length)
    lines.push(`- and ${asked.length - lines.length} more questions`);
  return lines;
};

/** The verdict of a stop at a check of a bug report and each line of its evidence; none at another stop. */
const verdictLines = (reason: StuckReason, told: Told): string[] => {
  if (reason.kind !== 'needs_input') return [];
  const shown = verdictAt(reason);
  return shown === undefined
    ? []
    : [
        `- Verdict: ${shown.verdict}`,
        ...shown.evidence.map((line) => `- Evidence: ${told(line, reason.stepId)}`),
      ];
};

/**
 * The checks of the latest attempt of `stepId` that passed, on a line of their own: what a Stuck
 * batch's reason does not say, since it names only the check that failed.
 */
const passedLines = (batch: Batch, stepId: string, told: Told): string[] => {
  const [latest] = latestFirst(batch, stepId);
  const readings = (latest?.phase === 'finished' ? latest.readings : undefined) ?? [];
  const names = readings
    // The repository's setup is not a check: every brewer attempt records it.
    .filter((reading) => reading.result === 'exited' && reading.exitCode === 0 && !reading.setup)
    .map((reading) => told(shortCheckOf(reading), stepId));
  return names.length === 0 ? [] : [`Passed: ${names.join(', ')}`];
};

/** How an on-tap batch ended, in the comment's words. */
const doneWords = (how: DoneHow, login: string | undefined): string => {
  switch (how.kind) {
    case 'pull_requests':
      return [
        ...(how.merged.length === 0 ? [] : [`merged ${how.merged.map(link).join(', ')}`]),
        ...(how.closed.length === 0
          ? []
          : [`closed without merging ${how.closed.map(link).join(', ')}`]),
      ].join('; ');
    case 'sub_orders':
      return subOrdersDoneWords(how.dropped);
    case 'no_pull_request':
      return 'no pull request';
    case 'cancelled':
      return `cancelled by ${deciderVia(person(login), how.via)}`;
    case 'closed':
      return `closed the report by its verdict ${how.verdict}, answered by ${deciderVia(person(login), how.via)}`;
    default:
      return how satisfies never;
  }
};

/**
 * What the person does next, while the batch waits on them or hands its work over: the
 * last line of the comment's first block, which a cut never drops. None while nothing waits on
 * them: the batch brews, or its pull requests and its order ended.
 */
const nextLines = (
  batch: Batch,
  subIssues: readonly number[] | undefined,
  rows: readonly SubOrderRow[],
  called: string,
  brief: BriefLine | undefined,
  open: OpenPullRequest | undefined,
  waits: ReadonlyMap<string, Unready>,
  opened: string | undefined,
  awaiting: ReadonlyMap<string, string>,
  awaited: readonly PlanBlocker[] = [],
): string[] => {
  const { lane } = batch;
  if (lane.kind === 'stuck') {
    const { reason, options } = lane;
    // Each option by its whole command and what it does, whatever the number it is called by.
    const moving = (
      shown: readonly StuckOption[],
      own: Partial<Record<StuckOption, string>> = {},
    ): string =>
      `get it moving with ${shown
        .filter(isMovingOption)
        .map(
          (option) =>
            `${code(`foedrum ${option} ${called}${takes(reason, option)}`)} (${own[option] ?? optionDoes(reason, option)})`,
        )
        .join(', ')}`;
    switch (reason.kind) {
      case 'plan_review':
        return atGate(batch, reason)
          ? [`Next: ${gateNextStep(called, code)}`]
          : [planNextLine(called, options, batch.id, reviewNextStep(batch, reason))];
      case 'needs_input': {
        // A recipe choice, a verdict and a list of proposals take the forms their Options list gives.
        const verdict = reason.choosesVerdict === true;
        const forms =
          reason.choosesRecipe === true || verdict || listsProposals(reason)
            ? answerFormsOf(reason)
            : [reason.questions.map((_, n) => `<answer ${n + 1}>`).join(' ')];
        const answers = forms.map((form) => code(`foedrum answer ${called} ${form}`)).join(' or ');
        const others = options.filter((option) => option !== 'answer');
        const or = others.length === 0 ? '' : `, or ${moving(others)}`;
        return [
          `Next: ${verdict ? 'close the report or brew it anyway' : 'answer the questions above'} with ${answers}${or}.`,
        ];
      }
      case 'push_refused':
        return [
          `Next: look at each finding above, then let the push of this commit go with ${code(`foedrum answer ${called} allow "<why>"`)}, or end the batch with ${code(`foedrum answer ${called} stop`)}.`,
        ];
      case 'guest_brief': {
        const answer = (word: string) => code(`foedrum answer ${called} ${word}`);
        return [
          `Next: answer with ${answer('post')} to comment the brief on the pull request, or ${answer('stop')} to end the batch and post nothing.`,
        ];
      }
      case 'order_changed': {
        const answer = (word: string) => code(`foedrum answer ${called} ${word}`);
        return [
          `Next: answer with ${answer('continue')} to brew the issue as it is now, or ${answer('stop')} to end the batch.`,
        ];
      }
      case 'sanitize': {
        const answer = (word: string) => code(`foedrum answer ${called} ${word}`);
        if (reason.cleaning !== undefined) {
          return [
            `Next: answer with ${answer('continue')} to brew the issue as it is now, or ${answer('stop')} to end the batch.`,
          ];
        }
        return [
          `Next: answer with ${answer('continue')} once the secret is edited out of the issue, ${answer('keep')} if what the scan found is no secret, or ${answer('stop')} to end the batch.`,
        ];
      }
      case 'proof_changed': {
        const answer = (word: string) => code(`foedrum answer ${called} ${word}`);
        return [
          `Next: answer with ${answer('continue')} to run the proof on the issue as it is now, or ${answer('skip')} to leave the proof out.`,
        ];
      }
      case 'broken_project': {
        const [again, replace, cancel] = ['again', 'replace', 'cancel'].map((word) =>
          code(`foedrum answer ${called} ${word}`),
        );
        const other = replaceable(reason)
          ? ` ${replace} to run the other version of each broken file,`
          : '';
        return [
          `Next: answer with ${again} once the files are fixed on the base,${other} or ${cancel} to end the batch. A comment on this issue of ${code('/foedrum answer <word>')} alone answers too.`,
        ];
      }
      case 'routing':
        return [`Next: ${moving(options, ROUTING_DOES)}.`];
      // A findings stop that offers answer takes each open finding above, by its number.
      case 'blocked':
        return options.includes('answer')
          ? [
              `Next: answer the open findings above with ${code(`foedrum answer ${called} ${findingsAnswer(reason.roundsOut)}`)}, or ${moving(options)}.`,
            ]
          : [
              `Next: ${moving(options, reason.pushRejected === true ? { retry: PUSH_AGAIN } : {})}.`,
            ];
      default:
        return [`Next: ${moving(options)}.`];
    }
  }
  if (lane.kind !== 'on_tap') return [];
  const unended = lane.pullRequests.filter((url) => batch.pullRequestEnds?.[url] === undefined);
  if (unended.length > 0) {
    return [`Next: ${pullRequestsNext(unended, brief, open, waits, opened, awaiting)}.`];
  }
  // A split order hands its work to its sub-orders.
  if (lane.pullRequests.length > 0 || (planApproval(batch) === undefined && rows.length === 0)) {
    return [];
  }
  const end = orderEnd(rows);
  if (end?.kind === 'done') return [];
  if (end !== undefined && end.left.length > 0) {
    return [
      `Next: see to what keeps the order open (${issueNumbers(end.left.map(({ subOrder }) => subOrder))}).`,
    ];
  }
  const numbers =
    rows.length > 0
      ? rows.filter(({ state }) => state !== 'dropped').map(({ subOrder }) => subOrder)
      : (subIssues ?? []);
  const named = numbers.length === 0 ? '' : ` (${issueNumbers(numbers)})`;
  const later = awaited.length === 0 ? '' : ' once what the plan waits for is closed';
  return [
    `Next: nothing to do; the sub-orders brew${named}${later}, and each pull request comes to you to merge.`,
  ];
};

/** What the status comment says of a pull request whose merge brief is current. */
const briefedAs = (wait: Unready | undefined): string => {
  if (wait === 'draft') return 'is a draft a person holds, with a merge brief';
  if (wait === 'after' || wait === 'closed') return 'has a merge brief and is not ready yet';
  return wait === 'verdict' ? "waits for the Barkeeper's review" : 'is ready to merge';
};

/**
 * What the person does with each open pull request: mark ready one that waits only for that; review
 * and merge those whose merge brief is current, which are ready for review; wait for the verdict of
 * one that waits for it, and for the brief of the one Foedrum follows
 * (`openOf`); and, of one it follows no more (someone else pushed to it, or its own latest push
 * pushed nothing), what it waits for, else merge it without a brief, and mark it ready unless the
 * ledger `opened` it: of that one `waits` would say it is a draft.
 */
const pullRequestsNext = (
  urls: readonly string[],
  brief: BriefLine | undefined,
  open: OpenPullRequest | undefined,
  waits: ReadonlyMap<string, Unready>,
  opened: string | undefined,
  awaiting: ReadonlyMap<string, string>,
): string => {
  const drafted = (url: string): boolean => waits.get(url) === 'draft';
  const unsaid = (url: string): boolean => waits.get(url) === 'verdict';
  const briefed = urls.filter(
    (url) =>
      !awaiting.has(url) &&
      !drafted(url) &&
      !unsaid(url) &&
      brief?.pullRequest === url &&
      'comment' in brief,
  );
  const others = urls.flatMap((url) => {
    if (briefed.includes(url)) return [];
    const after = awaiting.get(url);
    if (after !== undefined) return [`${link(url)} ${after}`];
    if (drafted(url)) return [`mark ${link(url)} ready yourself, then merge it: it is a draft`];
    if (unsaid(url)) return [`wait for the Barkeeper's review of ${link(url)}`];
    if (open?.url === url) {
      return [
        `wait for ${link(url)}'s merge brief: it comes once ${code('foedrum serve')} reads its checks passed on ${code(shortSha(open.head))}`,
      ];
    }
    const wait = waits.get(url);
    const merging = 'review and merge it without a merge brief';
    const todo =
      wait !== undefined
        ? unreadyWords[wait]
        : url === opened
          ? merging
          : `${merging}, or mark it ready yourself`;
    return [`Foedrum follows ${link(url)} no more: ${todo}`];
  });
  const merge = briefed.length === 0 ? [] : [`review and merge ${briefed.map(link).join(', ')}`];
  return [...merge, ...others].join('; ');
};

/**
 * What a batch on tap with a plan and no pull request says: the plan comment shows it. A batch is
 * on tap with one when a person approved it, or when its log put it on tap with no review.
 */
const PLANNED =
  'No pull request: the plan is in its own comment on this issue, and nothing is built from it yet.';

/** What a split order's batch on tap says: its sub-orders' pull requests are its work. */
const SPLIT = "No pull request of its own: its sub-orders' are listed above.";

/** Whether an attempt of `batch` succeeded with a plan. */
const planned = (batch: Batch): boolean =>
  [...batch.steps.values()].some((step) =>
    [...step.attempts.values()].some(
      (attempt) =>
        attempt.phase === 'finished' &&
        attempt.outcome.kind === 'succeeded' &&
        planOf(attempt.outcome.output) !== undefined,
    ),
  );

/** Who paused the batch, from where and why, and when what still runs is stopped. */
const pauseText = ({ via, why, stopAt }: Pause, login: string | undefined): string => {
  const reason = why === undefined ? '' : `: ${plain(why)}`;
  const stopped =
    stopAt === undefined ? '' : `, and what still runs at ${plain(stopAtText(stopAt))} is stopped`;
  return `⏸️ **Paused** by ${deciderVia(person(login), via)}${reason}. Nothing new starts; what runs ends at its next convenient point${stopped}.`;
};

/** Whether who chose agreed with the recipe the Innkeeper suggested, when a question did. */
const agreementText = (recipe: { name: string; suggested?: string; via: Surface }): string => {
  if (recipe.suggested === undefined) return '';
  const suggested = plain(recipe.suggested);
  const who = recipe.via === 'barkeeper' ? 'the Barkeeper' : 'you';
  return recipe.suggested === recipe.name
    ? ` (${who} chose the Innkeeper's ${suggested})`
    : ` (Innkeeper suggested ${suggested}; ${who} chose ${plain(recipe.name)})`;
};

const recipeText = (recipe: Batch['recipe']): string => {
  if (recipe === undefined) return 'No recipe is chosen yet.';
  const name = `Recipe **${plain(recipe.name)}**`;
  switch (recipe.source) {
    case 'label':
      return `${name}, chosen by the issue's ${code(`recipe:${recipe.name}`)} label`;
    case 'router':
      return `${name}, chosen by the router: ${plain(recipe.reason)}`;
    case 'human':
      // The reason whoever chose gave, which foedrum recipe asks for.
      return `${name}, chosen by ${deciderVia(plain(recipe.by), recipe.via)}: ${plain(recipe.reason)}${agreementText(recipe)}`;
    default:
      return recipe satisfies never;
  }
};

/** What the comment says of an attempt that resumed after a turn overrun. */
const afterTheBudget = 'resumed after the turn budget';

/** The latest answer to the questions attempt `n` of `stepId` asked, if one came. */
const answerOf = (batch: Batch, stepId: string, n: number): Input | undefined =>
  batch.steps
    .get(stepId)
    ?.inputs.filter(({ attempt }) => attempt === n)
    .at(-1);

/** The answers of `input`, on one line. */
const answersText = (input: Input): string => input.answers.map(({ answer }) => answer).join(', ');

/**
 * The step a Stuck batch stopped at, whose latest attempt the step list and the path mark Stuck;
 * none for a plan to review, whose attempt succeeded.
 */
const stuckStep = ({ lane }: Batch): string | undefined =>
  lane.kind === 'stuck' && 'stepId' in lane.reason && lane.reason.kind !== 'plan_review'
    ? lane.reason.stepId
    : undefined;

/**
 * The out doc of the attempt `attempt` of `stepId` on `stateBranchUrl`: a plan's as GitHub renders
 * it, since its body reads, any other's as written; on a step's line named by its file alone,
 * since the comment is the batch's.
 */
const outDocLabelled = (
  batch: Batch,
  stepId: string,
  done: { attempt: number; output: unknown },
  stateBranchUrl: string,
  fileOnly = false,
): string => {
  const ref = { batchId: batch.id, stepId, attempt: done.attempt };
  const place = outDocPlace(ref);
  return labelled(
    fileOnly ? place.slice(`${batch.id}/`.length) : place,
    outDocLink(stateBranchUrl, ref, planOf(done.output) !== undefined),
  );
};

/**
 * A Lab tech's proof on its step's line: how many claims it listed and how many it did not see, as
 * a link to the step's folder on the proof branch. Never a claim's words: the merge brief lists them.
 */
const proofText = (batch: Batch, stepId: string, output: unknown, proofUrl: string): string => {
  const report = labTechOf(output);
  if (report === undefined) return '';
  const notSeen = report.claims.filter(({ verdict }) => verdict === 'not-seen').length;
  const shown = `${counted(report.claims.length, 'claim')}${notSeen === 0 ? '' : `, ${notSeen} not seen`}`;
  return `, proof: ${labelled(shown, proofStepLink({ proofUrl, batchId: batch.id, stepId }))}`;
};

const stepLine = (
  batch: Batch,
  stepId: string,
  told: Told,
  stateBranchUrl: string | undefined,
  login: string | undefined,
  proofUrl: string | undefined,
): string => {
  const id = code(stepId);
  if (batch.skipped?.has(stepId) === true) {
    const note = batch.skipNotes?.get(stepId);
    if (note !== undefined) return `- ⏭️ ${id}: skipped: ${note}`;
    // Every `when` the engine follows reads recipe.testFirst, so a skip of a batch whose plan
    // turned test-first off is that plan's.
    const { testFirstOff, plan } = batch;
    return testFirstOff === undefined || plan === undefined
      ? `- ⏭️ ${id}: skipped`
      : `- ⏭️ ${id}: skipped: ${testFirstOffText(told(testFirstOff, plan.stepId))}`;
  }
  const [latest] = latestFirst(batch, stepId);
  if (latest === undefined) return `- ⬜ ${id}: not run yet`;
  const n = latest.attempt;
  if (stuckStep(batch) === stepId) return `- 🔔 ${id}: stuck at attempt ${n}`;
  if (latest.phase !== 'finished') {
    if (latest.abandoned === true) return `- ⏹️ ${id}: attempt ${n} stopped`;
    // A person's open session has no deadline: the comment says since when it waits.
    if (latest.phase === 'started' && latest.interactiveSince !== undefined) {
      return `- ▶️ ${id}: session open since ${utcMinute(latest.interactiveSince)}, attempt ${n}`;
    }
    const resumed = resumedAfterOverrun(batch, { batchId: batch.id, stepId, attempt: n });
    // The Barkeeper's answer is named on the attempt it started, which no other line of it does.
    const answered = answerOf(batch, stepId, n - 1);
    const whose =
      answered !== undefined && typedByBarkeeper(answered.via)
        ? `, answered by ${decider(person(login), answered.via)}`
        : '';
    return `- ▶️ ${id}: brewing, attempt ${n}${resumed ? `, ${afterTheBudget}` : ''}${whose}`;
  }
  const { outcome } = latest;
  switch (outcome.kind) {
    // The out doc the step's line sums up, linked: a check step and an action, as openPullRequest,
    // write none, and every out doc has its assumptions.
    case 'succeeded': {
      // A Taster's approval its group did not run again after a round back.
      const round = keptRound(batch, stepId);
      const ran = round === undefined ? id : `${id}, from round ${round}`;
      const done =
        stateBranchUrl === undefined || !OutDocAssumptions.safeParse(outcome.output).success
          ? `- ✅ ${ran}: done`
          : `- ✅ ${ran}: done, its report: ${outDocLabelled(batch, stepId, { attempt: n, output: outcome.output }, stateBranchUrl, true)}`;
      const proof =
        proofUrl === undefined ? '' : proofText(batch, stepId, outcome.output, proofUrl);
      const stands = batch.stands?.get(stepId);
      return `${done}${proof}${stands === undefined ? '' : `; not run again: ${stands}`}`;
    }
    case 'failed': {
      const noted = notedSurvivors(latest);
      const failed =
        noted === undefined
          ? `- ❌ ${id}: attempt ${n} failed: ${told(plainReason(outcome.reason), stepId)}`
          : `- ⚠️ ${id}: attempt ${n} ${noted}`;
      // The out doc it wrote, when it wrote one: a reader finds why it failed there.
      return stateBranchUrl === undefined || latest.outDoc !== true
        ? failed
        : `${failed}, its report: ${outDocLabelled(batch, stepId, { attempt: n, output: undefined }, stateBranchUrl, true)}`;
    }
    case 'needs_input': {
      const asked = `- ❓ ${id}: attempt ${n} asked for input`;
      const input = answerOf(batch, stepId, n);
      if (input === undefined) return asked;
      return `${asked}, answered by ${deciderVia(person(login), input.via)}: ${told(answersText(input), stepId)}`;
    }
    case 'cancelled':
      return `- ⏹️ ${id}: attempt ${n} stopped`;
    default:
      return outcome satisfies never;
  }
};

/**
 * What happens after the latest attempt of `stepId`, under its line: that the batch is Stuck there,
 * or, of a failed attempt, the step a round went back to. Read from the route the engine took, the
 * step the next attempt on the path was scheduled from, never from the words of the stored reason;
 * none before the engine has taken a route.
 */
const nextStepLines = (batch: Batch, stepId: string): string[] => {
  if (stuckStep(batch) === stepId) return ['  - next: the batch is Stuck here'];
  const [latest] = latestFirst(batch, stepId);
  if (latest?.phase !== 'finished' || latest.outcome.kind !== 'failed') return [];
  const { path = [] } = batch;
  const at = path.findIndex((each) => each.stepId === stepId && each.attempt === latest.attempt);
  const next = at < 0 ? undefined : path[at + 1];
  const route =
    next === undefined
      ? undefined
      : batch.steps.get(next.stepId)?.attempts.get(next.attempt)?.route;
  return next !== undefined && route?.from === stepId
    ? [`  - next: a round back to ${code(next.stepId)}`]
    : [];
};

/** Who let the refused push of the step go, of which commit, and why, under its line. */
const allowedLines = (
  batch: Batch,
  stepId: string,
  told: Told,
  login: string | undefined,
): string[] => {
  const allowed = batch.pushAllowed;
  if (allowed?.stepId !== stepId) return [];
  const { commit, via, why } = allowed;
  return [
    `  - its push of ${code(shortSha(commit))} was allowed by ${person(login)} (${via}): ${told(why, stepId)}`,
  ];
};

/**
 * What the uncovered-line check of a check step's latest finished attempt did not measure, under the
 * step's line: changed code no test loaded, changed files outside every code area, and
 * the modules with `coverage: none` it skipped.
 */
const coverageLines = (batch: Batch, stepId: string, told: Told): string[] => {
  const latest = latestFirst(batch, stepId).find((attempt) => attempt.phase === 'finished');
  const listing = latest?.phase === 'finished' ? latest.coverage : undefined;
  if (listing === undefined) return [];
  const files = (what: string, listed: CoverageListing['notLoaded']): string[] =>
    listed === undefined
      ? []
      : [
          `  - ${what}: ${listed.files.map((file) => told(file, stepId)).join(', ')}${listed.more > 0 ? ` and ${listed.more} more` : ''}`,
        ];
  return [
    ...files('not loaded by any test', listing.notLoaded),
    ...files('no executable lines in any report', listing.noLines),
    // Never part of the failure, whatever the step's line says.
    ...files(
      'for information, changed files outside every code area (they never fail the check)',
      listing.outside,
    ),
    ...(listing.unmeasured === undefined
      ? []
      : [`  - not measured, coverage none: ${listing.unmeasured.map(plain).join(', ')}`]),
  ];
};

/** How attempt `n` of `stepId` stands, as the step list marks it. */
const markOf = (batch: Batch, stepId: string, n: number): string => {
  const attempt = batch.steps.get(stepId)?.attempts.get(n);
  const latest = latestFirst(batch, stepId)[0]?.attempt;
  if (stuckStep(batch) === stepId && latest === n) return '🔔';
  if (attempt === undefined || attempt.phase !== 'finished') {
    return attempt?.abandoned === true ? '⏹️' : '▶️';
  }
  switch (attempt.outcome.kind) {
    case 'succeeded':
      return '✅';
    case 'failed':
      return attempt.survivorsNoted ? '⚠️' : '❌';
    case 'needs_input':
      return '❓';
    case 'cancelled':
      return '⏹️';
    default:
      return attempt.outcome satisfies never;
  }
};

/** What the path's first line starts with, for a person who hasn't followed the batch. */
const pathHead = 'Steps run, in order (#n is the nth try of a step): ';

/**
 * The batch's attempts in the order they ran, each marked, a line per round; none before its
 * first. Each is a code span: GitHub would link a bare `#1` to issue 1.
 */
const pathLines = (batch: Batch, told: Told, login: string | undefined): string[] => {
  const { path = [] } = batch;
  // Stuck at an attempt that never started: the path ends there all the same.
  const stuckAt = stuckStep(batch);
  const latest = stuckAt === undefined ? undefined : latestFirst(batch, stuckAt)[0]?.attempt;
  const onPath = path.some((each) => each.stepId === stuckAt && each.attempt === latest);
  const ran =
    stuckAt === undefined || latest === undefined || onPath
      ? path
      : [...path, { stepId: stuckAt, attempt: latest }];
  // An outage has no last try, so of a run of attempts that never ran the first alone is listed:
  // the comment would outgrow what GitHub takes.
  const all = ran.filter(({ stepId, attempt }) => {
    const attempts = batch.steps.get(stepId)?.attempts;
    return !(unreached(attempts?.get(attempt)) && unreached(attempts?.get(attempt - 1)));
  });
  if (all.length === 0) return [];
  const shown = all.map(({ stepId, attempt }) => {
    const mark = `${code(`${stepId} #${attempt}`)} ${markOf(batch, stepId, attempt)}`;
    const ended = batch.steps.get(stepId)?.attempts.get(attempt);
    if (ended?.phase !== 'finished' || mark.endsWith('🔔')) return mark;
    const { outcome } = ended;
    // Why a failed attempt failed, so a retry does not read as the step failing.
    if (outcome.kind === 'failed') {
      const noted = notedSurvivors(ended);
      if (noted !== undefined) return `${mark} ${noted}`;
      const counted = failingClause(outcome.reason, ended.readings);
      return counted === undefined
        ? `${mark} ${told(outcome.reason, stepId, longest, reasonClause)}`
        : `${mark} ${told(counted, stepId, longest, clauseWithin)}`;
    }
    const input = outcome.kind === 'needs_input' ? answerOf(batch, stepId, attempt) : undefined;
    if (input === undefined) return mark;
    const answer = told(answersText(input), stepId, mostAnswer);
    return `${mark} → ${answer} (by ${deciderBy(person(login), input.via)})`;
  });
  // An attempt a route scheduled starts a line, a round of its own; the attempts one route
  // scheduled together share it.
  const rounds: string[][] = [];
  let routeBefore: string | undefined;
  for (const [n, { stepId, attempt }] of all.entries()) {
    const route = batch.steps.get(stepId)?.attempts.get(attempt)?.route;
    const routed = route === undefined ? undefined : JSON.stringify(route);
    if (n === 0 || (routed !== undefined && routed !== routeBefore)) rounds.push([]);
    rounds.at(-1)?.push(shown[n] ?? '');
    routeBefore = routed;
  }
  return rounds.map((round, n) => `${n === 0 ? pathHead : '→ '}${round.join(' → ')}`);
};

const LearnedLeftOut = z.object({
  leftOut: z.array(z.object({ id: z.string(), why: z.string() })),
});

/** A line for each proposal a person accepted that the writeLearnings step wrote nowhere. */
const learningsLeftOut = (batch: Batch): string[] =>
  [...batch.steps.keys()].flatMap((stepId) => {
    const read = LearnedLeftOut.safeParse(latestSucceeded(batch, stepId)?.output);
    if (!read.success) return [];
    return read.data.leftOut.map(({ id, why }) => {
      const said = withoutSecrets(why, stepId, () => false).replace(/\s+/g, ' ');
      return `- ${code(id)}: ${unlinked(said)}`;
    });
  });

/** Whether an assumption names a report left out of a ticket of several, by the label it says to take off. */
const isLeftOutReport = (text: string): boolean => text.includes(groupedLabel);

/** The assumptions of the latest out doc of `stepId` that succeeded, those `wanted` keeps. */
const assumptionsOf = (
  batch: Batch,
  stepId: string,
  told: Told,
  wanted: (text: string) => boolean,
): string[] => {
  const done = latestSucceeded(batch, stepId);
  if (done === undefined) return [];
  const parsed = OutDocAssumptions.safeParse(done.output);
  if (!parsed.success) return [];
  return parsed.data.assumptions
    .filter(wanted)
    .map((text) => told(text, stepId))
    .filter((text) => text !== '');
};

/** The first `most` of `all` as lines of `stepId`, and a line that counts the rest, as `rest`. */
export const capped = <T>(
  stepId: string,
  all: readonly T[],
  most: number,
  text: (item: T) => string,
  rest = '',
): string[] => {
  const shown = all.slice(0, most).map((item) => `- ${code(stepId)}: ${text(item)}`);
  const more = all.length - shown.length;
  return more > 0 ? [...shown, `- ${code(stepId)}: and ${more} more${rest}`] : shown;
};

/**
 * The out doc of the latest attempt of `stepId` that succeeded, on `stateBranchUrl`, when it is a
 * plan: where its assumptions read whole, and the plan comment that shows its sub-orders.
 */
const fullPlanLine = (
  batch: Batch,
  stepId: string,
  stateBranchUrl?: string,
  planComment?: string,
): string[] => {
  if (stateBranchUrl === undefined) return [];
  const done = latestSucceeded(batch, stepId);
  if (done === undefined || planOf(done.output) === undefined) return [];
  const shown = planComment === undefined ? '' : `; ${labelled('plan comment', planComment)}`;
  return [
    `- ${code(stepId)}: full plan: ${outDocLabelled(batch, stepId, done, stateBranchUrl)}${shown}`,
  ];
};

/** The longest summary of a plan's assumption, before its `…`. */
const summaryLength = 120;

/**
 * An assumption of a plan as the status comment sums it up: its first sentence, cut at
 * the last word that fits in `summaryLength`, its full text behind the plan's link. A sentence
 * ends at `.`, `!` or `?` before a blank or the end.
 */
const summaryOf = (text: string): string => {
  const end = text.search(/[.!?](?:\s|$)/);
  const sentence = end < 0 ? text : text.slice(0, end + 1);
  if (sentence.length <= summaryLength) return sentence;
  const kept = sentence.slice(0, summaryLength);
  const word = kept.lastIndexOf(' ');
  return `${word > 0 ? kept.slice(0, word) : kept}…`;
};

const assumptionLines = (
  batch: Batch,
  stepIds: readonly string[],
  told: Told,
  stateBranchUrl?: string,
  planComment?: string,
): string[] =>
  stepIds.flatMap((stepId) => {
    // A plan's assumptions are summed up, each whole in its out doc.
    const summed: Told =
      planOf(latestSucceeded(batch, stepId)?.output) === undefined
        ? told
        : (text, of, most) => told(text, of, most, summaryOf);
    // Each, and first: a person must take the label off it before the merge.
    const leftOut = assumptionsOf(batch, stepId, summed, isLeftOutReport);
    const others = assumptionsOf(batch, stepId, summed, (text) => !isLeftOutReport(text));
    const shown = [
      ...capped(stepId, leftOut, leftOut.length, (text) => text),
      ...capped(stepId, others, mostAssumptions, (text) => text),
    ];
    return shown.length === 0
      ? []
      : [...shown, ...fullPlanLine(batch, stepId, stateBranchUrl, planComment)];
  });

/** The latest finished attempt of `stepId` when it succeeded; else undefined. */
const latestSucceededAttempt = (batch: Batch, stepId: string) => {
  const finished = latestFirst(batch, stepId).find((attempt) => attempt.phase === 'finished');
  return finished?.phase === 'finished' && finished.outcome.kind === 'succeeded'
    ? finished
    : undefined;
};

/** The output of `stepId`'s latest finished attempt when it succeeded; else undefined. */
const latestOutput = (batch: Batch, stepId: string): unknown => {
  const finished = latestSucceededAttempt(batch, stepId);
  return finished?.outcome.kind === 'succeeded' ? finished.outcome.output : undefined;
};

/** How many of a step's new tests, and of its regression tests, the comment shows. */
const mostTests = 10;

/**
 * The new tests and the regression tests the latest out doc of each step that succeeded named,
 * the new ones first, at most `mostTests` of each kind with a count of the rest.
 */
const testLines = (batch: Batch, stepIds: readonly string[], told: Told): string[] =>
  stepIds.flatMap((stepId) => {
    const done = latestSucceeded(batch, stepId);
    const named = done === undefined ? undefined : gaugeOf(done.output);
    if (named === undefined) return [];
    const kind = (names: readonly string[], what: string): string[] =>
      capped(stepId, names, mostTests, (name) => `${what}: ${told(name, stepId)}`, ` ${what}s`);
    return [...kind(named.tests, 'new test'), ...kind(named.regressionTests, 'regression test')];
  });

/** How many findings of one Taster's step the comment shows. */
const mostFindings = 10;

/**
 * What a skip went past: each step that did not pass, and the findings the latest round of one
 * blocked by them recorded, as the merge brief lists them.
 */
const pastSkipLines = (batch: Batch, told: Told): string[] =>
  pastBySkip(batch).flatMap((past) => [
    `- ${pastLine(past)}`,
    ...leftOpenLines(past, told, mostFindings),
  ]);

/**
 * The findings of each Taster's step whose latest finished attempt succeeded: a blocking verdict
 * ends its attempt blocked, and an earlier round's findings are not current. A step of several
 * lenses together shows `mostFindings` of each lens, as its lenses apart would:
 * its schema has every finding name one of the step's lenses, which bounds the groups. Any other
 * step shows `mostFindings` in all.
 */
const findingLines = (batch: Batch, stepIds: readonly string[], told: Told): string[] =>
  stepIds.flatMap((stepId) => {
    const findings = tastingOf(latestOutput(batch, stepId))?.findings ?? [];
    const named = findings.every(({ lens }) => lens !== undefined);
    const byLens = named
      ? Map.groupBy(findings, ({ lens }) => lens)
      : new Map([[undefined, findings]]);
    return [...byLens].flatMap(([lens, findings]) =>
      capped(
        stepId,
        findings,
        mostFindings,
        (finding) => `${told(findingText(finding), stepId)}: ${told(finding.why, stepId)}`,
        lens === undefined ? '' : ` of ${lens}`,
      ),
    );
  });

/**
 * Each confirmed survivor of a Brett step whose latest finished attempt succeeded, where it is, its
 * edit and the bug it plants, and how many mutants had each verdict: a blocking step's
 * survivors end its attempt blocked, as a Taster's findings do.
 */
const survivorLines = (batch: Batch, stepIds: readonly string[], told: Told): string[] =>
  stepIds.flatMap((stepId) =>
    mutantLines(latestSucceededAttempt(batch, stepId)?.mutants ?? [], (text) =>
      told(text, stepId),
    ).map((line) => `- ${code(stepId)}: ${line}`),
  );

/**
 * Each mutant left unjudged of a Brett step whose latest finished attempt succeeded, under the
 * step's line: it blocks nothing, but a reader sees each, while the batch brews and after.
 */
const unjudgedLines = (batch: Batch, stepId: string, told: Told): string[] =>
  unjudgedTexts(latestSucceededAttempt(batch, stepId)?.mutants, (text) => told(text, stepId)).map(
    (text) => `  - ${text}`,
  );

/** How many items of one Taster's risk left the comment shows. */
const mostRisksLeft = 5;

/** The risk left each Taster's step wrote in its latest round, as its findings are. */
const riskLeftLines = (batch: Batch, stepIds: readonly string[], told: Told): string[] =>
  stepIds.flatMap((stepId) =>
    capped(stepId, tastingOf(latestOutput(batch, stepId))?.riskLeft ?? [], mostRisksLeft, (risk) =>
      told(risk, stepId),
    ),
  );

/** How many changes of one Finer's step the comment shows. */
const mostChanges = 10;

/**
 * The changes of each Finer's step whose latest finished attempt succeeded, or why it had nothing
 * to simplify, as the findings are shown.
 */
const simplificationLines = (batch: Batch, stepIds: readonly string[], told: Told): string[] =>
  stepIds.flatMap((stepId) => {
    const fining = finingOf(latestOutput(batch, stepId));
    if (fining?.unchanged !== undefined) {
      return [`- ${code(stepId)}: nothing to simplify: ${told(fining.unchanged, stepId)}`];
    }
    return capped(
      stepId,
      fining?.changes ?? [],
      mostChanges,
      (change) => `${told(changeText(change), stepId)}: ${told(change.why, stepId)}`,
    );
  });

/** How many receipt lines the comment shows. */
const mostReceipts = 30;

/**
 * One line per attempt with a receipt, in the order they ran, with a line beside it for each part
 * of the engine's own work in the attempt, and the batch's total last. A
 * tool's name and a refused prefix came from the stream, so they are told as a brewer's text.
 */
const receiptLines = (batch: Batch, told: Told): string[] => {
  const all = receiptLinesOf(batch);
  const shown = all.slice(0, mostReceipts).map((line) => {
    const { stepId, attempt } = line;
    if (line.kind !== 'session') {
      return [`- ${code(`${stepId} #${attempt} ${line.kind}`)}`, ...engineParts(line)].join(' · ');
    }
    return [
      `- ${code(`${stepId} #${attempt}`)}`,
      ...receiptParts(line.receipt, line.usage, (text) => told(text, stepId)),
      ...(resumedAfterOverrun(batch, { batchId: batch.id, stepId, attempt })
        ? [afterTheBudget]
        : []),
    ].join(' · ');
  });
  const more = all.length - shown.length;
  const total = totalParts(batch);
  return [
    ...shown,
    ...(more > 0 ? [`- and ${more} more`] : []),
    ...(total.length === 0 ? [] : [['- **Total**', ...total].join(' · ')]),
  ];
};

/** How many of the sensitive files a batch's change touches the comment names. */
const mostSensitive = 10;

/**
 * The sensitive files the push of a batch's pull request recorded, as one line: the
 * first `mostSensitive`, each as a committer named it, and a count of the rest.
 */
export const sensitiveLine = (sensitive: SensitiveFiles): string => {
  const named = sensitive.files.slice(0, mostSensitive).map(plain);
  const more = sensitive.count - named.length;
  return `Touches sensitive paths: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

/**
 * For each repository of the batch, the test map its latest check that ran the tests found stale
 * without failing for it, one line each, or none: the Brewery's, which a batch cannot
 * change, or one only a person's change can refresh.
 */
const staleMapLines = (batch: Batch): string[] => {
  // The repositories, in lower case as GitHub's names are, whose latest run is read.
  const read = new Set<string>();
  const lines: string[] = [];
  for (const { stepId, attempt } of [...(batch.path ?? [])].reverse()) {
    const ran = batch.steps.get(stepId)?.attempts.get(attempt);
    if (ran?.phase !== 'finished') continue;
    const { staleMap } = ran;
    const repo = staleMap?.repo ?? ran.worktree?.repo;
    if (repo === undefined || read.has(repo.toLowerCase())) continue;
    if (staleMap !== undefined) {
      const whose = staleMap.kept === 'brewery' ? "The Brewery's test map" : 'The test map';
      const more = staleMap.more > 0 ? ` and ${staleMap.more} more` : '';
      const paths = staleMap.paths.map(plain).join(', ');
      lines.push(`${whose} of ${plain(staleMap.repo)} is stale: ${paths}${more}`);
      read.add(repo.toLowerCase());
    }
    // A later run of the tests that passed, so found it fresh: a failing run judges no map.
    else if (
      ran.readings?.some(
        (reading) =>
          reading.check === 'test' && reading.result === 'exited' && reading.exitCode === 0,
      ) === true
    ) {
      read.add(repo.toLowerCase());
    }
  }
  return lines.reverse();
};

/** The modules the batch's test map adds with `coverage: none`, as one line, or none. */
const unmeasuredLines = ({ unmeasured }: SensitiveFiles): string[] =>
  unmeasured === undefined
    ? []
    : [`Adds test map modules with coverage none: ${unmeasured.map(plain).join(', ')}`];

/** A pull request whose body the latest round left as it is. */
export interface LeftBody {
  pullRequest: string;
  left: 'edited' | 'unmarked';
}

/**
 * One line per pull request of `urls`, in their order, with every one of `lines` that names it
 * joined onto it; a line that names none of them stays a line of its own.
 */
const onePerPullRequest = (urls: readonly string[], lines: readonly string[]): string[] => {
  const said = new Map(urls.map((url) => [`- ${link(url)}`, [] as string[]]));
  const others: string[] = [];
  for (const line of lines) {
    const named = [...said.keys()].find((head) => line.startsWith(`${head} `));
    if (named === undefined) others.push(line);
    else said.get(named)?.push(line.slice(named.length + 1));
  }
  return [
    ...[...said].map(([head, clauses]) =>
      clauses.length === 0 ? head : `${head} ${clauses.join('; ')}`,
    ),
    ...others,
  ];
};

const leftBodyText: Record<LeftBody['left'], string> = {
  edited: 'its description was edited since Foedrum wrote it',
  unmarked: 'its description has no Foedrum marker',
};

/** A commit whose files of a batch's repository could not be read, and why: the batch waits. */
export interface UnreadCommit {
  commit: string;
  why: string;
}

/** What the status comment shows of a batch beyond the batch itself; what is left out is not shown. */
interface StatusOptions {
  unread?: UnreadCommit | undefined;
  isCommit?: IsCommit | undefined;
  paused?: Pause | undefined;
  sensitive?: SensitiveFiles | undefined;
  brief?: BriefLine | undefined;
  left?: LeftBody | undefined;
  /**
   * The pull request `openOf` reads, with the commit of its latest push, whose checks and base
   * checks the comment shows: no other is read any more.
   */
  open?: OpenPullRequest | undefined;
  /** By pull request, a head someone else pushed that has a check of its own against the base. */
  theirs?: ReadonlyMap<string, string> | undefined;
  /** The other open pull requests its open pull request conflicts with. */
  pairs?: readonly PairConflict[] | undefined;
  /** The state branch on the code host, whose out docs the steps and Assumptions link. */
  stateBranchUrl?: string | undefined;
  /** The plan comment of the batch's order, which the lane and the Assumptions link. */
  planComment?: string | undefined;
  /** The sub-issues its approved plan opened, once all are, which the On tap line names. */
  subIssues?: readonly number[] | undefined;
  /** The issues its approved plan still waits for, which the On tap line names. */
  awaited?: readonly PlanBlocker[] | undefined;
  /** Its order's sub-orders, in merge order, once it is split. */
  subOrderPulls?: readonly SubOrderRow[] | undefined;
  /** The Brewery issue the comment is on, whose number its session line names; the batch's issue. */
  order?: number | undefined;
  /** How its `Next:` and handover lines name its work, which a batch that is not the latest does by id; `order`. */
  called?: string | undefined;
  /** The Brewery issues its security findings opened once its pull requests merged. */
  filed?: readonly FiledIssue[] | undefined;
  /** The GitHub login gh uses, which the lines of who answered, approved, paused, stopped, cancelled or allowed a push name; none says "a person". */
  login?: string | undefined;
  /** What resolved the stops that had the fingerprint of its stop, which a Stuck batch recommends from. */
  remedies?: readonly Remedy[] | undefined;
  /** The proof branch on the code host, whose folder a Lab tech's step links. */
  proofUrl?: string | undefined;
  /** The code host of the Brewery's and its repositories' files; default github.com. */
  githubUrl?: string | undefined;
  /** The leftovers issues of target repositories that took a section of it. */
  leftovers?: readonly FiledLeftovers[] | undefined;
  /** Each open pull request that is not ready to merge (`mergeWaits`). */
  waits?: ReadonlyMap<string, Unready> | undefined;
  /** The pull request the ledger opened, whose draft state its marks tell. */
  opened?: string | undefined;
  /** The batch whose question about broken files an Ordered batch waits for. */
  asker?: string | undefined;
  /** What each pull request that waits for another says of it, by its URL (`awaitedText`). */
  awaiting?: ReadonlyMap<string, string> | undefined;
}

/**
 * The status comment's text for `batch`, without its marker: its lane, its recipe's `steps` (the
 * steps the batch has when the recipe is unknown), after the step whose answer chose the recipe,
 * with the current one marked, the `sensitive` files its pushed change touches, the assumptions of
 * its out docs and, on tap, its pull requests, with a link to the `brief` that says one is ready to
 * merge, or a line that none is, and the body the latest round `left` as it is. Every text a brewer
 * or an issue wrote is one escaped line.
 */
export const renderStatus = (
  batch: Batch,
  steps?: readonly string[],
  {
    isCommit = () => false,
    paused,
    sensitive,
    brief,
    left,
    open,
    theirs,
    pairs = [],
    stateBranchUrl,
    planComment,
    subIssues,
    awaited,
    subOrderPulls = [],
    order = batch.issue,
    called = String(order),
    filed = [],
    login,
    remedies = [],
    proofUrl,
    githubUrl,
    leftovers = [],
    waits = new Map(),
    opened,
    asker,
    awaiting = new Map(),
    unread,
  }: StatusOptions = {},
): string => {
  // Only what can be shown is read, on one line: an out doc of 1 MiB would cost a second a pass.
  const told: Told = (text, stepId, most = longest, cut = (kept) => kept) => {
    const shown = text
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, most + scanned - longest);
    const kept = withoutSecrets(shown, stepId, isCommit);
    return plainWithin(kept === shown ? cut(kept) : kept, most);
  };
  // The step whose answer chose the recipe ran before it, and no recipe lists it: first. Then the
  // recipe's steps, then any the batch has that the recipe no longer lists.
  const choosing = batch.recipe?.source === 'human' ? batch.recipe.askedBy : undefined;
  const before = choosing !== undefined && batch.steps.has(choosing) ? [choosing] : [];
  const stepIds = [
    ...new Set([...before, ...(steps ?? []), ...batch.steps.keys(), ...(batch.skipped ?? [])]),
  ];
  const stuck = stuckSection(batch, told, called, login, remedies, planComment);
  // A blank line ends the list, or GitHub would read the line after it as part of the last point.
  const points = scopeLines(batch, isCommit);
  const sections = [
    [`### Foedrum · batch ${code(batch.id)}`],
    [
      ...laneText(
        batch,
        told,
        String(order),
        login,
        planComment,
        subIssues,
        subOrderPulls,
        unreadyOnTap(batch, waits),
        awaited,
        asker,
      ),
      ...(points.length === 0 ? [] : [...points, '']),
      ...failingLines(batch, told),
      ...(unread === undefined
        ? []
        : [
            `⏳ **Waits**: its files at ${code(unread.commit)} cannot be read: ${told(unread.why, '')}`,
          ]),
      ...orderEndLines(subOrderPulls),
      ...subOrderPulls.map((row) => subOrderPullLine(row, login)),
      ...(paused === undefined ? [] : [pauseText(paused, login)]),
      ...nextLines(
        batch,
        subIssues,
        subOrderPulls,
        called,
        brief,
        open,
        waits,
        opened,
        awaiting,
        awaited,
      ),
    ],
    ...(stuck.length === 0 ? [] : [stuck]),
    [
      recipeText(batch.recipe),
      ...pathLines(batch, told, login),
      ...stepIds.flatMap((stepId) => [
        stepLine(batch, stepId, told, stateBranchUrl, login, proofUrl),
        ...nextStepLines(batch, stepId),
        ...allowedLines(batch, stepId, told, login),
        ...coverageLines(batch, stepId, told),
        ...unjudgedLines(batch, stepId, told),
      ]),
    ],
  ];
  const replaced = replacedLines(batch, login);
  if (replaced.length > 0) sections.push(replaced);
  const ranWith = statusFileLines(batch, githubUrl);
  if (ranWith.length > 0) sections.push([filesHeading, ...ranWith]);
  // After the steps and before the sections that grow with the out docs, so a cut keeps it.
  const decisions = decisionLines(batch);
  if (decisions.length > 0) sections.push(decisions);
  if (sensitive !== undefined) {
    sections.push([sensitiveLine(sensitive), ...unmeasuredLines(sensitive)]);
  }
  // Before the sections that grow too, as a person accepted what these say.
  const past = pastSkipLines(batch, told);
  if (past.length > 0) sections.push(['**Past a skip**', ...past]);
  const stale = staleMapLines(batch);
  if (stale.length > 0) sections.push(stale);
  const named = unreportedOf(batch);
  if (named !== undefined) {
    sections.push([unreportedLine(named.unreported, (name) => told(name, named.stepId))]);
  }
  const assumptions = assumptionLines(batch, stepIds, told, stateBranchUrl, planComment);
  if (assumptions.length > 0) sections.push(['**Assumptions**', ...assumptions]);
  const tests = testLines(batch, stepIds, told);
  if (tests.length > 0) sections.push(['**Tests**', ...tests]);
  const findings = [...findingLines(batch, stepIds, told), ...survivorLines(batch, stepIds, told)];
  if (findings.length > 0) sections.push(['**Findings**', ...findings]);
  // A security finding's issue is never said what it is, as a comment can be quoted onward.
  const filedLines = [
    ...filed.map(({ number }) => `- #${number}: an issue opened in the Brewery`),
    ...leftovers.map(
      ({ repo, issue, items }) =>
        `- ${repo}#${issue}: ${counted(items, 'item')} in the leftovers issue`,
    ),
  ];
  if (filedLines.length > 0) sections.push(['**Filed**', ...filedLines]);
  const risksLeft = riskLeftLines(batch, stepIds, told);
  if (risksLeft.length > 0) sections.push(['**Risk left**', ...risksLeft]);
  // How many, never what they say: an earlier login's comment may be let back into an order.
  const handed = handoversOf(batch).length;
  if (handed > 0) {
    // What a handover is, and that it is a proposal.
    const notes =
      handed === 1
        ? '1 note the brewers left (a proposal, not used by this batch): read it'
        : `${handed} notes the brewers left (proposals, not used by this batch): read them`;
    sections.push([`${notes} with ${code(`foedrum handover ${called}`)}`]);
  }
  const simplifications = simplificationLines(batch, stepIds, told);
  if (simplifications.length > 0) sections.push(['**Simplifications**', ...simplifications]);
  const receipts = receiptLines(batch, told);
  if (receipts.length > 0) sections.push(['**Receipts**', ...receipts]);
  const leftOut = learningsLeftOut(batch);
  if (leftOut.length > 0) sections.push(['**Accepted, but left out**', ...leftOut]);
  if (batch.lane.kind === 'on_tap') {
    const pullRequests = followedPullRequests(batch);
    sections.push(
      pullRequests.length === 0
        ? [
            // A split order's work is its sub-orders' pull requests, which the rows list.
            subOrderPulls.length > 0 ? SPLIT : planned(batch) ? PLANNED : 'No pull request.',
          ]
        : [
            '**Pull requests**',
            ...onePerPullRequest(pullRequests, [
              ...pullRequests.flatMap(
                (url) => baseCheckLine(batch, url, open, theirs?.get(url)) ?? [],
              ),
              ...pairs.map(pairLine),
              ...openCheckLines(batch, open),
              // The merge brief of the record that makes it ready now.
              ...(brief === undefined || !('comment' in brief)
                ? []
                : [
                    `- ${link(brief.pullRequest)} ${briefedAs(waits.get(brief.pullRequest))} on ${code(shortSha(brief.head))}: ${link(`${brief.pullRequest}#issuecomment-${brief.comment}`)}`,
                  ]),
              // An open pull request with no current brief, or one that no longer holds.
              ...(brief === undefined || 'comment' in brief
                ? []
                : [
                    brief.held === undefined
                      ? `- ${link(brief.pullRequest)} is not ready to merge yet: no merge brief`
                      : `- ${link(brief.pullRequest)} is not ready to merge yet: its merge brief ${link(`${brief.pullRequest}#issuecomment-${brief.held.comment}`)} no longer holds on ${code(shortSha(brief.held.head))}`,
                  ]),
              // A body someone edited, or one with no marker, is not rendered again.
              ...(left === undefined
                ? []
                : [`- ${link(left.pullRequest)} is left as it is: ${leftBodyText[left.left]}`]),
            ]),
          ],
    );
  }
  return cutForComment(sections.map((lines) => lines.join('\n')).join('\n\n'));
};

const revisions = commentRevisions('status', 'status comment');

/**
 * The id of the status comment of `batchId` the latest recorded revision made or edited, or
 * undefined before its first: a comment deleted by hand is made again with a new id.
 */
export const statusCommentOf = (state: State, batchId: string): number | undefined =>
  revisions.latest(state, batchId).latest?.comment;

/** The open pull request of `batch` whose body its latest round left as it is. */
const leftBody = (state: State, batch: Batch): LeftBody | undefined => {
  const body = latestBody(state, batch.id);
  const url = openedPullRequest(state, batch.id);
  if (body === undefined || !('left' in body) || url === undefined) return undefined;
  if (batch.pullRequestEnds?.[url] !== undefined) return undefined;
  return { pullRequest: url, left: body.left };
};

/**
 * The revision of the status comment of `batchId` that the recorded events call for: the next one
 * when the batch's text is not the one the latest revision showed, else none. A claimed batch's is
 * on the Brewery issue that is its order, and none is due before that is recorded.
 */
const statusDue = (
  state: State,
  batchId: string,
  recipes: Recipes,
  /** How the comment, on an issue of the Brewery, names a pull request (`namedIn`). */
  named: (other: string) => string,
  steps?: readonly string[],
  stateBranchUrl?: string,
  planComment?: string,
  login?: string,
  proofUrl?: string,
  repositories?: Repositories,
  githubUrl?: string,
  unread?: UnreadCommit,
): DueRevision | undefined => {
  const batch = state.batches.get(batchId);
  // A batch that ended is done: its comment showed that, and nothing reads a text it no longer has.
  if (batch === undefined || batch.endShown === true) return undefined;
  // What a batch's end opens is due only until its comment shows that end, and is held while the
  // batch waits: the end is shown once the files are read.
  if (unread !== undefined && batchEnded(batch)) return undefined;
  const issue = breweryIssueOf(state, batch);
  if (issue === undefined) return undefined;
  const { next: revision, latest: previous } = revisions.latest(state, batchId);
  // The latest push of the pull request recorded the sensitive files.
  const pushed = latestPush(state, batchId);
  const paused = shownPause(state, batch);
  const text = renderStatus(batch, steps, {
    isCommit: knownCommits(state, batchId),
    paused,
    sensitive: pushed?.sensitive,
    brief: briefLine(state, batch, recipes),
    left: leftBody(state, batch),
    open: openOf(state, batch),
    theirs: handChecked(state, batch),
    pairs: pairsOf(state, batch).conflicts,
    stateBranchUrl,
    planComment,
    subIssues: allSubIssues(state, batchId),
    awaited: planWaits(state, batch),
    subOrderPulls: batchRows(state, batch),
    order: issue,
    called: calledAs(state, batch),
    filed: filedIssues(state, batchId),
    login,
    remedies: remediesFor(state, batch),
    proofUrl,
    githubUrl,
    leftovers: filedLeftovers(state, batch, recipes),
    waits: mergeWaits(state, batch, recipes),
    opened: openedPullRequest(state, batch.id),
    asker: waitsForAsker(state, batchId, repositories)?.id,
    awaiting: awaitingOf(batch, named),
    unread,
  });
  const digest = digestOf(text);
  if (previous?.digest === digest) return undefined;
  const open = !batchEnded(batch);
  const due = { key: revisions.keyOf(batchId, revision), issue, text, digest, open };
  return previous === undefined ? due : { ...due, previous };
};

export interface StatusEffectsOptions {
  /** The Brewery's repository, `owner/name`, where its issues are. */
  brewery: string;
  comments: StatusComments;
  recipes: Recipes;
  repositories?: Repositories | undefined;
  clock: () => Date;
  /** The state branch on the code host, `https://<host>/<brewery>/blob/foedrum/state`. */
  stateBranchUrl?: string;
  /** The proof branch on the code host, `https://<host>/<brewery>/blob/foedrum/proof`; none links none. */
  proofUrl?: string;
  /** The code host of the Brewery's and its repositories' files; default github.com. */
  githubUrl?: string;
  /** The address of the plan comment of a batch's order, once it has one. */
  planComment?: (state: State, batchId: string) => string | undefined;
  /** The GitHub login gh uses, which the comment names for who answered, approved, paused, stopped, cancelled or allowed a push; none says "a person". */
  login?: string;
  /** Who can read each repository; without it, only the Brewery's own pull requests are named. */
  visibility?: VisibilityOf;
  /** Why a batch waits for its repository's files, when it does: no event says it. */
  unread?: (batchId: string) => UnreadCommit | undefined;
}

const minuteMs = 60_000;

/**
 * The steps of `recipe` the status comment lists before the batch reaches them: all but a step
 * only a person's choice schedules, which it lists once it has an attempt.
 */
const listedSteps = (recipe: Recipe | undefined): readonly string[] | undefined => {
  if (recipe === undefined) return undefined;
  const chosen = new Set(ChosenBy.options.map((option) => recipe.chosen(option)));
  return recipe.steps.filter((stepId) => !chosen.has(stepId));
};

/**
 * The status comment of every batch of a Brewery issue, a claimed batch's order included, for the
 * driver: a revision whenever its text changed, at most one a minute per batch, except its first
 * and one that shows it ended or Stuck, which are due at once.
 */
export const statusEffects = (options: StatusEffectsOptions): DriverEffects => {
  const { brewery, comments, recipes, clock, stateBranchUrl, proofUrl, planComment, login } =
    options;
  const named = namedIn(options.visibility ?? (() => 'unknown'), brewery, link);
  // When this driver last applied or found a revision of each batch.
  const lastAt = new Map<string, number>();
  const status = revisions.effects(brewery, comments, (due) =>
    lastAt.set(due.key.batchId, clock().getTime()),
  );
  // The revision each state calls for, by batch. A state is never changed, only replaced, so one
  // the driver reads again (its next pass with no new event, the record after a pass) is rendered
  // once, until why its batch waits changes; the minute below reads the clock at every call.
  type Worked = { why: string | undefined; due: DueRevision | undefined };
  const worked = new WeakMap<State, Map<string, Worked>>();
  const revisionOf = (state: State, batchId: string): DueRevision | undefined => {
    const byBatch = worked.get(state) ?? new Map<string, Worked>();
    worked.set(state, byBatch);
    const unread = options.unread?.(batchId);
    const known = byBatch.get(batchId);
    if (known !== undefined && known.why === unread?.why) return known.due;
    const batch = state.batches.get(batchId);
    const name = batch?.recipe?.name;
    const bound = recipesFor(recipes, state, batchId, options.repositories);
    // A batch whose end was shown has no revision due, so nothing renders its plan comment either.
    const due =
      batch === undefined || batch.endShown === true
        ? undefined
        : statusDue(
            state,
            batchId,
            bound,
            named,
            name === undefined ? undefined : listedSteps(bound.find(name)),
            stateBranchUrl,
            planComment?.(state, batchId),
            login,
            proofUrl,
            options.repositories,
            options.githubUrl,
            unread,
          );
    byBatch.set(batchId, { why: unread?.why, due });
    return due;
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      const due = revisionOf(state, batchId);
      if (batch === undefined || due === undefined) return [];
      // The lanes where a run may end, so no later pass shows them: `foedrum brew` exits at Stuck
      // too, and only a person's command takes a batch out of Stuck.
      const { kind } = batch.lane;
      const atOnce = kind === 'on_tap' || kind === 'cancelled' || kind === 'stuck';
      const last = lastAt.get(batchId);
      if (due.previous !== undefined && !atOnce && last !== undefined) {
        if (clock().getTime() - last < minuteMs) return [];
      }
      return [status.due(due)];
    },
    target: status.target,
  };
};
