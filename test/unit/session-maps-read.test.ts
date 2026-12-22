// The base commits a resumed session is held to are those its own first attempt recorded, never
// another session's; without any recorded, its curations read the base.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { mapsReadIn } from '../../src/engine/session-resume.ts';
import type { Event } from '../../src/schemas/events.ts';
import { cropRef, cropResumed } from '../helpers/cropper-clones.ts';
import { attemptReadEvent } from '../helpers/events.ts';

const at = '2026-10-15T12:00:00.000Z';
const sessionId = ['00000000', '0000', '4000', '8000', '000000000003'].join('-');
const maps = [{ repo: 'acme/api', commit: 'a'.repeat(40) }];

/** The events of `cropResumed`, its first attempt having recorded `read` before it ended. */
const resumedAfter = (read?: Event): Event[] => {
  const events = cropResumed();
  const ended = events.findIndex(({ type }) => type === 'step.finished');
  return read === undefined ? events : events.toSpliced(ended, 0, read);
};

const stepOf = (events: Event[]) => {
  const step = fold(events).batches.get(cropRef.batchId)?.steps.get(cropRef.stepId);
  assert.ok(step);
  return step;
};

describe('the map commits a session read', () => {
  it("are those its first attempt recorded, which a resumed attempt's lacks", () => {
    const step = stepOf(resumedAfter(attemptReadEvent({ ...cropRef, at, maps })));
    assert.deepEqual(mapsReadIn(step, sessionId), maps);
  });

  it('are none for another session', () => {
    const step = stepOf(resumedAfter(attemptReadEvent({ ...cropRef, at, maps })));
    assert.equal(mapsReadIn(step, 'another'), undefined);
  });

  it('are none when no attempt of the session recorded any', () => {
    assert.equal(mapsReadIn(stepOf(resumedAfter()), sessionId), undefined);
  });
});
