// What the Barkeeper, an assistant that runs `foedrum` with FOEDRUM_SURFACE=barkeeper set, may do:
// each command read as reading, as its own memory, of a kind the engineer hands over, or refused
// (docs/design/humans/commands.md). Its memory, `ready`, `review`, `merge-after` and `point` need no right.
// Whatever else no kind names is refused. `foedrum once` needs no right for a command of a kind.

import { isDeepStrictEqual } from 'node:util';
import type { Event, OrderRef, RightKind, StuckReason, Surface } from '../schemas/events.ts';
import { namesOf } from './claim-order-of.ts';
import { batchReached } from './claim-orders.ts';
import {
  actedOn,
  actedOnAt,
  type Batch,
  batchEnded,
  foldedBatch,
  LABEL_CHOICE,
  type Lane,
  ofPerson,
  orderKey,
  orderOfBatch,
  ordersLeft,
  placeOnPath,
  type Right,
  type Stand,
  type State,
  type Step,
  stepOfReason,
} from './fold.ts';
import { MASH_OVERRIDE_REASON } from './mash-in.ts';
import { latestPlan } from './plan-comment.ts';
import type { Recipe, Recipes } from './recipes.ts';

export type BarkeeperClass = 'reading' | 'memory' | 'kind' | 'refused';

const classed = (of: BarkeeperClass, names: string) =>
  names.split(' ').map((name) => [name, of] as const);

// A Map, so a name like `constructor` finds nothing.
const TABLE: ReadonlyMap<string, BarkeeperClass> = new Map([
  ...classed(
    'reading',
    'doctor status show stuck brewers lenses handover decisions picks replay barkeeper checkout',
  ),
  ...classed('memory', 'note not-now'),
  // Neither changes a batch. The session's own rules ask the engineer for `todo done`.
  ...classed('memory', 'todo helper'),
  // The setting that makes it the one to decide what is ready gives these, so no right does.
  ...classed('memory', 'ready review merge-after point'),
  ...classed('kind', 'answer approve cancel concurrency continue pause recipe retry rewind skip'),
  ...classed('kind', 'group file label close send-back fix ticket milestone'),
  ...classed(
    'refused',
    'init resume lauter merged drop stop wind-down notify order pr brew mash rank takeover serve grant revoke discuss talk',
  ),
]);

/** What one decision of a person says of one column: where it is refused, or why it is not. */
export type Standing = { refused: string } | { accepted: string };

/** What a person's decision refuses the Barkeeper afterwards. */
interface StandingTable {
  /** Each column and what of the Barkeeper it covers: a command, or `answer <word>`. */
  columns: Readonly<Record<string, readonly string[]>>;
  /** Each decision, the events that record it, and its cell in every column. */
  rows: readonly {
    decision: string;
    events: readonly string[];
    cells: Readonly<Record<string, Standing>>;
  }[];
}

/** Each column of the table, and the commands of the Barkeeper it covers. */
const COLUMNS = {
  end: ['cancel', 'answer stop', 'answer close', 'answer cancel'],
  recipe: ['recipe'],
  past: ['skip', 'answer ignore', 'rewind'],
  back: ['rewind'],
  retry: ['retry', 'answer again'],
  approve: ['approve'],
  'same answer': ['answer'],
  fix: ['answer fix'],
  ignore: ['answer ignore'],
  pause: ['pause'],
  continue: ['continue'],
  'proof skip': ['answer skip'],
  // The order of an issue with no batch; no decision on a batch has a say in it.
  nip: ['recipe nip'],
  // A count of foedrum.jsonc is set on no batch or order, so no row refuses it.
  concurrency: ['concurrency'],
  // The commands on GitHub. A new issue and a label undo no decision, so no row refuses those.
  group: ['group'],
  file: ['file'],
  label: ['label'],
  close: ['close'],
  'send-back': ['send-back'],
  // A small fix of a pull request: its order and each answer to its change.
  'small fix': ['fix'],
  // What a person decided on a batch has no say in a ticket's text, size or milestone: these ask
  // the engineer by what the ticket is now, so no row refuses them.
  ticket: ['ticket rewrite', 'ticket size', 'ticket milestone'],
  'milestone close': ['milestone close'],
} as const;

