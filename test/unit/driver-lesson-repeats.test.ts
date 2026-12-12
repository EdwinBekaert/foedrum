// A driver's repeat setting reaches the list it asks once its proofs ended (ADR 1192h): the proof
// the driver ran marks its rule, and a single run is said to be luck at a setting of 1.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { handDrivenRun } from '../helpers/hand-driven.ts';
import { CROP, proofRecipes, ruleQuestion, sourceEvents } from '../helpers/proof-store.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');

describe('openDriver: the repeat setting of the list asked once its proofs ended (ADR 1192h)', () => {
  let run: Awaited<ReturnType<typeof handDrivenRun>> | undefined;
  afterEach(() => run?.close());

  it('marks the rule by the proof the driver ran, and says a single run may be luck', async () => {
    run = await handDrivenRun({ t0, recipes: proofRecipes(), driver: { lessonRepeats: 1 } });
    run.store.withTransaction((tx) => {
      for (const event of sourceEvents()) tx.append(event);
    });
    run.accept({ kind: 'order', batchId: CROP.batchId, order: { issue: 12 } });
    run.accept({
      kind: 'route',
      batchId: CROP.batchId,
      recipe: 'pale',
      reason: 'label',
      source: 'label',
    });
    await run.tick();
    run.endSome(
      ({ stepId }) => stepId === 'crop',
      () => ({ kind: 'needs_input', questions: [ruleQuestion()] }),
    );
    await run.tick();
    await run.tick();
    run.endSome(({ stepId }) => stepId === 'prove');
    await run.tick();
    const [stuck] = run.store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(stuck));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    const [question] = stuck.reason.questions;
    assert.match(question?.options[0] ?? '', /proof: mistake gone/);
    assert.match(question?.whyBlocking ?? '', /luck/);
  });
});
