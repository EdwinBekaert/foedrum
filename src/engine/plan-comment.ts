// The plan comment of an order: the latest succeeded plan of its batch on the order's issue, laid
// out for review, its edits as revisions in the ledger, `[batchId, "plan.<n>"]`, each found by its
// marker before it is applied (docs/design/humans/github.md).

import type { IsCommit } from '../formats/secrets.ts';
import type { PlanBlocker, PlanOrigin, Surface } from '../schemas/events.ts';
import type { Disposition, KeptFinding } from '../schemas/out-doc.ts';
import { filedPlanOf } from '../schemas/pilot-panel.ts';
import {
  type PlanAlternatives,
  type PlannedSubOrder,
  type PlanReport,
  planOf,
} from '../schemas/plan.ts';
import type { StatusRevision } from '../schemas/status-comment.ts';
import { waitingWords } from './batch-state.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { calledAs } from './claim-orders.ts';
import {
  commentRevisions,
  cutForComment,
  type DueRevision,
  longestComment,
} from './comment-revisions.ts';
import { code } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import {
  type Approval,
  type Batch,
  placeOnPath,
  roundRouteOf,
  roundStartOf,
  type State,
} from './fold.ts';
import { answeredFindings, changesPlan, lensRounds } from './lens-rounds.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWhole } from './plain-within.ts';
import {
  asHeld,
  doneWhenLines,
  type OpenedSubIssue,
  openedSubIssues,
  planApproval,
  SKIPS_TEST_FIRST,
} from './plan-applied.ts';
import { planWaits, waitsFor } from './plan-waits.ts';
import { digestOf, findingText, knownCommits } from './pull-request.ts';
import { quoted } from './quoted-diagrams.ts';
import { scopeAt } from './scope-review.ts';
import { outDocLink, outDocPlace } from './state-branch.ts';
import { labelled, person, plain, planNextLine, type StatusComments } from './status-comment.ts';
import { deciderVia } from './typed-by.ts';

/** The start of a plan comment's first line, before its batch; a status comment's never has it. */
export const PLAN_HEADING = '### Foedrum · plan of batch';

/** A text the brewer of `stepId` wrote, on one line, or a fixed line when it looks like a secret. */
type Told = (text: string) => string;

/** A text as one line for GitHub: the comment's `plain` cuts it, `plainWhole` does not. */
type Shown = (text: string) => string;

/** A sub-order's name: its id and its title. */
const named = ({ id, title }: PlannedSubOrder, told: Told, shown: Shown = plain): string =>
  `${code(told(id))}: ${shown(told(title))}`;

/** What a sub-order depends on, each with its kind, or `none`. */
const waitsOf = ({ dependencies }: PlannedSubOrder, told: Told): string =>
  dependencies.length === 0
    ? 'none'
    : dependencies.map(({ on, kind }) => `${code(told(on))} (${kind})`).join(', ');

/** A row of the summary table: what to take in at a glance, the rest in its section. */
const row = (subOrder: PlannedSubOrder, told: Told): string => {
  const { repo, size, recipe, ready } = subOrder;
  const cells = [
    named(subOrder, told),
    plain(repo),
    `about ${size.lines} lines`,
    code(told(recipe)),
    waitsOf(subOrder, told),
    ready ? 'yes' : 'no',
  ];
  return `| ${cells.join(' | ')} |`;
};

/** A line for each fact of a sub-order, with the addresses it rests on. */
const factLines = ({ facts = [] }: PlannedSubOrder, told: Told, shown: Shown): string[] =>
  facts.map(({ fact, sources }) => {
    const from = sources.map((address) => shown(told(address))).join(', ');
    return `- Fact: ${shown(told(fact))}${from === '' ? '' : ` (${from})`}`;
  });

/**
 * A sub-order's section: what it builds, when it is done, what it takes and hands on, why its recipe, its security mark, why it
 * is not ready, its facts, the `more` lines its caller adds, and its touched paths folded away,
 * since a list of twenty paths is read only on demand.
 */
