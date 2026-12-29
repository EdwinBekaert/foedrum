// What a Stuck batch says to a person in full, after the sentence of what happened: what the person
// decides, each option the stop offers with its command and what it does, and what Foedrum
// recommends from the facts it recorded or that it cannot tell which option is right, with what to
// read (docs/design/humans/states.md). `foedrum stuck` and the status comment write these lines each in their
// own markup.

import { allInClaudeFolder, ownFoldersNamed } from '../schemas/claude-folder.ts';
import type { RoundsOut, StuckOption, StuckReason } from '../schemas/events.ts';
import { pullRequestOf } from '../schemas/events.ts';
import type { InfectionVerdict, Question } from '../schemas/step-outcome.ts';
import { replaceable } from './broken-project.ts';
import type { Attempt, Batch } from './fold.ts';
import { issueUrl } from './order-changes.ts';
import { atGate } from './plan-applied.ts';
import { atScope } from './scope-review.ts';
import type { Remedy } from './stop-history.ts';
import { plainReason } from './supervisor.ts';

/**
 * What a person types after `foedrum answer <n>` to answer the open findings of a findings stop,
 * each finding by its number in exactly one of the two lists.
 */
export const FINDINGS_ANSWER = 'fix <numbers> ignore <numbers>';

/** What a person types for open findings that are all left for a person: no brewer can fix them. */
const IGNORE_ANSWER = 'ignore <numbers>';

/** What a person types after `foedrum answer <n>` for the findings of `roundsOut`, when it lists any. */
export const findingsAnswer = (roundsOut: RoundsOut | undefined): string =>
  leftForPerson(roundsOut) ? IGNORE_ANSWER : FINDINGS_ANSWER;

/** What a person may add to any answer: words for the session or the round that reads the answer. */
const NOTE = '[--note "<text>"]';

const ACCEPT_SOME = `1,3 ${NOTE}`;
const ACCEPT_NONE = `none ${NOTE}`;
const BREW = `brew ${NOTE}`;

/**
 * What a person types after `foedrum answer <n>` at each stop that takes typed words, each with the
 * note: a quoted answer for each of `count` questions, in order; the open findings by number or all
 * of them; the proposals to accept by number, or none; brew a bug report or close it.
 */
export const answerForms = {
  questions: (count: number): string =>
    `${Array.from({ length: count }, (_, n) => `"<answer ${n + 1}>"`).join(' ')} ${NOTE}`,
  findings: [`${FINDINGS_ANSWER} ${NOTE}`, `fix all ${NOTE}`],
  proposals: [ACCEPT_SOME, ACCEPT_NONE],
  // The answer to a recipe choice takes no note: no brewer reads it.
  recipe: '"<recipe>"',
  // The answers to a stop on a secret take no note: no brewer reads them.
  sanitize: ['continue', 'keep', 'stop'],
  // So do those to a stop on text Foedrum cleaned: there is no secret to keep.
  cleaned: ['continue', 'stop'],
  // A close takes no note: it ends the batch, and no brewer is left to read it.
  verdict: [BREW, 'close'],
};

/** Whether the questions of a stop are the engine's list of proposals: only it holds lessons. */
export const listsProposals = ({
  questions,
}: Extract<StuckReason, { kind: 'needs_input' }>): boolean =>
  questions.some(({ lessons }) => lessons !== undefined);

/** The verdict of a check of a bug report and the lines of evidence that show it. */
interface Verdict {
  verdict: InfectionVerdict;
  evidence: readonly string[];
}

/** The verdict that `questions` hold, in the first that holds one with its evidence. */
export const verdictOf = (questions: readonly Question[]): Verdict | undefined =>
  questions.flatMap(({ verdict, evidence }) =>
    verdict === undefined || evidence === undefined ? [] : [{ verdict, evidence }],
  )[0];

/** The verdict a stop of `reason` is at, when the step that asked chooses one; none at another stop. */
export const verdictAt = (reason: StuckReason): Verdict | undefined =>
  reason.kind === 'needs_input' && reason.choosesVerdict === true
    ? verdictOf(reason.questions)
    : undefined;

