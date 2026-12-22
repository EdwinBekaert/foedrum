// What a test of a Taster's round needs to play it through `decide` on the shipped recipes: the
// batch's first events, an attempt run to its success, a Taster's end blocked on findings, as it is
// given to `decide` or as the log records it, and what `decide` wrote of the end. Batch `b1`, unless
// a test names another.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Context, decide, type Ending } from '../../src/engine/decide.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event, OpenFinding, ScheduleRoute } from '../../src/schemas/events.ts';
import {
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from './commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
if (!loaded.valid) throw new Error(loaded.problems.join('\n'));
/** The shipped recipes. */
export const shipped = loaded.recipes;

const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: shipped,
};

/** The commit every attempt of a round runs on. */
export const TIP = 'c'.repeat(40);

type Blocked = Extract<Ending, { kind: 'blocked' }>;
/** A finding as a Taster's end carries it. */
export type EndFinding = NonNullable<Blocked['findings']>[number];

/** A finding about the file `file`. */
export const findingAt = (file: string, line = 3): EndFinding => ({
  file,
  line,
  severity: 'minor',
  why: 'the file says the old thing',
  introduced: true,
  confidence: 0.9,
});

/** The batch's order and the choice of `recipe`. */
export const head = (recipe: string): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe, reason: 'x' }),
];

/** The attempt of `stepId` run to its success on `TIP`, sent by `route` when given. */
export const ran = (stepId: string, attempt: number, route?: ScheduleRoute): Event[] => [
  scheduledAttempt(stepId, attempt, route),
  startedAttempt(stepId, attempt, TIP),
  succeededAttempt(stepId, attempt, TIP),
];

/** The attempt of `stepId` scheduled and started, still running. */
export const running = (stepId: string, attempt = 1): Event[] => [
  scheduledAttempt(stepId, attempt),
  startedAttempt(stepId, attempt, TIP),
];

/** A Taster's end blocked on `findings`, of which those numbered `ofDocs` name a docs file. */
export const blockedOn = (findings: readonly EndFinding[], ofDocs: readonly number[]): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'The Taster asks for changes',
  findings: [...findings],
  ...(ofDocs.length > 0 ? { ofDocs: [...ofDocs] } : {}),
});

/**
 * The attempt `ref` ended blocked on `findings`, as the log records it: `ofDocs` numbers those that
 * name a docs file, and `more` counts those not kept.
 */
export const findingsRecorded = (
  ref: AttemptRef,
  findings: readonly OpenFinding[],
  ofDocs: readonly number[],
  { more = 0, reason = 'blocked (findings): the Taster asks for changes' } = {},
): Event =>
  eventBuilders['step.finished']({
    ...ref,
    outcome: { kind: 'failed', retryable: false, reason },
    findings: {
      kept: [...findings],
      more,
      ...(ofDocs.length > 0 ? { ofDocs: [...ofDocs] } : {}),
    },
  });

/** `stepId`'s first attempt ended blocked on `findings`, those numbered `ofDocs` about docs. */
export const blockedWith = (
  stepId: string,
  findings: readonly OpenFinding[],
  ofDocs: readonly number[],
): Event => findingsRecorded(roundRef(stepId, 1), findings, ofDocs);

/** The batch `b1` of `events`, folded. */
export const batchOf = (events: readonly Event[]): Batch => {
  const batch = fold([...events]).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

/**
 * pint's batch with its parallel tasting running, `acceptance` and `design-conformance` passed, and
 * `earlier`, the end of another child.
 */
export const pintTastingAfter = (earlier: Event): Event[] => [
  ...head('pint'),
  ...ran('implement', 1),
  ...ran('docs', 1),
  ...['correctness', 'acceptance', 'security', 'design-conformance'].flatMap((child) =>
    running(child),
  ),
  succeededAttempt('acceptance', 1, TIP),
  succeededAttempt('design-conformance', 1, TIP),
  earlier,
];

/** The events `decide` writes when attempt 1 of `step` of the batch at `events` ends as `ending`. */
export const finishedWith = (events: Event[], step: string, ending: Ending): readonly Event[] => {
  const decision = decide(fold(events), { kind: 'finish', ...roundRef(step, 1), ending }, context);
  if (decision.kind !== 'accepted') throw new Error(JSON.stringify(decision));
  return decision.events;
};

/** The attempts a decision scheduled, with the route that sent each. */
export const scheduledOf = (events: readonly Event[]) =>
  events.flatMap((event) =>
    event.type === 'step.scheduled'
      ? [{ step: `${event.stepId}#${event.attempt}`, route: event.route }]
      : [],
  );

/** The kinds of the stops a decision made. */
export const stuckOf = (events: readonly Event[]) =>
  events.flatMap((event) => (event.type === 'batch.stuck' ? [event.reason.kind] : []));