const section = (
  subOrder: PlannedSubOrder,
  told: Told,
  more: readonly string[] = [],
  shown: Shown = plain,
): string[] => {
  const { repo, size, doneWhen, touches, recipe, why } = subOrder;
  const off =
    subOrder.testFirst === false
      ? `; test-first off, ${SKIPS_TEST_FIRST}: ${shown(told(subOrder.testFirstOff ?? ''))}`
      : '';
  const paths = touches.map(
    ({ path, new: fresh }) => `- ${shown(told(path))}${fresh === true ? ' (new)' : ''}`,
  );
  return [
    `#### ${named(subOrder, told, shown)}`,
    '',
    `- Builds in ${shown(repo)}: ${shown(told(size.mechanism))}, about ${size.lines} lines`,
    ...doneWhenLines(doneWhen, (check) => shown(told(check))),
    ...(subOrder.takes === undefined ? [] : [`- Takes: ${shown(told(subOrder.takes))}`]),
    ...(subOrder.handsOn === undefined ? [] : [`- Hands on: ${shown(told(subOrder.handsOn))}`]),
    `- Recipe ${code(told(recipe))}: ${shown(told(why))}${off}`,
    ...(subOrder.securityMark === undefined
      ? []
      : [`- Security: ${shown(told(subOrder.securityMark))}`]),
    ...(subOrder.ready ? [] : [`- Not ready: ${shown(told(subOrder.refinement ?? ''))}`]),
    ...factLines(subOrder, told, shown),
    ...more,
    '',
    `<details><summary>Touches ${touches.length} ${touches.length === 1 ? 'path' : 'paths'}</summary>`,
    '',
    ...paths,
    '',
    '</details>',
  ];
};

/**
 * The graph of the sub-orders' order: each id replaced by a node id of the engine's,
 * every label quoted, and a backtick written as Mermaid's entity, so no label ends the block.
 */
const graph = (subOrders: readonly PlannedSubOrder[], told: Told): string[] => {
  const nodes = new Map(subOrders.map(({ id }, at) => [id, `s${at + 1}`]));
  const label = (text: string): string =>
    quoted(text.replace(/\s+/g, ' ').trim()).replaceAll('`', '#96;');
  const edges = subOrders.flatMap(({ id, dependencies }) =>
    dependencies.map(({ on, kind }) => `  ${nodes.get(on)} -->|"${kind}"| ${nodes.get(id)}`),
  );
  return [
    '```mermaid',
    'flowchart LR',
    ...subOrders.map(
      ({ id, title }) => `  ${nodes.get(id)}[${label(`${told(id)}: ${told(title)}`)}]`,
    ),
    ...edges,
    '```',
  ];
};

/** The other cuts a plan considered, and why this one. */
const alternativesOf = (
  alternatives: PlanAlternatives,
  told: Told,
  shown: Shown = plain,
): string[] => [
  '**Alternatives**',
  '',
  ...alternatives.considered.map(
    ({ cut, whyNot }) => `- ${shown(told(cut))}: ${shown(told(whyNot))}`,
  ),
  '',
  `Chosen because: ${shown(told(alternatives.whyThis))}`,
];

/**
 * The plan entry `origin` names, with its plan, read from the recorded out doc of the attempt that
 * filed it, a planner's or a panel's, never from a worktree; throws when that attempt wrote no
 * plan holding the entry.
 */
const planEntryOf = (
  state: State,
  origin: PlanOrigin,
): { plan: PlanReport; subOrder: PlannedSubOrder } => {
  const { batchId, stepId, attempt, entry } = origin;
  const ended = state.batches.get(batchId)?.steps.get(stepId)?.attempts.get(attempt);
  const plan =
    ended?.phase === 'finished' && ended.outcome.kind === 'succeeded'
      ? filedPlanOf(ended.outcome.output)
      : undefined;
  const subOrder = plan?.subOrders.find(({ id }) => id === entry);
  if (plan === undefined || subOrder === undefined) {
    throw new Error(
      `the plan of batch ${batchId}, step ${stepId}#${attempt}, holds no entry ${entry}`,
    );
  }
  return { plan, subOrder };
};

/** The paths the plan entry `origin` names touches. */
export const planEntryPaths = (state: State, origin: PlanOrigin): string[] =>
  planEntryOf(state, origin).subOrder.touches.map(({ path }) => path);

