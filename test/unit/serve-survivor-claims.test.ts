// A survivor claim through `foedrum serve`'s wiring (#1810): the round sent back along Brett's
// survivors names a test file, the engine runs the mutant against it in a scratch tree, and the
// round's step.finished records the answer. The fake test command passes whatever the tree holds
// but a changed `add`, so the named file does not catch the clamp survivor and its finding stays open.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { mutantEdit } from '../helpers/mutant-edit.ts';
import { blockingBrett, brewServed } from '../helpers/serve-brett-batch.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const survivor = mutantEdit({
  line: 2,
  original: 'export const clamp = (n) => (n > 10 ? 10 : n);',
  replacement: 'export const clamp = (n) => (n >= 10 ? 10 : n);',
  description: 'clamp at ten',
});

describe('runServe: a round that answers Brett’s survivor by naming a test file (#1810)', () => {
  let dir: TempDir;
  let store: EventStore;

  beforeEach(() => {
    dir = makeTempDir('serve-survivor-claims');
    const inner = openSqliteEventStore(':memory:');
    store = { ...inner, close: () => {} };
  });
  afterEach(() => dir.remove());

  it('records the engine’s answer on the round’s step.finished, and the attempt fails while the finding stays open', async () => {
    const { events } = await brewServed({ dir, store }, blockingBrett, (ref) => {
      if (ref.stepId === 'brett') {
        return { status: 'done', summary: 'Mutants', mutants: ref.attempt === 1 ? [survivor] : [] };
      }
      const claim = {
        disposition: 'fixed',
        file: 'src/add.mjs',
        line: 2,
        test: 'test/unit/add.test.ts',
      };
      return {
        status: 'done',
        summary: ref.attempt === 1 ? 'Brewed' : 'Answered',
        assumptions: [],
        ...(ref.attempt === 1 ? {} : { dispositions: [claim] }),
      };
    });
    const answered = events.flatMap(({ event }) =>
      event.type === 'step.finished' && event.stepId === 'brew' && event.attempt === 2
        ? [event]
        : [],
    );
    assert.equal(answered.length, 1);
    const [round] = answered;
    assert.deepStrictEqual(round?.survivorAnswers, [
      {
        file: 'src/add.mjs',
        line: 2,
        test: 'test/unit/add.test.ts',
        verdict: {
          kind: 'open',
          why: '"test/unit/add.test.ts" did not kill the mutant: it survived',
        },
      },
    ]);
    assert.equal(round?.outcome.kind, 'failed');
    assert.match(
      round?.outcome.kind === 'failed' ? round.outcome.reason : '',
      /^1 of 1 claimed test files leave their survivor open, the first at src\/add\.mjs:2: /,
    );
    // Brett's own attempt records no answer: only the round that claimed does.
    const brett = events.flatMap(({ event }) =>
      event.type === 'step.finished' && event.stepId === 'brett' ? [event] : [],
    );
    assert.ok(brett.length > 0);
    assert.ok(brett.every((event) => event.survivorAnswers === undefined));
  });
});