type Column = keyof typeof COLUMNS;

/**
 * A row of the table: a decision, the events that record it, the columns it refuses the Barkeeper
 * afterwards, and what the refusal says the person did.
 */
const row = <const D extends string>(
  decision: D,
  events: readonly Event['type'][],
  refused: readonly Column[],
  did: string,
) => ({
  decision,
  events,
  did,
  // What may not end an order may not close its issue either, or group it away.
  refused: refused.includes('end') ? [...refused, 'group' as const, 'close' as const] : refused,
});

/** The one table of what stands, which decide reads and the docs show. */
const ROWS = [
  row('recipe chosen', ['batch.recipe_chosen'], ['end', 'recipe'], 'chose the recipe'),
  row(
    'question answered',
    ['input.received'],
    ['end', 'recipe', 'back', 'past', 'same answer'],
    'answered a question',
  ),
  row(
    'finding marked fix',
    ['batch.resumed'],
    ['end', 'recipe', 'back', 'past', 'ignore', 'approve', 'retry'],
    'marked a finding to fix',
  ),
  row(
    'finding ignored',
    ['batch.resumed'],
    ['end', 'recipe', 'back', 'past', 'fix', 'ignore'],
    'ignored a finding',
  ),
  row(
    'plan, scope or gate approved',
    ['batch.approved'],
    ['end', 'recipe', 'back'],
    'approved the plan, scope or gate',
  ),
  row(
    'retried',
    ['batch.resumed'],
    ['end', 'recipe', 'back', 'past', 'approve'],
    'retried the step',
  ),
  row('skipped', ['batch.resumed'], ['end', 'recipe', 'back'], 'skipped a step'),
  row(
    'rewound',
    ['batch.rewound'],
    ['end', 'recipe', 'back', 'past', 'approve'],
    'rewound the batch',
  ),
  row(
    'plan corrected with lauter',
    ['batch.resumed'],
    ['end', 'recipe', 'back', 'past', 'approve', 'retry'],
    'corrected the plan with lauter',
  ),
  row('continued at a changed issue', ['order.approved'], ['end'], 'continued at a changed issue'),
  row(
    'continued or kept at a sanitize stop',
    ['batch.resumed', 'order.kept'],
    ['end'],
    'continued or kept at a sanitize stop',
  ),
  row(
    'refused push allowed',
    ['push.allowed'],
    ['end', 'recipe', 'back', 'past'],
    'allowed a refused push',
  ),
  row(
    'held proof continued',
    ['proof.approved'],
    ['end', 'recipe', 'back', 'past', 'proof skip'],
    'continued a held proof',
  ),
  row(
    'stopped',
    ['batch.stuck'],
    ['end', 'recipe', 'past', 'ignore', 'back', 'retry', 'send-back', 'small fix'],
    'stopped the batch',
  ),
  row('paused', ['order.paused'], ['end', 'pause', 'continue', 'nip'], 'paused it'),
  row('continued', ['order.continued'], ['end', 'pause'], 'continued it'),
  row('continued with --all', ['order.continued'], ['end', 'pause'], 'continued every order'),
  row('ranked', ['order.ranked'], ['end', 'pause', 'nip'], 'ranked the order'),
  row('ordered by hand', ['batch.ordered'], ['end'], 'ordered it by hand'),
  row('taken over', ['batch.taken_over'], ['end', 'send-back', 'small fix'], 'took it over'),
  row(
    'sub-order merged or dropped',
    ['sub_order.merged', 'sub_order.dropped'],
    ['end'],
    'recorded a sub-order merged or dropped',
  ),
  row(
    'review that asks for changes',
    ['pull_request.reviews_read'],
    ['end', 'recipe', 'past', 'ignore', 'back'],
    'asked for changes in a review',
  ),
  row('wound down', ['wind_down.started'], ['recipe', 'nip'], 'wound the Brewery down'),
  // What names who decided and leaves the Barkeeper nothing to undo.
  row('cancelled', ['batch.cancelled'], [], 'cancelled the batch'),
  row(
    'verdict given or review asked',
    [
      'pull_request.verdict_given',
      'pull_request.review_asked',
      'pull_request.merge_after_set',
      'pull_request.merge_after_cleared',
      'pull_request.problem_decided',
    ],
    [],
    'gave a verdict, asked for a review or set a wait',
  ),
  row('right handed over or taken back', ['right.granted', 'right.revoked'], [], 'set a right'),
  row('command on an issue', ['effect.applied'], [], 'changed an issue'),
  row(
    'command of the Barkeeper',
    [
      'command.refused',
      'barkeeper.decided',
      'barkeeper.picked',
      'barkeeper.compared',
      'barkeeper.noted',
      'hand_step.added',
      'hand_step.done',
      'helper.ran',
    ],
    [],
    'ran it',
  ),
];