/**
 * The text of the plan entry `origin` names, for a sub-order's brewers: its section as the plan
 * comment lays it out, with what it depends on, then the plan's alternatives, which `bare` leaves
 * out. Every line is whole: the schema already bounds each, and a brewer judges its work against
 * all of it.
 */
export const planEntryText = (state: State, origin: PlanOrigin, bare = false): string => {
  const { batchId, stepId } = origin;
  const { plan, subOrder } = planEntryOf(state, origin);
  const isCommit = knownCommits(state, batchId);
  const told: Told = (text) => withoutSecrets(text, stepId, isCommit);
  const alternatives = bare ? undefined : plan.alternatives;
  return [
    ...section(subOrder, told, [`- Depends on: ${waitsOf(subOrder, told)}`], plainWhole),
    ...(alternatives === undefined ? [] : ['', ...alternativesOf(alternatives, told, plainWhole)]),
  ].join('\n');
};

/**
 * The other sub-orders of the plan of the entry `origin` names, laid out and escaped as the entry is;
 * undefined for a plan of that entry alone.
 */
export const planRestText = (state: State, origin: PlanOrigin): string | undefined => {
  const { batchId, stepId, entry } = origin;
  const others = planEntryOf(state, origin).plan.subOrders.filter(({ id }) => id !== entry);
  if (others.length === 0) return undefined;
  const isCommit = knownCommits(state, batchId);
  const told: Told = (text) => withoutSecrets(text, stepId, isCommit);
  return others
    .map((other) =>
      section(other, told, [`- Depends on: ${waitsOf(other, told)}`], plainWhole).join('\n'),
    )
    .join('\n\n');
};

