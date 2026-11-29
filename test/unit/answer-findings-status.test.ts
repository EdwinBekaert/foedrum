// What `foedrum status` says of a batch at a findings stop (ADR 0469): its open findings, numbered
// at their file and line with why, and the line to type. Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStatus } from '../../src/cli/status.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const batchId = '100-1';

describe('foedrum status at a findings stop (ADR 0469)', () => {
  it('numbers the open findings and says the line to type', () => {
    const text = formatStatus(fold(findingsStopEvents({ batchId })));
    assert.match(
      text,
      /open findings: 1\. major in src\/a\.ts:3: the poll has no deadline; 2\. minor in src\/b\.ts:9: the helper has a long name; answer: foedrum answer 100 fix <numbers> ignore <numbers>/,
    );
  });

  it('numbers nothing for a stop that offers no answer', () => {
    const events: Event[] = findingsStopEvents({ batchId }).map((event) =>
      event.type === 'batch.stuck'
        ? { ...event, options: event.options.filter((option) => option !== 'answer') }
        : event,
    );
    const text = formatStatus(fold(events));
    assert.ok(text.includes('blocked at taste (findings)'), text);
    assert.ok(!text.includes('open findings'), text);
    assert.ok(!text.includes('foedrum answer'), text);
  });
});
