// A wind-down and a person's pause: a batch a pause holds with no attempt
// started waits for a person's continue, so it does not keep the wind-down going; one whose attempt
// runs does, since serve's stop would end that attempt unrecorded.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold, foldedBatch, hasRunningAttempt } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { brewingCount, windDownLine } from '../../src/engine/wind-down.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

const who = { by: 'ada', via: 'terminal' } as const;

describe('what keeps a wind-down going, beside a pause (ADR 0472)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({
      store,
      recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) }),
    });
  });
  afterEach(() => store.close());

  const accept = (command: Command): void =>
    assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
  /** Orders issue 12 and routes it to pint: its plan#1 is scheduled, not started. */
  const brewing = (): void => {
    accept({ kind: 'order', batchId: 'b12', order: { issue: 12 } });
    accept({ kind: 'route', batchId: 'b12', recipe: 'pint', reason: 'label', source: 'label' });
  };
  const startPlan = (): void =>
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: t0.toISOString(),
        batchId: 'b12',
        stepId: 'plan',
        attempt: 1,
      }),
    });

  it('counts a batch that brews, with no pause', () => {
    brewing();
    assert.equal(brewingCount(log.state()), 1);
  });

  it('counts no batch a pause holds before its attempt started, under --all or its order alone', () => {
    brewing();
    accept({ kind: 'pause', order: { issue: 12 }, ...who });
    assert.equal(brewingCount(log.state()), 0);
    accept({ kind: 'continue', order: { issue: 12 }, ...who });
    assert.equal(brewingCount(log.state()), 1);
    accept({ kind: 'pause', ...who });
    assert.equal(brewingCount(log.state()), 0);
  });

  it('counts a paused batch whose attempt runs', () => {
    brewing();
    startPlan();
    accept({ kind: 'pause', order: { issue: 12 }, ...who });
    assert.equal(brewingCount(log.state()), 1);
  });

  it('counts a paused batch whose earlier prove attempt runs after a later one ended (ADR 1192e)', () => {
    const at = t0.toISOString();
    const prove = (attempt: number) => ({ batchId: 'b12', stepId: 'prove', attempt });
    const proof = (attempt: number, proposal: string) => [
      eventBuilders['step.scheduled'](prove(attempt)),
      proofChosenEvent({
        ...prove(attempt),
        proposal,
        source: { batch: '9-1', step: 'plan', attempt: 1 },
      }),
      eventBuilders['step.started']({ ...prove(attempt), at }),
    ];
    const batch = foldedBatch(
      fold([
        eventBuilders['batch.ordered']({ batchId: 'b12', order: { issue: 12 } }),
        recipeChosenBy.label({ batchId: 'b12', recipe: 'pint', reason: 'label' }),
        ...proof(1, 'first-rule'),
        ...proof(2, 'second-rule'),
        eventBuilders['step.finished']({ ...prove(2), at }),
      ]),
      'b12',
    );
    assert.equal(hasRunningAttempt(batch), true);
  });

  it('says on its line that none brews while a pause holds the only batch', () => {
    brewing();
    accept({ kind: 'pause', ...who });
    accept(windDownCommand());
    assert.match(windDownLine(log.state()) ?? '', /^winding down: 0 batches still brewing/);
  });
});

describe('runServe over a batch a pause holds, while the Brewery winds down (ADR 0472)', () => {
  const f = serveFixture();

  it('stops by itself: the batch waits for a person, it does not brew', async () => {
    const log = () => createCommandLog({ store: f.store, recipes: f.setup.recipes });
    assert.equal(log().issue({ kind: 'pause', ...who }, t0).kind, 'accepted');
    let waits = 0;
    const wait = async () => {
      waits++;
      if (waits === 1) assert.equal(log().issue(windDownCommand(), t0).kind, 'accepted');
      if (waits > 80) f.controller.abort();
    };
    const ran = await runServe(f.setup, f.shell({ wait }));
    assert.equal(ran, 0, f.lines.join('\n'));
    assert.equal(f.controller.signal.aborted, false, 'serve stopped itself, not Ctrl+C');
    assert.equal(log().state().batches.get('12-1')?.lane.kind, 'brewing');
    assert.match(f.lines.at(-1) ?? '', /^foedrum serve: .*nothing brews/);
  });
});

describe('runServe over a continued order that waits for a slot, while the Brewery winds down (ADR 0464)', () => {
  const f = serveFixture();

  it('stops by itself: the order does not brew until it has its slot', async () => {
    f.setup = { ...f.setup, intake: { ...f.setup.intake, openOrders: 1 } };
    const log = () => createCommandLog({ store: f.store, recipes: f.setup.recipes });
    const accept = (command: Command): void =>
      assert.equal(log().issue(command, t0).kind, 'accepted', JSON.stringify(command));
    // 12-1 asks a question: it is Stuck, and brews nothing.
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: t0.toISOString(),
        batchId: '12-1',
        stepId: 'brew',
        attempt: 1,
      }),
    });
    accept({
      kind: 'finish',
      batchId: '12-1',
      stepId: 'brew',
      attempt: 1,
      ending: {
        kind: 'needs_input',
        questions: [
          { q: 'Keep it?', options: ['yes', 'no'], recommended: 'yes', whyBlocking: 'It decides' },
        ],
      },
    });
    // 14-1 is Ordered and never routed: it keeps the one slot, and a wind-down counts no such batch.
    accept({ kind: 'order', batchId: '14-1', order: { issue: 14 } });
    // 13-1 was paused, and its continue finds the limit full.
    accept({ kind: 'order', batchId: '13-1', order: { issue: 13 } });
    accept({ kind: 'route', batchId: '13-1', recipe: 'stout', reason: 'label', source: 'label' });
    accept(pauseCommand(13));
    accept(continueCommand(13));
    let waits = 0;
    const wait = async () => {
      waits++;
      if (waits === 1) assert.equal(log().issue(windDownCommand(), t0).kind, 'accepted');
      if (waits > 80) f.controller.abort();
    };
    const ran = await runServe(f.setup, f.shell({ wait }));
    assert.equal(ran, 0, f.lines.join('\n'));
    assert.equal(f.controller.signal.aborted, false, 'serve stopped itself, not Ctrl+C');
    assert.equal(log().state().batches.get('13-1')?.lane.kind, 'brewing');
    assert.equal(log().state().batches.get('14-1')?.lane.kind, 'ordered');
    const started = f.store
      .eventsAfter(0)
      .filter(({ event }) => event.type === 'step.started' && event.batchId === '13-1');
    assert.deepStrictEqual(started, []);
    assert.match(f.lines.at(-1) ?? '', /^foedrum serve: .*nothing brews/);
  });
});