/** The forms of `answer` at a stop of `reason` that takes typed words; none at another stop. */
export const answerFormsOf = (reason: StuckReason): string[] => {
  switch (reason.kind) {
    case 'blocked':
      return leftForPerson(reason.roundsOut) ? [IGNORE_ANSWER] : answerForms.findings;
    case 'order_changed':
      return ['continue', 'stop'];
    case 'proof_changed':
      return ['continue', 'skip'];
    case 'push_refused':
      return ['allow "..."', 'stop'];
    case 'guest_brief':
      return ['post', 'stop'];
    case 'broken_project':
      return replaceable(reason) ? ['again', 'replace', 'cancel'] : ['again', 'cancel'];
    case 'sanitize':
      return reason.cleaning === undefined ? answerForms.sanitize : answerForms.cleaned;
    case 'needs_input':
      if (reason.choosesRecipe === true) return [answerForms.recipe];
      if (reason.choosesVerdict === true) return answerForms.verdict;
      return listsProposals(reason)
        ? answerForms.proposals
        : [answerForms.questions(reason.questions.length)];
    default:
      return [];
  }
};

/** Each of `forms` as the line to type for the batch `called`, one or the other. */
export const typedAnswers = (called: string, forms: readonly string[]): string =>
  forms.map((form) => `foedrum answer ${called} ${form}`).join(' or ');

/**
 * What heads the open findings of a findings stop that lists only findings under an agent's own
 * folder: no brewer may change a file there, so another round would not help.
 */
export const forAPersonHeading = (): string =>
  `Left for a person: no brewer can change a file under ${ownFoldersNamed()}`;

/**
 * Whether a findings stop lists only findings under an agent's own folder; a stop that lists none
 * does not.
 */
export const leftForPerson = (roundsOut: RoundsOut | undefined): boolean =>
  roundsOut !== undefined && roundsOut.more === 0 && allInClaudeFolder(roundsOut.open);

type Moving = Exclude<StuckOption, 'answer'>;

/** What each option that is not an answer does. */
const OPTION_DOES: Readonly<Record<Moving, string>> = {
  approve: 'sign off the plan, or give your go at a gate',
  lauter: 'correct the plan in a session',
  retry: 'give the step another attempt',
  skip: 'go on after the step',
  recipe: 'brew with another recipe, from the first step',
  rewind: 'take the batch back to a step',
  cancel: 'end the batch',
};

/** What `option` does at a stop of `reason`: a skip names the step it goes on to when the stop knows it. */
export const optionDoes = (reason: StuckReason, option: Moving): string =>
  option === 'skip' && reason.kind === 'blocked' && reason.skipsTo !== undefined
    ? `go on to ${reason.skipsTo}, after the step that sent this round`
    : OPTION_DOES[option];

/** What `retry` and `recipe` do for a batch no recipe was chosen for: it has no step and no recipe yet. */
export const ROUTING_DOES = {
  retry: 'route it again, by a new deadline',
  recipe: 'brew it with this recipe, from the first step',
} as const;

/** What `retry` does at a stop on a push the remote refused or a branch another pull request holds. */
export const PUSH_AGAIN = 'push the branch once more';

/** What an option does in a stop where it does not do what it does in the others. */
const DOES_IN: Partial<Record<StuckReason['kind'], Partial<Record<Moving, string>>>> = {
  routing: ROUTING_DOES,
  plan_review: { retry: 'plan it again' },
  attempts_exhausted: { retry: `${OPTION_DOES.retry}; it runs the step again on the same code` },
};

/** What each option takes after the batch's number: what a person chooses is in angle brackets. */
const TAKES: Readonly<Record<Moving, string>> = {
  approve: '',
  lauter: '',
  retry: '',
  skip: '',
  recipe: ' <recipe> "..."',
  rewind: ' <step> <owner/name>=<commit>',
  cancel: '',
};

/**
 * What `option` takes after the batch's number at a stop of `reason`: a rewind at a pull request that
 * failed its checks has its repository and the full commit of the head recorded, so only the step is
 * left to choose; every other stop leaves the repository and the commit to the person. The `Next:`
 * line of the status comment fills in the same.
 */
export const takes = (reason: StuckReason, option: Moving): string =>
  option === 'rewind' && reason.kind === 'pull_request_failed'
    ? ` <step> ${pullRequestOf(reason.pullRequest).repo}=${reason.head}`
    : TAKES[option];

