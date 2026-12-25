// The Barkeeper's pick at a stop beside the command the engineer gave there
// (docs/design/humans/commands.md). The count of them says how often the two agreed, not who was
// right.

import { isDeepStrictEqual } from 'node:util';
import type { Event } from '../schemas/events.ts';
import { type Batch, foldedBatch, type State } from './fold.ts';
import type { Recipes } from './recipes.ts';

type Compared = Extract<Event, { type: 'barkeeper.compared' }>;

/** The latest comparisons of a kind the count reads. */
const COUNTED = 20;

const latestStop = (batch: Batch): number | undefined => batch.stops?.at(-1)?.order;

/**
 * A comparison for each pick whose stop the engineer's command `typed` ended, from the fold `before`
 * it and `after` it.
 */
export const comparisons = (
  before: State,
  after: State,
  recipes: Recipes,
  typed: Pick<Compared, 'command' | 'answer' | 'by' | 'via' | 'at'>,
): Compared[] =>
  [...before.batches.values()].flatMap((batch) => {
    const { lane, pick, issue, repo } = batch;
    if (lane.kind !== 'stuck' || pick === undefined || pick.stop !== latestStop(batch)) return [];
    const now = foldedBatch(after, batch.id);
    if (now.lane.kind === 'stuck' && latestStop(now) === pick.stop) return [];
    const { reason } = lane;
    // A recipe that no longer loads must not hold up the engineer's command.
    const recipeAsked =
      reason.kind === 'needs_input' &&
      recipes
        .find((batch.recipe as NonNullable<Batch['recipe']>).name)
        ?.choosesRecipe(reason.stepId);
    return [
      {
        type: 'barkeeper.compared' as const,
        kind: pick.kind,
        order: { issue, ...(repo === undefined ? {} : { repo }) },
        picked: { command: pick.command, answer: pick.answer, reason: pick.reason },
        ...(recipeAsked ? { recipeAsked } : {}),
        ...typed,
      },
    ];
  });

const chooses = (command: string): boolean => command === 'answer' || command === 'recipe';

/** Whether the engineer gave what was picked: the same choice, whatever its notes and reasons. */
const agreed = ({ picked, command, answer, recipeAsked }: Compared): boolean =>
  (command === picked.command ||
    (recipeAsked === true && chooses(command) && chooses(picked.command))) &&
  isDeepStrictEqual(answer, picked.answer);

/** A line for each kind with a comparison: how often the latest ones agreed. */
export const pickCounts = (events: readonly Event[]): string[] => {
  const compared = events.filter((event) => event.type === 'barkeeper.compared');
  return [...Map.groupBy(compared, ({ kind }) => kind)].map(([kind, all]) => {
    const latest = all.slice(-COUNTED);
    const times = latest.length === 1 ? 'time' : 'times';
    return `${kind}: same as yours ${latest.filter(agreed).length} of ${latest.length} ${times}`;
  });
};
