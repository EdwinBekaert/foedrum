// The repeat setting the driver wiring gives its driver (ADR 1192h): a prove attempt the driver ends
// unrun asks the list its rule was proved for, marked by the setup's `lessonRepeats`. Called on
// serve's fixture through wireDriver; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import {
  CROP,
  cropEvents,
  proofRecipes,
  ruleQuestion,
  sourceEvents,
} from '../helpers/proof-store.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('wireDriver: the repeat setting of the list asked once its proofs ended (ADR 1192h)', () => {
  const f = serveFixture();

  it("marks the list by the setup's lessonRepeats, and says a single run may be luck at 1", async () => {
    const recipes = proofRecipes();
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of [...sourceEvents(), ...cropEvents()]) tx.append(event);
    });
    // The crop's end schedules the one proof of its rule, which the driver starts.
    createCommandLog({ store, recipes }).issue(
      { kind: 'finish', ...CROP, ending: { kind: 'needs_input', questions: [ruleQuestion()] } },
      t0,
    );
    const { driver } = await wireDriver(
      { ...f.setup, recipes, lessonRepeats: 1 },
      f.shell({ openStore: () => store }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    await driver.tick();
    const [stuck] = store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(stuck));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    const [question] = stuck.reason.questions;
    assert.match(question?.options[0] ?? '', /proof: "/);
    assert.match(question?.whyBlocking ?? '', /luck/);
  });
});