/** A decision the table has a row for. */
export type DecisionRow = (typeof ROWS)[number]['decision'];

const BY_DECISION = new Map<string, (typeof ROWS)[number]>(
  ROWS.map((each) => [each.decision, each]),
);

const refuses = (decision: DecisionRow, column: Column): boolean =>
  BY_DECISION.get(decision)?.refused.includes(column) === true;

/** Who decided and what they did. */
const did = ({ row, by }: Stand): string => `${by} ${BY_DECISION.get(row)?.did}`;

export const standingTable = (): StandingTable => ({
  columns: COLUMNS,
  rows: ROWS.map(({ decision, events }) => ({
    decision,
    events,
    cells: Object.fromEntries(
      (Object.keys(COLUMNS) as Column[]).map((column) => [
        column,
        refuses(decision, column)
          ? { refused: 'it would undo the decision' }
          : { accepted: 'the decision still stands' },
      ]),
    ),
  })),
});

/** How the table classes the command `command`; undefined when it does not name it. */
export const barkeeperClass = (command: string): BarkeeperClass | undefined => TABLE.get(command);

/** Who handed the Barkeeper the right of `kind` and since when; undefined while it has none. */
export const rightOf = (state: State, kind: string): Right | undefined => state.rights?.get(kind);

/** Why each name `foedrum grant` refuses cannot be handed over: all of it stays the engineer's. */
export const KEPT = {
  push: 'allowing a refused push lets out what the secret scan stopped',
  sanitize: 'going on past a sanitize stop lets a brewer read what the scan found',
  merge: 'a pull request is merged on the code host, never by a command of Foedrum',
  rights: 'with it the Barkeeper could hand itself every right',
  proposals: 'what the Brewery learns and files is chosen from them',
  'changed-issue': 'going on with a changed issue approves text the engineer has not read',
  'outside-facts': 'approving a plan with outside facts vouches for what was read on the web',
  'other-version': "running other versions of a repository's broken files sets its own rules aside",
  'milestone-close': 'closing a milestone says that the work it names is done',
} as const;

type Kept = keyof typeof KEPT;

/** What the Barkeeper may still do on the engineer's word, through `foedrum once`. */
export const ONCE_MAY: ReadonlySet<Kept> = new Set([
  'proposals',
  'changed-issue',
  'outside-facts',
  'other-version',
  'milestone-close',
]);

const engineers = (why: string): string => `${why}; that stays the engineer's`;

/** Why `what` is the engineer's alone. */
export const keptText = (what: Kept): string => engineers(KEPT[what]);

/** Why the Barkeeper may not `act`, for what a person did that stands, as `said` tells it. */
export const standsText = (said: string, act: string): string =>
  engineers(`${said}, which stands: the Barkeeper may not ${act}`);

/** What a command of the Barkeeper needs: a right, or nothing that could be handed over. */
type Need = { kind: RightKind; kept?: Kept } | { kept: Kept };