/** What the person decides at a stop of each reason. */
const DECIDES: Readonly<Record<StuckReason['kind'], string>> = {
  needs_input: 'what each question is answered with, or whether the batch goes another way',
  blocked:
    'whether what blocked the step is gone, so it can run again, or the batch goes another way',
  attempts_exhausted:
    'whether another attempt can pass where the last ones failed, or the batch goes another way',
  deadline_passed: 'whether the step is worth another attempt, or the batch goes another way',
  waiting_for_session: 'whether to open the session of the step now, or the batch goes another way',
  failing:
    'whether the failure has passed, so the step can run again, or the batch goes another way',
  stalled: 'whether the step is still worth its time, or the batch goes another way',
  routing: 'which recipe the batch brews with, or whether it ends',
  pull_request_failed:
    'whether another attempt can mend the pull request, or the batch goes another way',
  plan_review: 'whether the batch may go on as it is, or must be corrected or planned again',
  stopped: 'whether the batch goes on from where it stopped, or ends',
  order_changed: 'whether the order as it is now is still the one to brew, or the batch ends',
  head_moved:
    'whether the pull request at the head it has now is the one to brew: end the batch, then order it again',
  sanitize:
    'whether the secret is edited out of the issue, or what the scan found is no secret, or the batch ends',
  proof_changed:
    'whether the issue as it is now is still the one to prove, or the proof is left out',
  push_refused: 'whether what the scan found may be pushed, or the batch ends',
  guest_brief:
    'whether the brief of the guest tasting is posted on the pull request, or the batch ends',
  broken_project:
    "whether the repository's broken files are read again, other versions of them run, or the order ends",
};

/** What the person decides at a stop on text Foedrum cleaned, or could not edit. */
const DECIDES_CLEANED =
  'whether the issue as it is now, with the text aimed at an AI agent out of it, is the one to brew, or the batch ends';

/** What the person decides at a verdict's stop. */
const DECIDES_VERDICT =
  'whether to close the report with its verdict, or brew it anyway, or the batch goes another way';

/** A pilot's scope stops as `plan_review` does, with words of its own. */
const DECIDES_SCOPE =
  'whether the batch may go on with the scope as it is, or must be scoped again';
const SCOPE_DOES: Partial<Record<Moving, string>> = {
  approve: 'sign off the scope',
  retry: 'scope it again',
};

/** What the person decides at a stop of `reason`; `batch` tells a scope's review from a plan's. */
export const decidesWhat = (reason: StuckReason, batch?: Batch): string => {
  if (atScope(reason, batch)) return DECIDES_SCOPE;
  if (reason.kind === 'needs_input' && reason.choosesVerdict === true) return DECIDES_VERDICT;
  return reason.kind === 'sanitize' && reason.cleaning !== undefined
    ? DECIDES_CLEANED
    : DECIDES[reason.kind];
};

/** One option of a stop: the command a person types, and what it does. */
interface StuckLine {
  command: string;
  does: string;
}

/** The lines of `answer`, which differ by what the stop asks. */
const answerLines = (reason: StuckReason, called: string): StuckLine[] => {
  const answer = (words: string, does: string): StuckLine => ({
    command: `foedrum answer ${called} ${words}`,
    does,
  });
  switch (reason.kind) {
    case 'needs_input':
      if (reason.choosesRecipe === true) {
        return [
          answer(answerForms.recipe, 'choose the recipe that brews the order, from its first step'),
        ];
      }
      if (reason.choosesVerdict === true) {
        return [
          answer(BREW, 'brew the order anyway, from the step after the check'),
          answer('close', 'comment the verdict on the report, close it and end the batch'),
        ];
      }
      return listsProposals(reason)
        ? [
            answer(ACCEPT_SOME, 'accept the proposals with these numbers, and no other'),
            answer(ACCEPT_NONE, 'accept no proposal'),
          ]
        : [
            answer(
              answerForms.questions(reason.questions.length),
              'answer the questions above, one answer each, in order',
            ),
          ];
    case 'sanitize':
      return reason.cleaning === undefined
        ? [
            answer(
              'continue',
              'brew the order once the secret is edited out; the issue is scanned again',
            ),
            answer(
              'keep',
              'judge that what the scan found is no secret, edit nothing, and brew the order',
            ),
            answer('stop', 'end the batch'),
          ]
        : [
            answer(
              'continue',
              'brew the order with the issue as it is now; where GitHub refused an edit, the issue is checked again first',
            ),
            answer('stop', 'end the batch'),
          ];
    case 'order_changed':
      return [answer('continue', 'brew the order as it is now'), answer('stop', 'end the batch')];
    case 'proof_changed':
      return [
        answer('continue', 'run the proof on the issue as it is now'),
        answer('skip', 'leave this proof out'),
      ];
    case 'push_refused':
      return [
        answer('allow "..."', 'let the push of this commit go, with your reason'),
        answer('stop', 'end the batch'),
      ];
    case 'guest_brief':
      return [
        answer('post', 'comment the brief on the pull request, once'),
        answer('stop', 'end the batch, and post nothing'),
      ];
    case 'broken_project':
      return [
        answer('again', 'read the files on the base again, as they are by then'),
        ...(replaceable(reason)
          ? [
              answer(
                'replace',
                "run the Brewery's or the default version of each broken file, until the files change",
              ),
            ]
          : []),
        answer('cancel', 'end this order; the next one that waits asks, if they are still broken'),
      ];
    // Only a stop that lists open findings has a fix round to take a note.
    case 'blocked':
      if (leftForPerson(reason.roundsOut)) {
        return [answer(IGNORE_ANSWER, 'ignore each open finding by its number')];
      }
      return [
        answer(
          reason.roundsOut === undefined ? FINDINGS_ANSWER : `${FINDINGS_ANSWER} ${NOTE}`,
          'answer each open finding by its number: fix it or ignore it; fix all fixes every one',
        ),
      ];
    // `stuckOptions` offers no answer at the other stops, so there is no line to write. Each is
    // named, so a new reason fails to compile here until it is placed.
    case 'attempts_exhausted':
    case 'deadline_passed':
    case 'waiting_for_session':
    case 'failing':
    case 'stalled':
    case 'routing':
    case 'pull_request_failed':
    case 'plan_review':
    case 'stopped':
    case 'head_moved':
      return [];
  }
};

