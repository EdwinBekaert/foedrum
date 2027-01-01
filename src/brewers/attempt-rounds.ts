// The change a Taster reviews and the earlier rounds of its step: the change input, the earlier
// rounds' findings, the commits a Gauger round left out, and the engine's fixed texts for them.

import type { AttemptRef } from '../engine/attempt-key.ts';
import { sameFinding } from '../engine/finding-text.ts';
import { attemptBefore, type Batch, placeOnPath, roundRouteOf } from '../engine/fold.ts';
import {
  answeredFindings,
  approved,
  changesPlan,
  type LensRound,
  lensRounds,
  reviewed,
  roundFindings,
  withDispositions,
} from '../engine/lens-rounds.ts';
import { latestPlan, reviewStart } from '../engine/plan-comment.ts';
import { ranIn } from '../engine/ran-in.ts';
import { type ReviewAnswer, reviewAnswers } from '../engine/review-remarks.ts';
import { inCurrentRun } from '../engine/task-tree.ts';
import { actorOf, promptDecider, typedByBarkeeper } from '../engine/typed-by.ts';
import { bounded, flatLine, MAX_ROUTE_INPUT_BYTES } from '../formats/input-text.ts';
import type { OpenFinding, Surface } from '../schemas/events.ts';
import {
  type Disposition,
  type KeptFinding,
  lensFirst,
  missingNote,
  placeOf,
} from '../schemas/out-doc.ts';
import type { GroupOf } from './attempt-routes.ts';
import { endedFields, type GitAnswer } from './clone-reads.ts';
import type { PromptInput } from './prompt.ts';

/**
 * Where the change a Taster's step that reviews a diff is given starts: the commit `batch` started
 * at in `repo`; none before any attempt recorded one.
 */
export const changeStart = (batch: Batch, repo: string): string | undefined =>
  batch.starts?.[repo.toLowerCase()]?.commit;

/** The most of a change input a prompt holds, in UTF-8 bytes. */
export const MAX_CHANGE_INPUT_BYTES = 256 * 1024;

/** The regression tests a step of the batch named: model text, untrusted. */
export interface RegressionTests {
  step: string;
  names: readonly string[];
}

/** The files of `git diff --name-status -z`: a status, then a name, or both names of a rename. */
const filesOfStatuses = (stdout: string): { status: string; names: string[] }[] => {
  const fields = endedFields(stdout);
  const files: { status: string; names: string[] }[] = [];
  for (let at = 0; at < fields.length; ) {
    const status = String(fields[at]);
    const count = /^[RC]/.test(status) ? 2 : 1;
    const names = fields.slice(at + 1, at + 1 + count);
    // A cut answer can stop between a file's status and its names.
    if (names.length === count) files.push({ status, names });
    at += 1 + count;
  }
  return files;
};

const SAID: Record<string, string> = { A: ' (added)', D: ' (deleted)' };
const SHOWN = 'The files it changes that their diff below shows, each with the bytes of its part:';
const NOT_SHOWN = `The files it changes that are not shown in their diff below, past the change input's limit of ${MAX_CHANGE_INPUT_BYTES} bytes:`;

/**
 * The list of a range's files, each with the bytes of its part of the diff, and the diff itself,
 * which stops after the last whole file that fits in `room` bytes with the list.
 */