/**
 * At a stop where Foedrum asks about something the engineer must see: the one word the Barkeeper
 * may answer, its kind, and what every other word there keeps.
 */
const ONLY = {
  order_changed: { word: 'stop', kind: 'cancel', kept: 'changed-issue' },
  proof_changed: { word: 'skip', kind: 'skip', kept: 'changed-issue' },
  sanitize: { word: 'stop', kind: 'cancel', kept: 'sanitize' },
  push_refused: { word: 'stop', kind: 'cancel', kept: 'push' },
} as const;

/** A command the table classes as of a kind, with what of it decides which. */
export type KindCommand =
  | {
      kind: 'answer';
      batchId: string;
      answers: readonly { answer: string }[];
      findings?: { fix: readonly number[] | 'all'; ignore: readonly number[] | 'all' } | undefined;
      /** As a cancel's: a `cancel` at broken files ends an order not yet routed. */
      labelled?: true | undefined;
    }
  | { kind: 'approve' | 'skip' | 'retry'; batchId: string }
  | { kind: 'rewind'; batchId: string; toStepId: string }
  /**
   * `labelled`: the batch waits to be routed and a recipe's label may be on its issue. `orders`: a
   * recipe's alone, the issue with no batch whose batch `batchId` it makes first.
   */
  | {
      kind: 'recipe' | 'cancel';
      batchId: string;
      labelled?: true | undefined;
      orders?: OrderRef | undefined;
    }
  | { kind: 'concurrency' }
  | { kind: 'group'; orders: readonly OrderRef[] }
  | { kind: 'file' }
  | { kind: 'label' }
  | { kind: 'close'; order: OrderRef }
  | { kind: 'ticket'; change: 'size' | 'milestone' }
  | { kind: 'milestone' }
  | { kind: 'send-back' | 'fix'; batchId: string }
  // Apart, so a check of both kinds narrows the rest to commands of a batch.
  | { kind: 'pause'; order?: OrderRef | undefined }
  | { kind: 'continue'; order?: OrderRef | undefined };

/**
 * The batch of a command accepted at a stop, so it is Stuck, with its recipe, and that recipe is
 * loaded.
 */
const stoppedAt = (state: State, recipes: Recipes, batchId: string) => {
  const batch = foldedBatch(state, batchId);
  const { reason } = batch.lane as Extract<Lane, { kind: 'stuck' }>;
  const recipe = recipes.find((batch.recipe as NonNullable<Batch['recipe']>).name) as Recipe;
  return { batch, reason, recipe };
};

/**
 * What `command` needs, read from `state` as it was before it. Only for a command `decide` would
 * accept, so a stop it names is the one the command answers.
 */
