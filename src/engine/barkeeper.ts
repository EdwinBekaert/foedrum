// What the Barkeeper, an assistant that runs `foedrum` with FOEDRUM_SURFACE=barkeeper set, may do:
// each command read as reading, of a kind the engineer hands over, or refused
// (docs/design/humans/commands.md). Whatever no kind names is refused.

import type { RightKind, StuckReason } from '../schemas/events.ts';
import { type Batch, foldedBatch, type Lane, type Right, type State } from './fold.ts';
import { latestPlan } from './plan-comment.ts';
import type { Recipe, Recipes } from './recipes.ts';

export type BarkeeperClass = 'reading' | 'kind' | 'refused';

const classed = (of: BarkeeperClass, names: string) =>
  names.split(' ').map((name) => [name, of] as const);

// A Map, so a name like `constructor` finds nothing.
const TABLE: ReadonlyMap<string, BarkeeperClass> = new Map([
  ...classed('reading', 'doctor status stuck brewers lenses handover replay'),
  ...classed('kind', 'answer approve cancel continue pause recipe retry rewind skip'),
  ...classed(
    'refused',
    'init resume lauter merged drop stop wind-down concurrency notify order pr brew mash rank takeover serve grant revoke',
  ),
]);

/** What one decision of a person says of one column: where it is refused, or why it is not. */
export type Standing = { refused: string } | { accepted: string };

/** What a person's decision refuses the Barkeeper afterwards. */
export interface StandingTable {
  /** Each column and what of the Barkeeper it covers: a command, or `answer <word>`. */
  columns: Readonly<Record<string, readonly string[]>>;
  /** Each decision, the events that record it, and its cell in every column. */
  rows: readonly {
    decision: string;
    events: readonly string[];
    cells: Readonly<Record<string, Standing>>;
  }[];
}

/** The one table of what stands, which decide reads and the docs show. */
export const standingTable = (): StandingTable => {
  throw new Error('not implemented');
};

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
} as const;

type Kept = keyof typeof KEPT;

/** Why `what` is the engineer's alone. */
export const keptText = (what: Kept): string => `${KEPT[what]}; that stays the engineer's`;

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
  | { kind: 'answer'; batchId: string; answers: readonly { answer: string }[] }
  | { kind: 'approve' | 'skip'; batchId: string }
  | { kind: 'recipe' | 'retry' | 'rewind' | 'cancel' | 'pause' | 'continue' };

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
    case 'retry':
    case 'rewind':
    case 'cancel':
    case 'pause':
      return { kind: command.kind };
    case 'continue':
      return { kind: 'pause' };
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
