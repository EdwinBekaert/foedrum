// The step a Stuck batch's skip goes on to, as `decide` records it in every `blocked` stop (ADR 1682),
// played on a fake recipe: the stop of a Cellarman round that a Taster group's findings sent, one a
// route's divergence made, and one whose sender the recipe no longer has.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import {
  foundFindingsAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const BASE = 'a'.repeat(40);
const FIRST = 'c'.repeat(40);

const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    // The Tasters' group sits between implement and polish; correctness sends implement again.
    flight: fakeRecipe({
      steps: ['implement', 'tasting', 'polish'],
      groups: { tasting: ['correctness', 'security'] },
      routes: { correctness: { findings: 'implement' } },
    }),
    // The Gauger is skipped by its when, which implement's findings route leads back to.
    lane: fakeRecipe({
      steps: ['gauge', 'implement', 'taste', 'polish'],
      skips: { gauge: 'recipe.testFirst' },
      routes: { implement: { findings: 'gauge' }, taste: { findings: 'implement' } },
    }),
  }),
};

const head = (recipe: string): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe, reason: 'a test recipe' }),
];

/** The events `decide` writes for `command` on the log `events`, which it accepts. */
const decided = (events: Event[], command: Command): readonly Event[] => {
  const decision = decide(fold(events), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? decision.events : [];
};

/** The reason of the batch.stuck event that implement's attempt 2 ending blocked writes after `events`. */
const stuckReasonAfter = (
  events: Event[],
  blockerKind: 'environment' | 'findings',
): StuckReason => {
  const ended = decided(events, {
    kind: 'finish',
    ...roundRef('implement', 2),
    ending: { kind: 'blocked', blockerKind, summary: 'it cannot go on' },
  });
  const stuck = ended.find((event) => event.type === 'batch.stuck');
  assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(ended));
  return stuck.reason;
};

/** The attempts that a person's skip of the batch Stuck after `events` schedules, in order. */
const afterSkip = (events: Event[]): string[] =>
  decided(events, { kind: 'skip', batchId: 'b1', by: 'ada', via: 'terminal' }).flatMap((event) =>
    event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
  );

describe('the step a skip goes on to, recorded in a blocked stop (ADR 1682)', () => {
  /** implement's round that correctness, a child of the tasting group, sent back, started and unfinished. */
  const sentByTaster: Event[] = [
    ...head('flight'),
    scheduledAttempt('implement', 1),
    startedAttempt('implement', 1, BASE),
    succeededAttempt('implement', 1, FIRST),
    scheduledAttempt('correctness', 1),
    scheduledAttempt('security', 1),
    startedAttempt('correctness', 1, FIRST),
    startedAttempt('security', 1, FIRST),
    foundFindingsAttempt('correctness', 1),
    succeededAttempt('security', 1),
    scheduledAttempt('implement', 2, { from: 'correctness', why: 'findings' }),
    startedAttempt('implement', 2, FIRST),
  ];

  it('names the step after the group when a child of it sent the round', () => {
    const reason = stuckReasonAfter(sentByTaster, 'environment');
    assert.equal(reason.kind === 'blocked' ? reason.skipsTo : undefined, 'polish');
  });

  it('goes on after the group, not after its first child, when a child of it sent the round', () => {
    const stuck = eventBuilders['batch.stuck']({
      reason: { kind: 'blocked', stepId: 'implement', blockerKind: 'environment', summary: 'x' },
      options: ['skip'],
    });
    assert.deepStrictEqual(afterSkip([...sentByTaster, stuck]), ['polish#1']);
  });

  it('is written by a stop a route made on a divergence, whichever way the batch got Stuck', () => {
    const events = [
      ...head('lane'),
      eventBuilders['step.skipped']({ batchId: 'b1', stepId: 'gauge', when: 'recipe.testFirst' }),
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, BASE),
      succeededAttempt('implement', 1, FIRST),
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, FIRST),
      foundFindingsAttempt('taste', 1),
      scheduledAttempt('implement', 2, { from: 'taste', why: 'findings' }),
      startedAttempt('implement', 2, FIRST),
    ];
    const reason = stuckReasonAfter(events, 'findings');
    assert.equal(reason.kind === 'blocked' ? reason.blockerKind : undefined, 'divergence');
    assert.equal(reason.kind === 'blocked' ? reason.skipsTo : undefined, 'polish');
  });

  it('says nothing of where a skip goes when the recipe no longer has the step that sent the round', () => {
    const events = [
      ...head('flight'),
      scheduledAttempt('implement', 2, { from: 'ghost', why: 'findings' }),
      startedAttempt('implement', 2, FIRST),
    ];
    const reason = stuckReasonAfter(events, 'environment');
    assert.equal(reason.kind, 'blocked');
    assert.equal('skipsTo' in reason, false);
  });

  it('goes on in recipe order when the recipe no longer has the step that sent the round', () => {
    const stuck = eventBuilders['batch.stuck']({
      reason: { kind: 'blocked', stepId: 'implement', blockerKind: 'environment', summary: 'x' },
      options: ['skip'],
    });
    const events = [
      ...head('flight'),
      scheduledAttempt('implement', 2, { from: 'ghost', why: 'findings' }),
      startedAttempt('implement', 2, FIRST),
      stuck,
    ];
    assert.deepStrictEqual(afterSkip(events), ['correctness#1', 'security#1']);
  });
});