export const needOf = (state: State, recipes: Recipes, command: KindCommand): Need => {
  switch (command.kind) {
    case 'recipe':
      return { kind: command.orders === undefined ? 'recipe' : 'nipper' };
    case 'retry':
    case 'rewind':
    case 'cancel':
    case 'pause':
    case 'group':
    case 'file':
    case 'label':
    case 'close':
    case 'send-back':
    case 'fix':
      return { kind: command.kind };
    case 'continue':
      return { kind: 'pause' };
    // Size and milestone are each a right of their own.
    case 'ticket':
      return { kind: command.change };
    case 'milestone':
      return { kept: 'milestone-close' };
    case 'concurrency':
      return { kind: 'settings' };
    case 'skip': {
      const { reason, recipe } = stoppedAt(state, recipes, command.batchId);
      // A skip of a list of proposals goes on as `none` does.
      const list = reason.kind === 'needs_input' && recipe.choosesProposals(reason.stepId);
      return list ? { kept: 'proposals' } : { kind: 'skip' };
    }
    case 'approve': {
      const { batch, reason, recipe } = stoppedAt(state, recipes, command.batchId);
      const { stepId } = reason as Extract<StuckReason, { kind: 'plan_review' }>;
      const kind = recipe.action(stepId) === 'gate' ? 'gate' : 'plan';
      // A gate after a plan signs that plan off too, so its facts count at either.
      const facts = latestPlan(batch)?.plan.subOrders.some((subOrder) => subOrder.facts?.length);
      return facts ? { kind, kept: 'outside-facts' } : { kind };
    }
    case 'answer': {
      const lane = foldedBatch(state, command.batchId).lane;
      // A stop about broken files comes before any recipe. `again` routes the order once more, and
      // `replace` picks other files than the repository's own.
      if (lane.kind === 'stuck' && lane.reason.kind === 'broken_project') {
        const word = command.answers[0]?.answer;
        if (word === 'replace') return { kept: 'other-version' };
        return { kind: word === 'cancel' ? 'cancel' : 'retry' };
      }
      const { reason, recipe } = stoppedAt(state, recipes, command.batchId);
      if (reason.kind === 'blocked') return { kind: 'findings' };
      if (reason.kind === 'needs_input') {
        if (recipe.choosesRecipe(reason.stepId)) return { kind: 'recipe' };
        if (recipe.choosesProposals(reason.stepId)) return { kept: 'proposals' };
        if (recipe.choosesVerdict(reason.stepId)) return { kind: 'verdict' };
        const evaluation = recipe.action(reason.stepId) === 'openPullRequest';
        return { kind: evaluation ? 'evaluation' : 'questions' };
      }
      const word = command.answers[0]?.answer;
      // `post` or `stop`: decide takes no other word there.
      if (reason.kind === 'guest_brief') return { kind: word === 'post' ? 'brief' : 'cancel' };
      const only = ONLY[reason.kind as keyof typeof ONLY];
      return word === only.word ? { kind: only.kind } : { kept: only.kept };
    }
  }
};

/** A person's decisions that move a batch on, which end what their stop of it held. */
const MOVES_ON: ReadonlySet<DecisionRow> = new Set([
  'retried',
  'skipped',
  'rewound',
  'recipe chosen',
]);

/** After one of these a person's finding marked fix, or lauter, no longer holds a plan's review. */
const PLANS_AGAIN: ReadonlySet<DecisionRow> = new Set(['retried', 'rewound', 'recipe chosen']);

/** Whether a decision of one of `rows` comes after the one at `at` in `stands`. */
const followedBy = (stands: readonly Stand[], at: number, rows: ReadonlySet<DecisionRow>) =>
  stands.slice(at + 1).some(({ row }) => rows.has(row));

/** A person's pause in force as a decision, or none for the Barkeeper's own. */
const pausedBy = (pause: { by: string; via: Surface } | undefined): Stand[] =>
  pause !== undefined && ofPerson(pause) ? [{ row: 'paused', by: pause.by }] : [];

/** What people decided on the batch `batchId` itself, oldest first. */
const ownStands = (state: State, batchId: string): readonly Stand[] =>
  state.standing?.get(batchId)?.stands ?? [];

/** The keys of `order`, one for each name an order of its ticket may have (`namesOf`). */
const keysOf = (order: OrderRef, brewery: string | undefined): string[] =>
  namesOf(order, brewery).map(orderKey);

/** What people decided on the order of `keys` itself: a rank or a continue. */
const onOrder = (state: State, keys: readonly string[]): Stand[] =>
  keys.flatMap((key) => state.orderStands?.get(key) ?? []);

/** A person's wind-down, where nothing of the order `keys` has `started`, and their pauses of it. */
const heldBack = (state: State, keys: readonly string[], started: boolean): Stand[] => [
  ...(state.windDown !== undefined && !started
    ? [{ row: 'wound down' as const, by: state.windDown.by }]
    : []),
  ...pausedBy(state.pauses.all),
  ...keys.flatMap((key) => pausedBy(state.pauses.orders.get(key))),
];