/** Whether a finding's `why` starts with the id `entry`: it is about that part of the plan. */
const isAbout = (why: string, entry: string): boolean => {
  const text = why.trimStart().replace(/^`/, '');
  return text.startsWith(entry) && !/^[a-z0-9-]/i.test(text.slice(entry.length));
};

/**
 * The notes the review of the plan left on the entry `origin` names: the findings that asked for no
 * change of the plan, one a line, escaped as the entry is; undefined when it left none.
 */
export const planNotesText = (state: State, origin: PlanOrigin): string | undefined => {
  const { batchId, stepId, attempt, entry } = origin;
  const batch = state.batches.get(batchId);
  if (batch === undefined) return undefined;
  const isCommit = knownCommits(state, batchId);
  const lines = (reviewNotes(batch, stepId, attempt) ?? [])
    .filter(({ left, finding }) => left === 'advisory' && isAbout(finding.why, entry))
    .map(
      (note) =>
        `- ${code(note.stepId)}: ${plainWhole(withoutSecrets(note.finding.why, note.stepId, isCommit))}`,
    );
  return lines.length === 0 ? undefined : lines.join('\n');
};

/** Where the session that wrote a plan was chosen from, and when it opened. */
export interface ChangedInSession {
  via: Surface;
  at?: string;
}

/**
 * A note a plan lens step left at gate 1: a finding of its round `attempt`, advisory or
 * still open after the rounds, or one the plan dismissed or left as there before, with its `why`.
 */
export interface ReviewNote {
  stepId: string;
  attempt: number;
  finding: KeptFinding;
  left: 'advisory' | 'open' | Exclude<Disposition['disposition'], 'fixed'>;
  why?: string;
}

const openFirst = (notes: readonly ReviewNote[]): ReviewNote[] =>
  notes.toSorted((a, b) => Number(b.left === 'open') - Number(a.left === 'open'));

/** How many notes of one plan lens step the Review shows, as the status comment shows findings. */
const mostReviewNotes = 10;

/**
 * Where on the batch's path the review that the plan `stepId#attempt` is in began: at the plan its
 * lenses' findings sent back, or at the plan itself when none did, as after a person's retry.
 */
export const reviewStart = (batch: Batch, stepId: string, attempt: number): number => {
  const step = batch.steps.get(stepId);
  if (step === undefined) return -1;
  let at = attempt;
  while (roundRouteOf(step, at)?.why === 'findings') at = roundStartOf(step, at) - 1;
  // An attempt that never started is not on the path.
  const places = [...step.attempts.keys()]
    .filter((n) => n >= roundStartOf(step, at) && n <= attempt)
    .map((n) => placeOnPath(batch, stepId, n));
  return Math.min(...places.filter((place) => place >= 0));
};

/**
 * The notes the plan lens steps left on the plan `stepId#attempt` of `batch`, over its whole review,
 * so also those of a step the plan's correction did not run again: of each step, in the order the
 * steps ran, the major findings the plan dismissed or left as there before, with its why, those
 * still open after the latest round, and every other finding, as advisory. A fixed finding is in the
 * plan, so it leaves no note. The plan a person corrected in a session keeps the advisory notes of
 * the plan before it, since no lens reads it. Undefined while no step reviewed it.
 */
export const reviewNotes = (
  batch: Batch,
  stepId: string,
  attempt: number,
): ReviewNote[] | undefined => {
  const path = batch.path ?? [];
  const planned = placeOnPath(batch, stepId, attempt);
  if (batch.steps.get(stepId)?.attempts.get(attempt)?.chosen !== undefined) {
    const before = latestPlan({ ...batch, path: path.slice(0, Math.max(planned, 0)) });
    const kept = before && reviewNotes(batch, before.stepId, before.attempt);
    const advisory = kept?.filter(({ left }) => left === 'advisory') ?? [];
    return advisory.length === 0 ? undefined : advisory;
  }
  const start = reviewStart(batch, stepId, attempt);
  let reviewed = false;
  const notes: ReviewNote[] = [];
  for (const step of new Set(path.slice(start + 1).map((ref) => ref.stepId))) {
    const rounds = lensRounds(batch, step).filter(
      (round) => placeOnPath(batch, step, round.attempt) > start,
    );
    for (const round of rounds) {
      const { attempt: n, ran } = round;
      const last = round === rounds.at(-1);
      const read = placeOnPath(batch, step, n) > planned;
      if (last && (read || ran.outcome.kind === 'succeeded')) reviewed = true;
      const findings = answeredFindings(round);
      for (const { finding, disposition } of findings) {
        if (!changesPlan(finding)) continue;
        const note = { stepId: step, attempt: n, finding };
        if (disposition === undefined) {
          if (last) notes.push({ ...note, left: 'open' });
        } else if (disposition.disposition !== 'fixed') {
          notes.push({ ...note, left: disposition.disposition, why: disposition.why });
        }
      }
      for (const { finding } of findings) {
        if (!changesPlan(finding)) {
          notes.push({ stepId: step, attempt: n, finding, left: 'advisory' });
        }
      }
    }
  }
  return reviewed ? notes : undefined;
};

/**
 * The Review section's lines: `mostReviewNotes` notes of each step, the open ones first when it has
 * more, then how many more, a finding as its step's Taster wrote it, a why as the plan's step
 * `planStep` wrote it, each left out when it looks like a secret.
 */
const reviewLines = (
  notes: readonly ReviewNote[],
  planStep: string,
  isCommit: IsCommit,
): string[] =>
  [...Map.groupBy(notes, (note) => note.stepId)].flatMap(([stepId, ofStep]) => {
    const told = (text: string, by: string) => plain(withoutSecrets(text, by, isCommit));
    const shown = (ofStep.length > mostReviewNotes ? openFirst(ofStep) : ofStep)
      .slice(0, mostReviewNotes)
      .flatMap(({ attempt, finding, left, why }) => [
        `- ${code(stepId)} #${attempt}: ${told(findingText(finding), stepId)}, ${left}: ${told(finding.why, stepId)}`,
        ...(why === undefined ? [] : [`  - why: ${told(why, planStep)}`]),
      ]);
    const more = ofStep.length - mostReviewNotes;
    return more > 0 ? [...shown, `- ${code(stepId)}: and ${more} more`] : shown;
  });

/** The out doc of a plan: its place on the state branch, as `7-1/plan-2.md`, and its address. */
export interface FullPlan {
  place: string;
  url: string;
}

/** What a plan comment shows besides the plan itself, each part left out when it has none. */
export interface PlanCommentParts {
  /** Whether a text that looks like a secret is a commit of the batch's, kept as it is. */
  isCommit?: IsCommit;
  /** The out doc of the plan on the state branch, linked at the top. */
  fullPlan?: FullPlan | undefined;
  /**
   * Set while the batch waits Stuck for a review of this plan, which the last line says what to
   * do with: the options of its lane, of which that line names those besides the plan's own.
   */
  waitsForReview?: { options: readonly string[] } | undefined;
  /** The sign-off of this plan, which the Gate section shows. */
  approval?: Approval | undefined;
  /** The session a person's lauter opened, which wrote this plan. */
  changed?: ChangedInSession | undefined;
  /** The sub-issues the approved plan opened so far, which the Gate section names. */
  opened?: readonly OpenedSubIssue[];
  /** The issues the approved plan still waits for, which the Gate section names. */
  awaited?: readonly PlanBlocker[];
  /** The notes its plan lenses left; undefined while no plan lens reviewed it. */
  review?: readonly ReviewNote[] | undefined;
  /** How its commands name its work (`calledAs`); its batch id when left out. */
  called?: string;
  /** The GitHub login gh uses, which the comment names for who approved and who changed the plan; none says "a person". */
  login?: string | undefined;
}

/**
 * The plan comment's text for the plan `stepId` of `batchId` wrote, without its marker: every text
 * the brewer wrote one escaped line, left out when it looks like a secret.
 */
export const renderPlan = (
  batchId: string,
  stepId: string,
  plan: PlanReport,
  {
    isCommit = () => false,
    fullPlan,
    waitsForReview,
    approval,
    changed,
    opened = [],
    awaited = [],
    review,
    called = batchId,
    login,
  }: PlanCommentParts = {},
): string => {
  const told: Told = (text) => withoutSecrets(text, stepId, isCommit);
  const { subOrders, alternatives } = plan;
  // First, and kept by a cut: the full plan, its assumptions among it, each whole.
  const top = [
    `${PLAN_HEADING} ${code(batchId)}`,
    ...(fullPlan === undefined ? [] : ['', `Full plan: ${labelled(fullPlan.place, fullPlan.url)}`]),
    ...(changed === undefined
      ? []
      : [
          '',
          `Changed in a session by ${person(login)} (${changed.via})${changed.at === undefined ? '' : ` at ${changed.at}`}.`,
        ]),
  ];
  const table = [
    '**Sub-orders**',
    '',
    '| Sub-order | Builds in | Size | Recipe | Depends on | Ready |',
    '| --- | --- | --- | --- | --- | --- |',
    ...subOrders.map((subOrder) => row(subOrder, told)),
  ];
  // A graph of one node says nothing the table does not.
  const order = subOrders.length < 2 ? [] : [['**Order**', '', ...graph(subOrders, told)]];
  const sections = subOrders.map((subOrder) => section(subOrder, told));
  const others = alternatives === undefined ? [] : [alternativesOf(alternatives, told)];
  // An approved plan's sub-orders that are not ready stay so until #589 corrects them.
  const notReady = subOrders.filter(({ ready }) => !ready).map(({ id }) => code(told(id)));
  const gate =
    approval !== undefined
      ? [
          `Approved by ${deciderVia(person(login), approval.via)} at ${approval.at}.`,
          ...(awaited.length === 0 ? [] : ['', `The plan ${waitsFor(awaited)}.`]),
          ...(opened.length === 0
            ? []
            : [
                '',
                `Sub-issues: ${opened.map(({ id, number }) => `${code(told(id))} #${number}`).join(', ')}.`,
              ]),
          ...(notReady.length === 0 ? [] : ['', `Not ready: ${notReady.join(', ')}.`]),
        ]
      : [
          // The state its status comment shows too.
          waitsForReview !== undefined
            ? `Waiting for you: ${waitingWords({ kind: 'approve' }, plain)} with ${code(`foedrum approve ${called}`)}.`
            : 'None yet.',
        ];
  const after = [
    [
      '**Review**',
      '',
      ...(review === undefined
        ? ['None yet.']
        : review.length === 0
          ? ['No findings.']
          : reviewLines(review, stepId, isCommit)),
    ],
    ['**Gate**', '', ...gate],
  ];
  const joined = (parts: string[][]): string => parts.map((lines) => lines.join('\n')).join('\n\n');
  const head = `${top.join('\n')}\n\n`;
  // Last, and kept by a cut: what to do next, while the plan waits for its review.
  const next =
    waitsForReview === undefined
      ? ''
      : `\n\n${planNextLine(called, waitsForReview.options, batchId)}`;
  const text = joined([table, ...order, ...sections, ...others, ...after]);
  if (head.length + text.length + next.length <= longestComment) return `${head}${text}${next}`;
  // The graph goes first, so a cut never leaves its block open.
  const left =
    order.length === 0
      ? []
      : [['**Order**', '', 'The graph is left out: GitHub keeps comments shorter.']];
  const room = head.length + next.length;
  return `${head}${wholeBlocks([table, ...left, ...sections, ...others, ...after], room)}${next}`;
};

const cutNote = '… the rest is cut: GitHub keeps comments shorter.';

/**
 * The blocks of `parts` that fit below `longestComment`, less `room`, each whole, so a cut never
 * leaves a sub-order's `<details>` open over the rest; a first block too long alone is cut to
 * whole lines, as `cutForComment` cuts.
 */
const wholeBlocks = (parts: readonly string[][], room: number): string => {
  const blocks = parts.map((lines) => lines.join('\n'));
  const whole = blocks.join('\n\n');
  const most = longestComment - room;
  if (whole.length <= most) return whole;
  let kept = '';
  for (const block of blocks) {
    const tried = kept === '' ? block : `${kept}\n\n${block}`;
    if (tried.length + 2 + cutNote.length > most) break;
    kept = tried;
  }
  return kept === '' ? cutForComment(whole, room) : `${kept}\n\n${cutNote}`;
};

const revisions = commentRevisions('plan', 'plan comment');

/**
 * The plan of the latest attempt of `batch` that succeeded with one, its step and attempt; of a
 * step `include` takes, when given. A step's latest succeeded attempt decides for the step: a
 * walk-through planned again that files no order leaves no plan, never the one an attempt before it
 * wrote.
 */
export const latestPlan = (
  batch: Batch,
  include: (stepId: string) => boolean = () => true,
): { stepId: string; attempt: number; plan: PlanReport } | undefined => {
  const decided = new Set<string>();
  for (const { stepId, attempt } of [...(batch.path ?? [])].reverse()) {
    if (!include(stepId) || decided.has(stepId)) continue;
    const ended = batch.steps.get(stepId)?.attempts.get(attempt);
    if (ended?.phase !== 'finished' || ended.outcome.kind !== 'succeeded') continue;
    decided.add(stepId);
    const plan = planOf(ended.outcome.output);
    if (plan !== undefined) return { stepId, attempt, plan };
  }
  return undefined;
};

/**
 * The lines of the first plan `batch` wrote, its sub-orders' sizes together: what a later plan is
 * held to. Undefined before the first plan.
 */
export const firstPlanLines = (batch: Batch): number | undefined => {
  for (const { stepId, attempt } of batch.path ?? []) {
    const ended = batch.steps.get(stepId)?.attempts.get(attempt);
    if (ended?.phase !== 'finished' || ended.outcome.kind !== 'succeeded') continue;
    const plan = planOf(ended.outcome.output);
    if (plan !== undefined) return plan.subOrders.reduce((sum, { size }) => sum + size.lines, 0);
  }
  return undefined;
};

/**
 * The latest revision of the order's comment before `batch`'s first: of another batch of the same
 * Brewery issue, the last in the order the batches were ordered, so an order shows one plan.
 */
const orderRevision = (state: State, batch: Batch, issue: number): StatusRevision | undefined => {
  let found: StatusRevision | undefined;
  for (const other of state.batches.values()) {
    if (other.id === batch.id || breweryIssueOf(state, other) !== issue) continue;
    found = revisions.latest(state, other.id).latest ?? found;
  }
  return found;
};

/**
 * Whether a batch of the same Brewery issue, ordered after `batch`, has a succeeded plan: the
 * plan the order's comment shows from then on, so `batch`'s own is never due again.
 */
const laterPlanned = (state: State, batch: Batch, issue: number): boolean => {
  let after = false;
  for (const other of state.batches.values()) {
    if (other.id === batch.id) after = true;
    else if (after && breweryIssueOf(state, other) === issue && latestPlan(other) !== undefined) {
      return true;
    }
  }
  return false;
};

/**
 * The id of the plan comment that shows the plan of `batchId`: the one its latest recorded revision
 * made or edited, else the order's, which its earlier batch made; undefined while it has none.
 */
export const planCommentOf = (state: State, batchId: string): number | undefined => {
  const batch = state.batches.get(batchId);
  if (batch === undefined) return undefined;
  const issue = breweryIssueOf(state, batch);
  if (issue === undefined || latestPlan(batch) === undefined) return undefined;
  return (revisions.latest(state, batchId).latest ?? orderRevision(state, batch, issue))?.comment;
};

/**
 * The revision of the plan comment of `batchId` that the recorded events call for: the next one
 * when its latest plan's text is not the one the comment shows, else none; none either once a
 * later batch of the order has a plan, so a changed text never puts an older plan back.
 */
const planDue = (
  state: State,
  batchId: string,
  stateBranchUrl?: string,
  login?: string,
): DueRevision | undefined => {
  const batch = state.batches.get(batchId);
  if (batch === undefined) return undefined;
  const issue = breweryIssueOf(state, batch);
  const latest = latestPlan(batch);
  if (issue === undefined || latest === undefined || laterPlanned(state, batch, issue)) {
    return undefined;
  }
  const { next, latest: own } = revisions.latest(state, batchId);
  const previous = own ?? orderRevision(state, batch, issue);
  const { stepId, attempt } = latest;
  const ref = { batchId, stepId, attempt };
  const plan = asHeld(state, ref, latest.plan);
  const fullPlan =
    stateBranchUrl === undefined
      ? undefined
      : { place: outDocPlace(ref), url: outDocLink(stateBranchUrl, ref, true) };
  const { lane } = batch;
  // A scope's review and its approval are not the plan's.
  const approval = planApproval(batch);
  const review =
    lane.kind === 'stuck' &&
    lane.reason.kind === 'plan_review' &&
    scopeAt(batch, lane.reason) === undefined;
  // An approved batch is on tap, which nothing leaves: its latest plan is the one approved.
  const commits = knownCommits(state, batchId);
  const ran = batch.steps.get(stepId)?.attempts.get(attempt);
  const chosen = ran?.chosen;
  const at = ran?.phase === 'finished' ? ran.interactiveSince : undefined;
  const changed =
    chosen === undefined ? undefined : { via: chosen.via, ...(at === undefined ? {} : { at }) };
  const opened = openedSubIssues(state, batchId);
  const text = renderPlan(batchId, stepId, plan, {
    isCommit: commits,
    fullPlan,
    waitsForReview: review ? { options: lane.options } : undefined,
    approval,
    changed,
    opened,
    awaited: planWaits(state, batch),
    review: reviewNotes(batch, stepId, attempt),
    called: calledAs(state, batch),
    login,
  });
  const digest = digestOf(text);
  if (own?.digest === digest) return undefined;
  const due = { key: revisions.keyOf(batchId, next), issue, text, digest };
  return previous === undefined ? due : { ...due, previous };
};

export interface PlanEffectsOptions {
  /** The Brewery's repository, `owner/name`, where its issues are. */
  brewery: string;
  comments: StatusComments;
  /** The state branch on the code host, `https://<host>/<brewery>/blob/foedrum/state`. */
  stateBranchUrl?: string;
  /** The GitHub login gh uses, which the comment names for who approved and who changed the plan; none says "a person". */
  login?: string;
}

/**
 * The plan comment of every order whose batch has a succeeded plan, for the driver: a revision
 * whenever its text changed, edited in place, a later batch of the order editing the same comment
 * and, once it has a plan, the only one that does. No limit a minute: a plan changes only when a
 * plan step succeeds, its Gate when a pass opens the approved plan's sub-issues, and its Review when
 * a plan lens round ends.
 */
export const planEffects = (options: PlanEffectsOptions): DriverEffects => {
  const { brewery, comments, stateBranchUrl, login } = options;
  const plan = revisions.effects(brewery, comments);
  return {
    due: (state, batchId) => {
      const due = planDue(state, batchId, stateBranchUrl, login);
      return due === undefined ? [] : [plan.due(due)];
    },
    target: plan.target,
  };
};