function filesAndDiff(diff: GitAnswer, names: GitAnswer, room: number): string {
  // git prints the names and the diff's parts in one order, and a part starts only after a line
  // feed.
  const parts = diff.stdout.split(/(?<=\n)(?=diff --git )/);
  // git was stopped inside the last part it printed.
  const whole = diff.cut ? parts.length - 1 : parts.length;
  let end = 0;
  const files = filesOfStatuses(names.stdout).map(({ status, names: of }) => {
    const start = end;
    // A change of a file's type is two parts: its deletion and its addition.
    end += status === 'T' ? 2 : 1;
    const size =
      end <= whole ? `: ${Buffer.byteLength(parts.slice(start, end).join(''), 'utf8')} bytes` : '';
    const name = of.map((one) => one.replace(/[\r\n\u2028\u2029]/g, ' ')).join(' -> ');
    return { end, line: `- ${name}${SAID[status] ?? ''}${size}\n` };
  });
  const listOf = (heading: string, listed: typeof files) =>
    listed.length === 0 ? '' : `${heading}\n${listed.map(({ line }) => line).join('')}\n`;
  const unnamed = names.cut
    ? 'More changed files, past what git printed the names of, are not listed.\n\n'
    : '';
  const textShowing = (shown: number) => {
    const within = files.filter((file) => file.end <= shown);
    const left = files.slice(within.length);
    return `${unnamed}${listOf(SHOWN, within)}${listOf(NOT_SHOWN, left)}Their diff:\n${parts.slice(0, shown).join('')}`;
  };

  const none = textShowing(0);
  // Every file is in one list or the other, so showing more adds its diff to `none`, and takes at
  // most the heading over the files left out away.
  const most = room - Buffer.byteLength(none, 'utf8') + Buffer.byteLength(NOT_SHOWN, 'utf8');
  const ends = new Set(files.map((file) => file.end));
  const boundaries: number[] = [];
  let bytes = 0;
  for (const [at, part] of parts.slice(0, whole).entries()) {
    bytes += Buffer.byteLength(part, 'utf8');
    if (bytes > most) break;
    // Past the last file named, every part is a file's.
    if (ends.has(at + 1) || at >= end) boundaries.push(at + 1);
  }
  for (const shown of boundaries.reverse()) {
    const text = textShowing(shown);
    if (Buffer.byteLength(text, 'utf8') <= room) return text;
  }
  return none;
}

/**
 * The change input of a Taster that reviews a diff: the commits after `since`, the regression
 * tests the batch's steps named, the files the commits change, and their diff, held to its limit.
 * The engine reads them, so the Taster runs no git; the lists come before the diff, which the
 * limit cuts.
 */
export function changeInput(
  since: string,
  log: string,
  diff: GitAnswer,
  names: GitAnswer,
  regression: readonly RegressionTests[],
): PromptInput {
  const lists = regression.map(({ step, names: tests }) => {
    const items = tests.map((name) => `- ${flatLine(name)}\n`);
    return `The tests step ${step} named as regression tests, which pass before the change:\n${items.join('')}\n`;
  });
  const head = `The commits after ${since}, up to HEAD:
${log.trimEnd()}

${lists.join('')}`;
  const room = MAX_CHANGE_INPUT_BYTES - Buffer.byteLength(head, 'utf8');
  return {
    name: 'change',
    source: { kind: 'change', since },
    // Lists that alone pass the limit are cut here, mid-list.
    text: bounded(
      `${head}${filesAndDiff(diff, names, room)}`,
      MAX_CHANGE_INPUT_BYTES,
      'change input',
    ),
  };
}

/**
 * The latest round of a lens step before attempt `ref` that reviewed: the commit its worktree
 * started at, or `unfound` when nothing records one. None for a first round:
 * a retry, or an attempt after an answer, belongs to the round of the attempt it follows, so it
 * reviews what that round reviews.
 */
export function roundBefore(batch: Batch, ref: AttemptRef): RoundBefore | undefined {
  const step = batch.steps.get(ref.stepId);
  if (step === undefined) return undefined;
  const before = (n: number) => attemptBefore(step, n);
  let first = step.attempts.get(ref.attempt);
  while (first !== undefined && (first.retry === true || first.answered === true)) {
    first = before(first.attempt);
  }
  // A failed, cancelled or lost attempt reviewed nothing: the one before it may have.
  let earlier = first === undefined ? undefined : before(first.attempt);
  while (earlier !== undefined && !(earlier.phase === 'finished' && reviewed(earlier.outcome))) {
    earlier = before(earlier.attempt);
  }
  if (earlier === undefined) return undefined;
  const ran = ranIn(step, earlier);
  return ran === undefined
    ? { kind: 'unfound', attempt: earlier.attempt }
    : { kind: 'reviewed', attempt: earlier.attempt, ...ran.worktree };
}

/** The round before a later one, as `roundBefore` finds it. */
type RoundBefore =
  | { kind: 'reviewed'; attempt: number; repo: string; commit: string }
  | { kind: 'unfound'; attempt: number };

/**
 * What a later round of a lens step that reviews a diff is told: with the change since the round
 * before, to review only that; without it, why, and to review the whole change.
 */
export type LaterRound =
  | { kind: 'since'; step: string; commit: string }
  | { kind: 'unread'; step: string; why: string }
  // Of a guest tasting: the head its change is read from, none when it reads the whole change,
  // and whether it has earlier findings to judge.
  | { kind: 'guest'; since: string | undefined; judges: boolean };

