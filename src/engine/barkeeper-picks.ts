// The Barkeeper's pick at a stop beside the command the engineer gave there
// (docs/design/humans/commands.md). The count of them says how often the two agreed, not who was
// right.

import { isDeepStrictEqual } from 'node:util';
import type { Event } from '../schemas/events.ts';
import { type Batch, foldedBatch, latestStopOrder, type State } from './fold.ts';
import { counted } from './receipt.ts';

type Compared = Extract<Event, { type: 'barkeeper.compared' }>;

/** The latest comparisons of a kind the count reads. */
const COUNTED = 20;

/** Whether `batch` is Stuck at the stop whose `order` is `stop`. */
const stuckAt = (batch: Batch, stop: number | undefined): boolean =>
  batch.lane.kind === 'stuck' && latestStopOrder(batch) === stop;

/**
 * A comparison for each pick whose stop the engineer's command `typed` ended, from the fold `before`
 * it, the fold `after` it and its `events`.
 */
export const comparisons = (
  before: State,
  after: State,
  events: readonly Event[],
  typed: Pick<Compared, 'command' | 'answer' | 'by' | 'via' | 'at'>,
): Compared[] =>
  [...before.batches.values()].flatMap((batch) => {
    const { pick, issue, repo } = batch;
    if (
      pick === undefined ||
      !stuckAt(batch, pick.stop) ||
      stuckAt(foldedBatch(after, batch.id), pick.stop)
    ) {
      return [];
    }
    // Read from what was recorded, never from the recipe file, which may no longer load: the kind of
    // a picked `answer` says it chose a recipe, and a choice some step asked for says the given one.
    const recipeAsked =
      (pick.command === 'answer' && pick.kind === 'recipe') ||
      events.some((event) => event.type === 'batch.recipe_chosen' && 'askedBy' in event);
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
    return `${kind}: same as yours ${latest.filter(agreed).length} of ${counted(latest.length, 'time')}`;
  });
};