/** What stands on `batch`, its own decisions last and oldest first. */
const standsOn = (
  state: State,
  batch: Batch,
  brewery: string | undefined,
  labelled = false,
): Stand[] => {
  const keys = keysOf(orderOfBatch(state, batch), brewery);
  const own = ownStands(state, batch.id);
  // A sign-off of a plan holds the sub-orders ordered from it too, with no step of theirs.
  const parent = batch.plan === undefined ? [] : ownStands(state, batch.plan.batchId);
  return [
    ...parent
      .filter(({ row }) => row === 'plan, scope or gate approved')
      .map(({ row, by }) => ({ row, by })),
    ...onOrder(state, keys),
    // A label counts as a person's before routing, when the fold has no choice to read yet.
    ...(labelled ? [LABEL_CHOICE] : []),
    ...heldBack(state, keys, batch.steps.size > 0),
    ...own.filter((stand, at) => stand.row !== 'stopped' || !followedBy(own, at, MOVES_ON)),
  ];
};

/** What stands against a pause or a continue of `order`, or with none of every order. */
const orderWide = (
  state: State,
  column: 'pause' | 'continue',
  order: OrderRef | undefined,
  brewery: string | undefined,
): Stand[] => {
  const keys = order && keysOf(order, brewery);
  const paused =
    keys === undefined
      ? [state.pauses.all, ...(column === 'continue' ? state.pauses.orders.values() : [])]
      : keys.map((key) => state.pauses.orders.get(key));
  if (column === 'continue') return paused.flatMap(pausedBy);
  const left = ordersLeft(state);
  const going = [...state.batches.values()].flatMap((batch) => {
    const of = orderOfBatch(state, batch);
    return left.has(orderKey(of)) ? [{ batch, of }] : [];
  });
  const live = going.flatMap(({ batch, of }) =>
    !batchEnded(batch) && keys?.includes(orderKey(of)) !== false ? [batch] : [],
  );
  // An issue with no batch brews nothing, and neither does one whose order ended, so its rank is
  // nothing a pause of every order undoes.
  const batched = new Set(going.flatMap(({ of }) => keysOf(of, brewery)));
  const onOrders =
    keys === undefined
      ? [...(state.orderStands ?? [])].flatMap(([of, stands]) => (batched.has(of) ? stands : []))
      : onOrder(state, keys);
  return [
    ...(keys === undefined && state.continuedAll !== undefined
      ? [{ row: 'continued with --all' as const, by: state.continuedAll }]
      : []),
    ...onOrders,
    ...live.flatMap((batch) => ownStands(state, batch.id)),
    ...paused.flatMap(pausedBy),
  ];
};

/** A command on one batch. */
export type OnBatch = Exclude<
  KindCommand,
  {
    kind:
      | 'pause'
      | 'continue'
      | 'concurrency'
      | 'group'
      | 'file'
      | 'label'
      | 'close'
      | 'ticket'
      | 'milestone';
  }
>;

/** What stands against ordering the issue of `order`, which has no batch to decide on. */
const standsOnOrder = (state: State, order: OrderRef, brewery: string | undefined): Stand[] => {
  const keys = keysOf(order, brewery);
  return [...onOrder(state, keys), ...heldBack(state, keys, false)];
};

/** The columns of the table `command` falls in at the batch's `stop`, if it is at one. */
const columnsOf = (
  command: OnBatch,
  stop: StuckReason | undefined,
  recipe: Recipe | undefined,
): Column[] => {
  switch (command.kind) {
    case 'cancel':
      return ['end'];
    case 'skip':
      return ['past'];
    case 'rewind':
      return ['past', 'back'];
    case 'recipe':
    case 'retry':
    case 'approve':
    case 'send-back':
      return [command.kind];
    case 'fix':
      return ['small fix'];
    case 'answer': {
      const { findings, answers } = command;
      if (findings !== undefined) {
        // An answer that only ignores goes on past the step.
        const marked = findings.fix.length > 0 ? 'fix' : 'past';
        return findings.ignore.length > 0 ? [marked, 'ignore'] : [marked];
      }
      const word = answers[0]?.answer;
      if (stop?.kind === 'needs_input') {
        const closes = recipe?.choosesVerdict(stop.stepId) === true && word === 'close';
        return [closes ? 'end' : 'same answer'];
      }
      if (stop?.kind === 'proof_changed') return word === 'skip' ? ['proof skip'] : [];
      if (stop?.kind === 'broken_project') return word === 'cancel' ? ['end'] : ['retry'];
      return word === 'stop' ? ['end'] : [];
    }
  }
};

