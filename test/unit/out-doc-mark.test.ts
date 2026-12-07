import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { keepOutDocs, markOutDocs } from '../../src/engine/kept-out-docs.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const ref = { batchId: 'b1', stepId: 'brew', attempt: 1 };
const limits = { outDoc: { file: 'brew.md', schema: undefined as never } };
const text = '---\n{"status":"failed","summary":"s"}\n---\n';
const failed: AttemptEnd['ending'] = { kind: 'failed', retryable: true, reason: 'it failed' };

/** A runner whose every attempt ends with `end`, and whose stops and progress are noted. */
const runnerEnding = (end: AttemptEnd) => {
  const stops: string[] = [];
  const runner: BrewerRunner = {
    start: (attempt) => ({
      ended: Promise.resolve(end),
      stop: () => stops.push(attempt.ref.stepId),
    }),
    progress: (asked) =>
      asked.stepId === 'brew'
        ? { lastProgressAt: new Date(0), turnsWithoutProgress: 0 }
        : undefined,
  };
  return { runner, stops };
};

describe('markOutDocs (#1391)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  it('marks an end that read an out doc, and keepOutDocs leaves the mark with the text taken off', async () => {
    const { runner } = runnerEnding({ ending: failed, outDoc: text });
    const end = await keepOutDocs({ runner: markOutDocs(runner), store }).start({ ref, limits })
      .ended;
    assert.deepEqual(end, { ending: failed, wroteOutDoc: true });
    assert.deepEqual(store.keptOutDocs(), [{ ...ref, text }]);
  });

  it('leaves an end that read no out doc without the mark', async () => {
    const { runner } = runnerEnding({ ending: failed });
    const end = await markOutDocs(runner).start({ ref, limits }).ended;
    assert.deepEqual(end, { ending: failed });
  });

  it('passes stops and progress through to the runner', () => {
    const { runner, stops } = runnerEnding({ ending: failed });
    const marked = markOutDocs(runner);
    marked.start({ ref, limits }).stop();
    assert.deepEqual(stops, ['brew']);
    assert.ok(marked.progress(ref));
    assert.equal(marked.progress({ ...ref, stepId: 'other' }), undefined);
  });
});

describe('the out doc mark of a step.finished (#1391)', () => {
  const atNow = '2026-10-15T12:00:00.000Z';
  const context: Context = {
    now: new Date(atNow),
    reminderMs: 48 * hour,
    routingMs: hour,
    recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['brew'], pullRequests: [] }) }),
  };
  const running: Event[] = [
    eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 100 },
      routeBy: '2026-12-31T00:00:00Z',
    }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'feature label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-10-15T11:00:00.000Z' }),
    eventBuilders['step.started']({ ...ref, at: atNow }),
  ];
  const finish = (extra: Partial<Extract<Command, { kind: 'finish' }>>): Command => ({
    kind: 'finish',
    ...ref,
    ending: { kind: 'failed', retryable: false, reason: 'no' },
    ...extra,
  });
  const finishedOf = (command: Command): Extract<Event, { type: 'step.finished' }> => {
    const decision = decide(fold(running), command, context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const [event] = decision.kind === 'accepted' ? decision.events : [];
    assert.equal(event?.type, 'step.finished');
    return event as Extract<Event, { type: 'step.finished' }>;
  };

  it('records an end that wrote an out doc, and folds it onto the finished attempt', () => {
    const event = finishedOf(finish({ wroteOutDoc: true }));
    assert.equal(event.outDoc, true);
    const attempt = fold([...running, event])
      .batches.get('b1')
      ?.steps.get('brew')
      ?.attempts.get(1);
    assert.equal(attempt?.phase === 'finished' && attempt.outDoc, true);
  });

  it('records no mark for an end that wrote none, and folds none', () => {
    const event = finishedOf(finish({}));
    assert.equal('outDoc' in event, false);
    const attempt = fold([...running, event])
      .batches.get('b1')
      ?.steps.get('brew')
      ?.attempts.get(1);
    assert.ok(attempt?.phase === 'finished');
    assert.equal('outDoc' in attempt, false);
  });

  it('reads the mark only as true', () => {
    const event = finishedOf(finish({ wroteOutDoc: true }));
    assert.equal(Event.safeParse(event).success, true);
    assert.equal(Event.safeParse({ ...event, outDoc: false }).success, false);
  });
});
