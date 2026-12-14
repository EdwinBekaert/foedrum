// What the code round reads of a Taster's findings that the Gauger already answered (ADR 0528): the
// findings that name tests the guard keeps from it are the Gauger's, so it leaves them as they are.
// The Gauger's own round reads them as its own, which guard-refusal.test.ts covers.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { roundRef, scheduledAttempt, startedAttempt } from '../helpers/commit-round-events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const TIP = 'c'.repeat(40);
const found = (file: string, line: number) => ({
  file,
  line,
  severity: 'major' as const,
  why: `the check at ${file} cannot fail`,
  introduced: true,
  confidence: 0.9,
});

/** The route input of the code round that follows a Taster whose end named `ofGauger`. */
const routeOfCode = (ofGauger: readonly number[], guarded: boolean) => {
  const events: Event[] = [
    ...findingsStopEvents().slice(0, 2),
    scheduledAttempt('taste', 1),
    startedAttempt('taste', 1, TIP),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...roundRef('taste', 1),
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): Changes asked for',
      },
      findings: {
        kept: [found('src/add.mjs', 7), found('test/add.test.mjs', 2)],
        more: 0,
        ...(ofGauger.length === 0 ? {} : { ofGauger: [...ofGauger] }),
      },
    }),
    scheduledAttempt('implement', 2, { from: 'taste', why: 'findings' }),
  ];
  const batch = fold(events).batches.get('b1');
  assert.ok(batch !== undefined);
  return routeOf(
    batch,
    roundRef('implement', 2),
    () => undefined,
    () => undefined,
    () => undefined,
    guarded,
  );
};

describe('the route input of the code round a Taster’s findings sent back after the Gauger (ADR 0528)', () => {
  it('names the findings the Gauger answered, and says to leave them as they are', () => {
    assert.equal(
      routeOfCode([1], true)?.text,
      [
        'Step taste ended: blocked (findings): Changes asked for',
        [
          'Of its findings, these name tests the guard keeps from you, which the Gauger has answered, so leave them as they are:',
          '- major in test/add.test.mjs:2: the check at test/add.test.mjs cannot fail',
        ].join('\n'),
      ].join('\n\n'),
    );
  });

  it('does not tell a brewer without the guard that they are the Gauger’s: regression test', () => {
    const text = routeOfCode([1], false)?.text ?? '';
    assert.match(text, /so they are yours/);
    assert.doesNotMatch(text, /the Gauger has answered/);
  });

  it('names none when the end named no finding of the Gauger: regression test', () => {
    assert.equal(
      routeOfCode([], true)?.text,
      'Step taste ended: blocked (findings): Changes asked for',
    );
  });
});