/** Whether `stand`, whose row refuses `column`, covers `command` at `batch` as it is now. */
const coversAt = (
  state: State,
  batch: Batch,
  stop: StuckReason | undefined,
  recipe: Recipe | undefined,
  command: KindCommand,
) => {
  const at = stop && stepOfReason(stop);
  // A parallel group counts as one step.
  const grouped = (step: string) => recipe?.group(step) ?? step;
  const same = (step: string | undefined) =>
    step !== undefined && at !== undefined && grouped(step) === grouped(at);
  // Only a rewind ranks steps, and decide takes none without the batch's recipe.
  const rank = (step: string) => {
    const loaded = recipe as Recipe;
    return loaded.steps.indexOf(loaded.children(grouped(step))?.[0] ?? step);
  };
  const own = ownStands(state, batch.id);
  const notAfter = (step: string, decided: string) =>
    rank(decided) >= 0 && rank(step) <= rank(decided);
  const stepsWith = (of: (step: Step) => boolean) =>
    [...batch.steps.values()].filter(of).map(({ id }) => id);
  const ownStop = at !== undefined && recipe?.action(at) === 'openPullRequest';
  const reviewedBack = ({ pullRequest, ids }: NonNullable<Stand['reviews']>) =>
    stepsWith((step) => {
      const acted = actedOnAt(step, pullRequest);
      return ids.some((id) => acted.has(id));
    });
  // The steps the decision of `stand` is at: a stop at one of them is past it.
  const within = (stand: Stand): boolean => {
    if (stand.row === 'stopped') return true;
    if (stand.reviews !== undefined) {
      const acted = actedOn(batch, stand.reviews.pullRequest);
      // Until it sends the batch back, a review holds every stop.
      if (!stand.reviews.ids.every((id) => acted.has(id))) return true;
      return ownStop || reviewedBack(stand.reviews).some(same);
    }
    if (stand.row === 'rewound') return same(stand.toStepId);
    if (stand.row === 'plan corrected with lauter' && same(recipe?.chosen('lauter'))) return true;
    if (stand.row === 'finding marked fix') {
      const sentTo = stepsWith((step) =>
        [...step.attempts.values()].some(
          ({ route }) => route?.why === 'findings' && route.from === stand.stepId,
        ),
      );
      if (sentTo.some(same)) return true;
    }
    return same(stand.stepId);
  };
  const lapses = (stand: Stand) =>
    (stand.row === 'finding marked fix' || stand.row === 'plan corrected with lauter') &&
    followedBy(own, own.indexOf(stand), PLANS_AGAIN);
  return (column: Column, stand: Stand): boolean => {
    switch (column) {
      case 'past':
        return (
          within(stand) &&
          (command.kind !== 'rewind' || (at !== undefined && rank(command.toStepId) > rank(at)))
        );
      case 'back': {
        const { toStepId } = command as Extract<KindCommand, { kind: 'rewind' }>;
        if (stand.row === 'stopped') return true;
        if (stand.reviews !== undefined) {
          return ownStop || reviewedBack(stand.reviews).some((step) => notAfter(toStepId, step));
        }
        return stand.stepId !== undefined && notAfter(toStepId, stand.stepId);
      }
      case 'retry':
        return (
          stand.row === 'stopped' ||
          (stop?.kind === 'plan_review' && within(stand) && !lapses(stand))
        );
      case 'approve': {
        const { stepId, attempt } = stop as Extract<StuckReason, { kind: 'plan_review' }>;
        return placeOnPath(batch, stepId, attempt) < (stand.ran ?? 0) && !lapses(stand);
      }
      case 'same answer':
        // `foedrum mash --override` asks the recipe again, so that answer is open.
        return (
          stop?.kind === 'needs_input' &&
          stop.questions.some(({ q }) => stand.questions?.includes(q)) &&
          !(batch.recipe?.reason === MASH_OVERRIDE_REASON && recipe?.choosesRecipe(stop.stepId))
        );
      case 'fix':
        return same(stand.stepId);
      case 'ignore': {
        if (stand.row !== 'finding marked fix') return within(stand);
        const step = batch.steps.get(stand.stepId ?? '');
        // Once the step approved, what it finds next is new.
        const approved = [...(step?.attempts.values() ?? [])].some(
          (each) =>
            each.attempt > (stand.attempt as number) &&
            each.phase === 'finished' &&
            each.outcome.kind === 'succeeded',
        );
        return same(stand.stepId) && !approved;
      }
      case 'proof skip': {
        const held = stop as Extract<StuckReason, { kind: 'proof_changed' }>;
        const proof = batch.steps.get(held.stepId)?.attempts.get(held.attempt)?.proof;
        // Its row's decision always holds a proof, so an attempt without one matches none.
        return isDeepStrictEqual(proof, stand.proof);
      }
      default:
        return true;
    }
  };
};

