// The runner that names a Taster's findings of the Gauger (ADR 0528) stops the attempt it wraps, so
// the engine's stop of a stalled or abandoned attempt reaches the brewer's process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { markGaugerFindings } from '../../src/checks/kept-findings.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { defaultLimits } from '../helpers/brewing.ts';

describe('markGaugerFindings stops the attempt (ADR 0528)', () => {
  it('stops the attempt on the runner it wraps', () => {
    const stops: string[] = [];
    const inner: BrewerRunner = {
      start: ({ ref }) => ({
        ended: new Promise(() => {}),
        stop: () => {
          stops.push(`${ref.stepId}#${ref.attempt}`);
        },
      }),
      progress: () => undefined,
    };
    const runner = markGaugerFindings({ runner: inner, keptOf: async () => undefined });
    const ref = { batchId: 'b-7', stepId: 'taste', attempt: 3 };
    const running = runner.start({ ref, limits: defaultLimits });
    assert.deepEqual(stops, []);
    running.stop();
    assert.deepEqual(stops, ['taste#3']);
  });
});