/** What a later guest round is told of the earlier findings it is given. */
const JUDGE_EARLIER_TEXT = [
  '',
  '{earlierFindings} holds the findings the earlier tastings left open, each with its number. Judge every one of them at HEAD, and give each in your out doc\'s frontmatter under the key `earlier`, a list of `{ "id": 1, "state": "fixed", "reason": "…" }`, where `id` is the finding\'s number.',
  '',
  '- `fixed`: the defect is gone at HEAD.',
  '- `argued`: the code still does it, and its author argued well why, in a reply among the comments on the order or in the change itself.',
  '- `open`: it is still there; `reason` says why.',
  '- `reason` is one plain sentence, which is posted on the pull request.',
  '- Never raise an earlier finding again in `findings`.',
];

const guestRoundText = ({ since, judges }: Extract<LaterRound, { kind: 'guest' }>): string =>
  [
    '## A later round of a guest tasting',
    '',
    'An earlier tasting of this pull request posted its brief.',
    since === undefined
      ? 'The commits since the head reviewed then cannot be read alone, so {change} holds the whole change.'
      : `{change} holds only the commits since ${since}, the head reviewed then. Read only those for new findings.`,
    ...(judges ? JUDGE_EARLIER_TEXT : []),
  ].join('\n');

/** The engine's fixed text for every `diff/` lens of a later round. */
export function laterRoundText(round: LaterRound): string {
  switch (round.kind) {
    case 'since':
      return [
        '## A later round',
        '',
        `An earlier round of this step, ${round.step}, reviewed the change up to commit ${round.commit}. {roundChange} holds the change since that commit.`,
        '',
        '- Review only the change since the round before.',
        '- Name a defect a fix brought in as such: say in its `why` that the fix brought it in.',
        '- Leave alone what the earlier round already reviewed. {change} still holds the whole change, to read a fix in its context.',
      ].join('\n');
    case 'unread':
      return [
        '## A later round',
        '',
        `An earlier round of this step, ${round.step}, reviewed the change, but the change since the round before could not be read: ${round.why}. Review the whole change in {change}.`,
      ].join('\n');
    case 'guest':
      return guestRoundText(round);
    default: {
      const unhandled: never = round;
      throw new Error(`Unhandled round ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * One earlier round of a lens step: its attempt, its findings, with how many more its event did
 * not record, or why they could not be read, and the dispositions the brewer its findings route
 * brought back wrote.
 */
export type EarlierRound = {
  step: string;
  dispositions: readonly Disposition[];
  /** The findings ignored in an answer to a findings stop of the batch, and who ignored each. */
  ignored?: readonly { by: string; via?: Surface; finding: OpenFinding }[];
  /**
   * An approval's round that sent nothing back: what it raised and nothing answered is noted, not
   * open.
   */
  noted?: true;
} & (
  | { findings: readonly KeptFinding[]; more?: number }
  | { unread: string }
  /** A review round: each remark of the reviews that sent the batch back, and its answer. */
  | { remarks: ReviewAnswer['remarks'] }
);

/**
 * The earlier rounds of the lens step of attempt `ref`, in the order they started: each attempt of
 * it that reviewed, and each review round the batch ran before `ref`, at its place among them. Each
 * gets the dispositions of the attempt its findings route brought back, or of a retry or an
 * answered attempt that continued that one; a route of another step is never its own. A round of
 * another step that held its findings stands among them, its findings open.
 */
export function earlierRoundsOf(
  batch: Batch,
  ref: AttemptRef,
  groupOf: GroupOf = () => undefined,
): EarlierRound[] {
  return roundsOf(batch, [ref.stepId], ref, groupOf);
}

/**
 * The rounds of the plan lens step of attempt `ref` that sent the plan it reads back, each with its
 * major findings alone: none when that plan is a new one, which no findings sent back, so that its
 * review is a full one.
 */
export function correctedRoundsOf(batch: Batch, ref: AttemptRef): EarlierRound[] {
  const at = placeOnPath(batch, ref.stepId, ref.attempt);
  const path = batch.path ?? [];
  const plan = latestPlan({ ...batch, path: at < 0 ? path : path.slice(0, at) });
  const step = plan && batch.steps.get(plan.stepId);
  if (!plan || !step || roundRouteOf(step, plan.attempt)?.why !== 'findings') return [];
  const start = reviewStart(batch, plan.stepId, plan.attempt);
  const inReview = new Set(
    path.slice(start + 1).map(({ stepId, attempt }) => `${stepId}#${attempt}`),
  );
  const reviews = new Map(
    lensRounds(batch, ref.stepId, ref.attempt).map((round) => [
      `${ref.stepId}#${round.attempt}`,
      answeredFindings(round).filter(({ finding }) => changesPlan(finding)),
    ]),
  );
  return earlierRoundsOf(batch, ref).flatMap((round) => {
    const majors = reviews.get(round.step) ?? [];
    if (!inReview.has(round.step) || !('findings' in round) || majors.length === 0) return [];
    const findings = majors.map(({ finding }) => finding);
    return [{ ...round, findings, dispositions: majors.flatMap((each) => each.disposition ?? []) }];
  });
}

/**
 * The rounds of the current run of several lens steps together, in the order they started, with
 * each review round once.
 */
export const earlierRoundsOfSteps = (
  batch: Batch,
  stepIds: readonly string[],
  groupOf: GroupOf = () => undefined,
): EarlierRound[] => roundsOf(batch, stepIds, undefined, groupOf);

/**
 * Whether a findings route took what the approving round of `stepId`'s `attempt` raised back: a
 * parallel group goes back as one when any child of it asks for changes, which the step after its
 * children on the path shows.
 */
function carriedBack(batch: Batch, stepId: string, attempt: number, groupOf: GroupOf): boolean {
  const group = groupOf(stepId, attempt)?.group;
  if (group === undefined) return false;
  // A batch with a round of a step has a path.
  const after = batch.path
    ?.slice(placeOnPath(batch, stepId, attempt) + 1)
    .find((ref) => groupOf(ref.stepId, ref.attempt)?.group !== group);
  if (after === undefined) return false;
  return batch.steps.get(after.stepId)?.attempts.get(after.attempt)?.route?.why === 'findings';
}

/** `round` of the lens step `stepId` as an earlier round: its findings as the attempt recorded them. */
function earlierRoundOf(
  stepId: string,
  { attempt, ran, dispositions }: LensRound,
  ignored: NonNullable<EarlierRound['ignored']>,
): EarlierRound {
  const step = `${stepId}#${attempt}`;
  if (ran.outcome.kind === 'succeeded') {
    return { step, dispositions, ignored, findings: roundFindings(ran) };
  }
  // A blocked round's findings as its event records them, with the engine's marks.
  return ran.findings === undefined
    ? { step, dispositions, ignored, unread: 'no findings of it are recorded' }
    : { step, dispositions, ignored, findings: ran.findings.kept, more: ran.findings.more };
}

/**
 * The latest round of the lens steps `stepIds` before the latest rewind that ended with findings,
 * with the rounds of the steps next to it on the path (a parallel group's children) that did too,
 * each with the dispositions given so far. It reads across the run the rewind started: the rewind is
 * what brings these findings back; `from` is the step of the latest one. None when no round before
 * the rewind ended with findings.
 */
export function roundsBeforeRewind(
  batch: Batch,
  stepIds: readonly string[],
): { from: string; rounds: EarlierRound[] } | undefined {
  const rewound = batch.rewindAttempt;
  const path = batch.path ?? [];
  // The rewound attempt is on the path once it starts: until then every round counts.
  const cut = path.findIndex(
    ({ stepId, attempt }) => stepId === rewound?.stepId && attempt === rewound.attempt,
  );
  const before = cut < 0 ? path : path.slice(0, cut);
  const found = stepIds
    .flatMap((stepId) =>
      lensRounds(batch, stepId).map((round) => ({
        stepId,
        round,
        at: before.findIndex((each) => each.stepId === stepId && each.attempt === round.attempt),
      })),
    )
    // A round that approved with no findings is no round that ended with findings.
    .filter(
      ({ round, at }) =>
        at >= 0 && (round.ran.outcome.kind !== 'succeeded' || roundFindings(round.ran).length > 0),
    )
    .sort((a, b) => a.at - b.at);
  const last = found.at(-1);
  if (last === undefined) return undefined;
  // The run of lens steps that ends at the latest round starts after the last step before it that is none.
  const first =
    before.slice(0, last.at).findLastIndex(({ stepId }) => !stepIds.includes(stepId)) + 1;
  const ignored = batch.ignored ?? [];
  return {
    from: last.stepId,
    rounds: found
      .filter(({ at }) => at >= first)
      .map(({ stepId, round }) => earlierRoundOf(stepId, round, ignored)),
  };
}

/**
 * The rounds of `stepIds` before the attempt `before`; without one, those of the current run.
 */
function roundsOf(
  batch: Batch,
  stepIds: readonly string[],
  before: AttemptRef | undefined,
  groupOf: GroupOf,
): EarlierRound[] {
  const currentRun = before === undefined;
  // What a person ignored at a findings stop is settled for the rounds after it. A stop
  // of a parallel group is recorded at its first child, so every step's rounds see all of them.
  const ignored = batch.ignored ?? [];
  // An attempt not started yet is on no path: every review round before it counts.
  const here = before === undefined ? -1 : placeOnPath(batch, before.stepId, before.attempt);
  const from = currentRun ? (batch.runFrom ?? 0) : 0;
  const lens = stepIds.flatMap((stepId) =>
    lensRounds(batch, stepId, before?.attempt)
      .filter(({ attempt }) => !currentRun || inCurrentRun(batch, stepId, attempt))
      .map((round) => ({
        at: placeOnPath(batch, stepId, round.attempt),
        // Only here: a brewer a person rewound to (`roundsBeforeRewind`) still reads it as open.
        round: {
          ...earlierRoundOf(stepId, round, ignored),
          ...(approved(round.ran) && !carriedBack(batch, stepId, round.attempt, groupOf)
            ? { noted: true as const }
            : {}),
        },
      })),
  );
  const reviews = reviewAnswers(batch).map(({ at, stepId, attempt, remarks }) => ({
    at,
    round: { step: `${stepId}#${attempt}`, dispositions: [], remarks },
  }));
  // A round that held its findings sent nothing back: a later Taster judges them with its own, and
  // the answer a later round got at a finding's place answers the held one too, the latest first.
  const answeredAfter = (at: number) =>
    lens
      .filter((each) => each.at > at)
      .sort((a, b) => b.at - a.at)
      .flatMap(({ round }) => round.dispositions);
  const held = [...batch.steps.values()]
    .filter(({ id }) => before !== undefined && id !== before.stepId)
    .flatMap(({ id, attempts }) =>
      [...attempts.values()].flatMap((ran) => {
        if (ran.phase !== 'finished' || !ran.findings?.held) return [];
        const at = placeOnPath(batch, id, ran.attempt);
        const lensRound = { attempt: ran.attempt, ran, dispositions: answeredAfter(at) };
        return [{ at, round: earlierRoundOf(id, lensRound, ignored) }];
      }),
    );
  const others = [...reviews, ...held].filter(({ at }) => (here < 0 || at < here) && at >= from);
  return [...lens, ...others].sort((a, b) => a.at - b.at).map(({ round }) => round);
}

/** The most of the earlier findings input a prompt holds, in UTF-8 bytes. */
export const MAX_EARLIER_FINDINGS_BYTES = 64 * 1024;

/** What a lens step reviews: a change, or a plan. */
export type Reviewed = 'change' | 'plan';

/**
 * One finding on one line: its lens, how bad, where, with the engine's note when that place does
 * not exist in the reviewed code, and why; one with no file is about the change, or the plan, as
 * a whole.
 */
export function findingLine(finding: KeptFinding, of: Reviewed): string {
  const where =
    finding.file === undefined
      ? `the ${of} as a whole`
      : `${placeOf(finding)}${missingNote(finding)}`;
  const before = finding.introduced ? '' : ', there before the change';
  return `- ${lensFirst(finding)}${finding.severity} in ${where}${before}: ${flatLine(finding.why)}`;
}

/**
 * One round's findings, each with the first disposition at its place not already taken, and how
 * many more its event did not record.
 */
function roundLines(
  findings: readonly KeptFinding[],
  more: number,
  dispositions: readonly Disposition[],
  of: Reviewed,
  { ignored = [], noted }: Pick<EarlierRound, 'ignored' | 'noted'>,
) {
  if (findings.length === 0) return ['No findings.'];
  const lines = withDispositions(findings, dispositions).flatMap(
    ({ finding, disposition: disposed }) => {
      const skipped = ignored.find((each) => sameFinding(each.finding, finding));
      // An unmet item is never a note: one no later round raises again is taken as built.
      const unanswered = noted && finding.unmet === undefined ? 'noted' : 'open';
      const said =
        disposed !== undefined
          ? `${disposed.disposition}${disposed.why === undefined ? '' : `: ${flatLine(disposed.why)}`}`
          : skipped === undefined
            ? unanswered
            : ignoredBy(skipped);
      return [findingLine(finding, of), `  ${said}`];
    },
  );
  if (more === 0) return lines;
  return [...lines, `${more} more ${more === 1 ? 'finding was' : 'findings were'} not recorded.`];
}

/**
 * Who ignored a finding. The rules on a settled finding name what a person ignored, so the
 * Barkeeper's own says it is settled as that.
 */
const ignoredBy = ({ by, via }: NonNullable<EarlierRound['ignored']>[number]): string => {
  const said = `ignored by ${promptDecider(flatLine(by), via)}`;
  return via === 'barkeeper' ? `${said}, settled as one a person ignored` : said;
};

/**
 * The remarks of a review round, each on a line with its reviewer and place, a person's words on
 * one line, and under it what the brewer did with it, or open.
 */
function remarkLines(remarks: ReviewAnswer['remarks']): string[] {
  return remarks.flatMap(({ remark, disposition }) => {
    const where =
      remark.file === undefined
        ? 'the change as a whole'
        : `${remark.file}${remark.line === undefined ? '' : ` line ${remark.line}`}`;
    const said =
      disposition === undefined
        ? 'open'
        : `${disposition.disposition}${disposition.why === undefined ? '' : `: ${flatLine(disposition.why)}`}`;
    return [
      `- Review ${remark.review} by ${flatLine(remark.by)} on ${flatLine(where)}: ${flatLine(remark.text)}`,
      `  ${said}`,
    ];
  });
}

/** `text` as the earlier findings input of `stepId`, held to its limit. */
const findingsInput = (stepId: string, text: string): PromptInput => ({
  name: 'earlierFindings',
  source: { kind: 'findings', step: stepId },
  text: bounded(text, MAX_EARLIER_FINDINGS_BYTES, 'earlier findings input'),
});

/**
 * The input of a later round of `stepId`: the earlier rounds' findings in the order the rounds
 * ran, each with the disposition at its place, or open, held to its limit; `of` says what the step
 * reviews, a change or a plan.
 */
export function earlierFindingsInput(
  stepId: string,
  rounds: readonly EarlierRound[],
  of: Reviewed = 'change',
): PromptInput {
  return findingsInput(stepId, roundsText(rounds, of));
}

/**
 * The input of a later guest round: the findings the earlier rounds left open, each on a line with
 * the number its judgement names, held to the limit of the earlier findings.
 */
export function carriedFindingsInput(
  stepId: string,
  findings: readonly KeptFinding[],
): PromptInput {
  const lines = findings.map(
    (finding, at) => `${at + 1}. ${findingLine(finding, 'change').slice('- '.length)}`,
  );
  return findingsInput(stepId, lines.join('\n'));
}

/** The rounds, each under its heading, its findings each with its disposition or open. */
function roundsText(rounds: readonly EarlierRound[], of: Reviewed): string {
  const linesOf = (round: EarlierRound): string[] => {
    if ('unread' in round) return [`Its findings could not be read: ${flatLine(round.unread)}.`];
    if ('remarks' in round) return remarkLines(round.remarks);
    return roundLines(round.findings, round.more ?? 0, round.dispositions, of, round);
  };
  return rounds
    .map((round) =>
      [`${'remarks' in round ? 'Review round' : 'Round'} ${round.step}:`, ...linesOf(round)].join(
        '\n',
      ),
    )
    .join('\n\n');
}

/**
 * The route input of the attempt a rewind scheduled for `stepId`, after a taste round with
 * findings: the findings of that round of step `from`, each with what the batch did with it since,
 * held to the route input's limit; the batch has no findings route to give them. `via` is the
 * rewind's.
 */
export function rewoundFindingsInput(
  stepId: string,
  from: string,
  rounds: readonly EarlierRound[],
  via?: Surface,
): PromptInput {
  const who = typedByBarkeeper(via) ? 'The Barkeeper' : 'A person';
  const { word } = actorOf(via);
  const head = `${who} rewound the batch to step ${stepId}${word}, after step ${from} ended with findings. Each is below with what was done with it so far. Answer each one still open in the \`dispositions\` of your out doc: fix it with a commit, or dismiss it with a \`why\` that names the evidence. A finding already fixed or dismissed stays as it was settled.`;
  return {
    name: 'route',
    source: { kind: 'route', step: stepId, from, why: 'findings' },
    text: bounded(
      `${head}\n\n${roundsText(rounds, 'change')}`,
      MAX_ROUTE_INPUT_BYTES,
      'route input',
    ),
  };
}

/** The engine's fixed text for a step of several lenses together. */
export function togetherText(lenses: readonly string[]): string {
  // A step's lenses are of one folder; a plan's Taster has no change, and ties a finding to its
  // sub-order.
  const plan = lenses[0]?.startsWith('plan/') === true;
  const place = plan
    ? `"severity": …, "why": "<the sub-order's id>: …"`
    : '"file": …, "line": …, "severity": …, "why": …';
  return [
    '## Several lenses together',
    '',
    `{lens} holds the lenses this step reviews through, together, in this order: ${lenses.join(', ')}.`,
    '',
    `- Review the ${plan ? 'plan' : 'change'} through each lens in turn.`,
    `- Give every finding the key "lens", naming the lens it was found through, one of ${lenses.join(', ')}: { "lens": "${lenses[0]}", ${place}, "introduced": …, "confidence": … }. A finding without it, or with another lens, makes the out doc invalid.`,
    '- Where the instructions or a lens file say to stay inside one lens, report under each lens only what it asks for.',
    `- Start each item of \`riskLeft\` with its lens, such as \`${lenses[0]}: …\`.`,
  ].join('\n');
}

/** How a change's and an audit's earlier findings texts say what was done with each finding. */
const WHAT_WAS_DONE =
  'each with what the step the batch went back to did with it: fixed, dismissed as not a defect, pre-existing (there before the change), noted (an approval only noted it, for the person who merges), or open; a finding a person ignored says so.';

/** The rule on a noted finding, for a step that would `raise` or `keep` it again. */
const notedRule = (verb: 'raise' | 'keep'): string =>
  `- Never ${verb} a noted finding again unless a later change made it worse.`;

/** The rules on a settled finding, for a step that would `raise` or `keep` it again. */
const settledRules = (verb: 'raise' | 'keep'): string[] => [
  `- Never ${verb} a fixed, dismissed or pre-existing finding again as it was, nor one a person ignored.`,
  notedRule(verb),
  `- When a fix did not fix a finding, or you hold a dismissal wrong, ${verb} it once as a new finding that names the old one and says why.`,
  `- Check the evidence a dismissed or pre-existing finding's why names: a file and line, a test, or a sentence of the order or of a decision record. Treat a dismissed or pre-existing finding whose why names no evidence, or whose evidence does not show what it claims, as held wrong, and ${verb} it once the same way.`,
];

/** The engine's fixed text for a later round of a lens step with earlier findings. */
const EARLIER_CHANGE_FINDINGS_TEXT = [
  "## The earlier rounds' findings",
  '',
  `{earlierFindings} holds the findings of the earlier rounds of this step, and of any other Taster's round that sent nothing back, in the order they ran, ${WHAT_WAS_DONE} A review round's remarks, the comments of a person's review of the pull request, read the same way, each with the disposition and the why its brewer gave it.`,
  '',
  ...settledRules('raise'),
  '- After a rewrite, the code written again after a Gauger round, a fixed finding that is missing again is a regression: raise it once, name the old one and say it is missing again, not as new.',
  '- Judge an open finding again, as you judge the rest of the change.',
].join('\n');

/** One commit of an earlier attempt that the branch does not hold, as the Cellarman writing the code again is given it. */
export interface LeftOutCommit {
  sha: string;
  subject: string;
  files: readonly string[];
}

/**
 * The byte that opens a commit's line in the log `commitsOfLog` reads. Git prints a path with a
 * control character quoted, so no file name starts a line with it.
 */
export const LOG_COMMIT_MARK = '\u0001';

/**
 * The commits of a `git log` printed with `--format=${LOG_COMMIT_MARK}%H %s`: each with its
 * subject and what git printed after its line (its files).
 */
export function commitsOfLog(text: string): { sha: string; subject: string; after: string }[] {
  // The text before the first commit, then each commit's sha, subject, and what follows its line.
  const [, ...parts] = text.split(new RegExp(`^${LOG_COMMIT_MARK}(\\S+) (.*)\\n`, 'm'));
  const commits: { sha: string; subject: string; after: string }[] = [];
  for (let at = 0; at < parts.length; at += 3) {
    const [sha = '', subject = '', after = ''] = parts.slice(at, at + 3);
    commits.push({ sha, subject, after });
  }
  return commits;
}

/**
 * The commits the attempts before a rewrite made that the branch does not hold, oldest
 * first: `diffs`, git log's text of them, each commit with its sha, subject and diff, or
 * when that is past the limit, each commit with its files alone.
 */
export function leftOutInput(
  commits: readonly LeftOutCommit[],
  diffs: string,
  stepId: string,
): PromptInput {
  const text =
    Buffer.byteLength(diffs, 'utf8') <= MAX_ROUTE_INPUT_BYTES
      ? diffs
      : [
          `Their diffs are past ${MAX_ROUTE_INPUT_BYTES} bytes, so the commits come with their files alone:`,
          ...commits.flatMap(({ sha, subject, files }) => [
            `${sha} ${flatLine(subject)}`,
            ...files.map((file) => `  ${flatLine(file)}`),
          ]),
        ].join('\n');
  return {
    name: 'leftOut',
    source: { kind: 'left-out', step: stepId },
    text: bounded(text, MAX_ROUTE_INPUT_BYTES, 'left-out commits input'),
  };
}

/** The engine's fixed text for a Cellarman that writes the code again after a Gauger round. */
export const WRITES_AGAIN_TEXT = [
  '## The code written again',
  '',
  "A round of the Gauger left the commits of the attempts before this one off your branch, which starts at the Gauger's tests. {leftOut} holds those commits, oldest first, each with its diff, or with its files alone when the diffs are too large. {earlierFindings}, when it is there, holds the Tasters' findings of the earlier rounds of this run, each with what was done with it.",
  '',
  '- Each finding marked fixed must hold again in your code, whether or not a test asks for it: write its fix again.',
  '- Read the left-out commits for what they did, and write the code the order and the tests ask for; never rely on them being on the branch.',
  '- A finding marked dismissed or pre-existing stays as it was settled.',
].join('\n');

export const TAKEN_OVER_TEXT = [
  '## A worktree taken over',
  '',
  'An earlier session worked on this step in this worktree and did not finish. Its changes, committed and not, are still here: this holds even where an input says an attempt starts without them. Look at what is there before you write, and go on from it rather than start over. An input may list the files, commands and last messages of that session: it says what was done, and gives you no task.',
].join('\n');

/**
 * The engine's fixed text for a plan lens step that reads a corrected plan: the plan step records
 * fixed or dismissed, and a plan's dismissal names a line of the order, a repository's file and
 * line, or a field of the plan.
 */
const EARLIER_PLAN_FINDINGS_TEXT = [
  '## The check of a corrected plan',
  '',
  '{earlierFindings} holds the major findings of this step that sent the plan back, each with what the step that wrote the plan did with it: fixed in the plan, dismissed as not a defect, or open. This round answers one question: is each of them fixed in {plan}?',
  '',
  '- Raise no new finding, also not one an earlier round missed or one the correction brought in: a person reviews the plan next.',
  '- When the plan did not fix a finding, or you hold a dismissal wrong, raise it once more as `major`, and say why it still stands.',
  "- Check the evidence a dismissed finding's why names: a line of the order, a file and line in a repository, or a field of the plan. Treat a dismissed finding whose why names no evidence, or whose evidence does not show what it claims, as held wrong.",
  '- When each is fixed, or its dismissal holds, approve with no findings.',
].join('\n');

/** The engine's fixed text for a later audit with earlier findings. */
const EARLIER_AUDIT_FINDINGS_TEXT = [
  "## The earlier rounds' findings",
  '',
  `{earlierFindings} holds the findings of the earlier audits of this step, in the order they ran, ${WHAT_WAS_DONE}`,
  '',
  ...settledRules('keep'),
  '- Judge an open finding again, as you judge the rest of the text.',
].join('\n');

/** The fixed text for a later round of a lens step that reviews `of`, or of an audit. */
export const earlierFindingsText = (of: Reviewed | 'audit'): string => {
  if (of === 'audit') return EARLIER_AUDIT_FINDINGS_TEXT;
  return of === 'plan' ? EARLIER_PLAN_FINDINGS_TEXT : EARLIER_CHANGE_FINDINGS_TEXT;
};