/**
 * Why the Barkeeper may not have `command`, for what a person decided that stands, saying who
 * decided; undefined when nothing does. Only for a command `decide` would accept from anyone.
 * What stands on a ticket of the Brewery `brewery` stands by each name of it.
 */
export const standsAgainst = (
  state: State,
  recipes: Recipes,
  command: KindCommand,
  brewery: string | undefined,
): string | undefined => {
  const told = (stand: Stand) => standsText(did(stand), `${command.kind} after it`);
  if (command.kind === 'pause' || command.kind === 'continue') {
    const column = command.kind;
    const held = orderWide(state, column, command.order, brewery).findLast(({ row }) =>
      refuses(row, column),
    );
    return held && told(held);
  }
  // No row refuses these: see the columns.
  if (
    command.kind === 'concurrency' ||
    command.kind === 'file' ||
    command.kind === 'label' ||
    command.kind === 'ticket' ||
    command.kind === 'milestone'
  ) {
    return undefined;
  }
  if (command.kind === 'group' || command.kind === 'close') {
    const orders = command.kind === 'group' ? command.orders : [command.order];
    for (const order of orders.flatMap((each) => namesOf(each, brewery))) {
      const batch = batchReached(state, order);
      const stands = batch ? standsOn(state, batch, brewery) : standsOnOrder(state, order, brewery);
      const held = stands.findLast(({ row }) => refuses(row, command.kind));
      if (held !== undefined) return told(held);
    }
    return undefined;
  }
  if (command.kind === 'recipe' && command.orders !== undefined) {
    const held = standsOnOrder(state, command.orders, brewery).findLast(({ row }) =>
      refuses(row, 'nip'),
    );
    return held && told(held);
  }
  const batch = foldedBatch(state, command.batchId);
  const stop = batch.lane.kind === 'stuck' ? batch.lane.reason : undefined;
  const recipe = batch.recipe && recipes.find(batch.recipe.name);
  const covers = coversAt(state, batch, stop, recipe, command);
  const labelled = 'labelled' in command && command.labelled === true;
  const stands = standsOn(state, batch, brewery, labelled);
  for (const column of columnsOf(command, stop, recipe)) {
    const held = stands.findLast((stand) => refuses(stand.row, column) && covers(column, stand));
    if (held !== undefined) return told(held);
  }
  return undefined;
};

/**
 * What a rewind of the Barkeeper may not lack: the commit each repository's work had reached at the
 * latest decision on the batch that refuses a rewind, and what a person did then.
 */
export const workHeld = (
  state: State,
  batchId: string,
): { said: string; held: Readonly<Record<string, string>> } | undefined => {
  // Only a decision on a batch holds work, and none on an order, whatever its name.
  const latest = standsOn(state, foldedBatch(state, batchId), undefined).findLast(
    ({ row, held }) => held !== undefined && refuses(row, 'back'),
  );
  return latest?.held && { said: did(latest), held: latest.held };
};