/**
 * Why `batch` takes no answer, when it is at a findings stop that lists only some of its open
 * findings, and the commands to type instead; undefined at any other stop.
 */
export const whyNoAnswer = (batch: Batch, called: string): string | undefined => {
  const { lane } = batch;
  if (lane.kind !== 'stuck' || lane.options.includes('answer')) return undefined;
  const { reason } = lane;
  if (reason.kind !== 'blocked' || reason.roundsOut === undefined || reason.roundsOut.more === 0) {
    return undefined;
  }
  const { open, more } = reason.roundsOut;
  const instead = stuckLines(reason, ['skip', 'rewind'], called).map(({ command }) => command);
  return `batch ${batch.id} does not offer answer: its stop has ${open.length + more} open findings and lists only ${open.length}, so none is answered by its number; type ${instead.join(' or ')}`;
};

/** Each option of a stop of `reason` that offers `options`, as its line for the batch `called`. */
export const stuckLines = (
  reason: StuckReason,
  options: readonly StuckOption[],
  called: string,
  batch?: Batch,
): StuckLine[] => {
  const scope = atScope(reason, batch) ? SCOPE_DOES : undefined;
  return options.flatMap((option) =>
    option === 'answer'
      ? answerLines(reason, called)
      : [
          {
            command: `foedrum ${option} ${called}${takes(reason, option)}`,
            does:
              option === 'retry' && reason.kind === 'blocked' && reason.pushRejected === true
                ? PUSH_AGAIN
                : (scope?.[option] ?? DOES_IN[reason.kind]?.[option] ?? optionDoes(reason, option)),
          },
        ],
  );
};

type Exhausted = Extract<StuckReason, { kind: 'attempts_exhausted' }>;

/** `text` on one line: whitespace of any kind, a line break too, becomes one space. */
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The attempts of a step, latest first. */
export const latestFirst = (batch: Batch, stepId: string): Attempt[] =>
  [...(batch.steps.get(stepId)?.attempts.values() ?? [])].sort((a, b) => b.attempt - a.attempt);

/**
 * How an attempt of a step failed, when it finished failed; undefined for any other attempt, and for
 * one its outcome marks as killed at the step's deadline (`timedOut`): its reason reads the same
 * each time, though a retry with a new deadline can pass.
 */
const failedFor = (attempt: Attempt | undefined): string | undefined => {
  if (attempt?.phase !== 'finished' || attempt.outcome.kind !== 'failed') return undefined;
  return attempt.outcome.timedOut === true ? undefined : attempt.outcome.reason;
};

/**
 * The reason the last two attempts of the step an exhausted stop is at both failed for, in the run
 * since its latest rewind or recipe choice (`runStarts`); undefined when they did not fail
 * for one reason, a kill at the step's deadline excepted. A parallel group's children each have
 * their own attempts, so each counts alone.
 */
