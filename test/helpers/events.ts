// One builder per event type: a valid event with defaults for the required fields, and typed
// overrides for the rest.

import type { Event } from '../../src/schemas/events.ts';

type ChosenByHuman = Extract<Event, { type: 'batch.recipe_chosen'; source: 'human' }>;
type ChosenByMachine = Exclude<Extract<Event, { type: 'batch.recipe_chosen' }>, ChosenByHuman>;

/** The event a builder of `type` builds: `batch.recipe_chosen` builds the label's and the router's. */
type Built<Type extends Event['type']> = Type extends 'batch.recipe_chosen'
  ? ChosenByMachine
  : Extract<Event, { type: Type }>;

/** The fields of an event of a builder's type that a test sets itself. */
export type EventOverrides<Shape> = Partial<Omit<Shape, 'type'>>;

type EventBuilder<Type extends Event['type']> = (
  overrides?: EventOverrides<Built<Type>>,
) => Built<Type>;

/** A builder for every event type: a type with no builder fails the typecheck. */
export type EventBuilders = { [Type in Event['type']]: EventBuilder<Type> };

const notImplemented = (): never => {
  throw new Error('not implemented');
};

export const eventBuilders: EventBuilders = {
  'batch.ordered': notImplemented,
  'batch.recipe_chosen': notImplemented,
  'step.scheduled': notImplemented,
  'step.skipped': notImplemented,
  'step.started': notImplemented,
  'step.finished': notImplemented,
  'input.received': notImplemented,
  'batch.stuck': notImplemented,
  'batch.resumed': notImplemented,
  'batch.approved': notImplemented,
  'order.decomposed': notImplemented,
  'order.ranked': notImplemented,
  'batch.waiting': notImplemented,
  'bottle.opened': notImplemented,
  'release.observed': notImplemented,
  'system.mapped': notImplemented,
  'batch.rewound': notImplemented,
  'batch.on_tap': notImplemented,
  'batch.cancelled': notImplemented,
  'order.approved': notImplemented,
  'push.allowed': notImplemented,
  'batch.failing': notImplemented,
  'batch.recovered': notImplemented,
  'batch.taken_over': notImplemented,
  'sub_order.merged': notImplemented,
  'pull_request.ended': notImplemented,
  'pull_request.base_checked': notImplemented,
  'pull_request.base_check_slot': notImplemented,
  'pull_request.pair_checked': notImplemented,
  'pull_request.checks_pending': notImplemented,
  'pull_request.checks_finished': notImplemented,
  'pull_request.reviews_read': notImplemented,
  'pull_request.checks_rerun': notImplemented,
  'effect.applied': notImplemented,
  'order.paused': notImplemented,
  'order.continued': notImplemented,
  'wind_down.started': notImplemented,
  'wind_down.ended': notImplemented,
  'step.rescheduled': notImplemented,
  'usage.window_closed': notImplemented,
  'usage.window_opened': notImplemented,
};

/** `batch.recipe_chosen` by its source: a label's and the router's take no `by` or `via`, a human's does. */
export const recipeChosenBy: {
  label: (overrides?: EventOverrides<ChosenByMachine>) => ChosenByMachine;
  router: (overrides?: EventOverrides<ChosenByMachine>) => ChosenByMachine;
  human: (overrides?: EventOverrides<ChosenByHuman>) => ChosenByHuman;
} = {
  label: notImplemented,
  router: notImplemented,
  human: notImplemented,
};