const repeatedReason = (batch: Batch, reason: Exhausted): string | undefined => {
  const from = batch.runStarts?.[reason.stepId] ?? 1;
  const [last, before] = latestFirst(batch, reason.stepId).filter(({ attempt }) => attempt >= from);
  const failed = failedFor(last);
  return failed !== undefined && failed === failedFor(before) ? failed : undefined;
};

/**
 * What the facts recorded say of a stop's options, by a fixed list of rules that never asks a
 * model. The rules, in order: retry is not recommended when the step's last two attempts failed
 * for the same reason (`repeated`), since it runs the same step on the same code; else the retry or
 * rewind the stop offers that most often resolved the stops of its fingerprint (`best`), from
 * `remedies`.
 */
export const recommendationOf = (
  batch: Batch,
  reason: StuckReason,
  remedies: readonly Remedy[],
): { repeated?: string; best?: Remedy } => {
  if (reason.kind === 'attempts_exhausted') {
    const repeated = repeatedReason(batch, reason);
    if (repeated !== undefined) return { repeated };
  }
  const offered = batch.lane.kind === 'stuck' ? batch.lane.options : [];
  // A stable sort: of equal counts, the remedy the log holds first stays first.
  const [best] = remedies
    .filter(
      ({ command: name, worked }) =>
        (name === 'retry' || name === 'rewind') && offered.includes(name) && worked > 0,
    )
    .sort((a, b) => b.worked - a.worked);
  return best === undefined ? {} : { best };
};

/**
 * What Foedrum recommends at a stop (`recommendationOf`), or that it cannot tell which option is
 * right, and what to read: `command` writes a command or a link as the reader shows it, and
 * `told` writes a failure reason as the reader shows one.
 */
export const cannotTellText = (
  batch: Batch,
  reason: StuckReason,
  called: string,
  command: (text: string) => string,
  told: (text: string, stepId: string) => string = oneLine,
  remedies: readonly Remedy[] = [],
): string => {
  const { repeated, best } = recommendationOf(batch, reason, remedies);
  if (repeated !== undefined) {
    const { stepId } = reason as Exhausted;
    return `Foedrum does not recommend ${command(`foedrum retry ${called}`)}: the last two attempts of ${command(stepId)} failed for the same reason (${told(plainReason(repeated), stepId)}), and a retry runs the same step on the same code.`;
  }
  if (best !== undefined) {
    // A rewind takes what its option line takes, with the step filled in, since a rewind with the step
    // alone is refused. The step is a person's word, possibly typed in a GitHub comment: it stays on one line.
    const { toStepId } = best;
    const step =
      toStepId === undefined
        ? ''
        : takes(reason, 'rewind').replace('<step>', () => oneLine(toStepId));
    return `Foedrum recommends ${command(`foedrum ${best.command} ${called}${step}`)}: it resolved a stop like this one and the batch got past it ${best.worked} of ${best.tried} times before.`;
  }
  const replay = `the batch's replay with ${command(`foedrum replay ${called}`)}`;
  const read = (): string => {
    switch (reason.kind) {
      case 'needs_input':
        return 'the questions above, and the order';
      case 'blocked':
        return reason.roundsOut === undefined ? replay : 'the open findings above';
      case 'plan_review':
        if (atGate(batch, reason)) return replay;
        return atScope(reason, batch) ? "the scope's points above" : 'the plan and its assumptions';
      case 'order_changed':
      case 'sanitize':
        return batch.repo === undefined
          ? "the order's issue"
          : `the order at ${command(issueUrl(batch.repo, batch.issue))}`;
      case 'proof_changed':
        return `the issue at ${command(issueUrl(reason.repo, reason.issue))}`;
      case 'push_refused':
        return 'the findings above';
      case 'guest_brief':
        return 'the pull request, and the brief Foedrum would post on it';
      case 'broken_project':
        return 'the broken files above';
      case 'attempts_exhausted':
      case 'deadline_passed':
      case 'waiting_for_session':
      case 'failing':
      case 'stalled':
      case 'routing':
      case 'pull_request_failed':
      case 'stopped':
        return replay;
      case 'head_moved':
        return 'the pull request above, and the commits it moved between';
    }
  };
  return `Foedrum cannot tell which option is right: read ${read()}.`;
};
