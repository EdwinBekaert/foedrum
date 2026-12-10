// `foedrum replay` shows no login part for a finished attempt, whether or not its claude report
// holds a source (ADR 1671a, which amends ADR 1637 and ADR 1657).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatReplay } from '../../src/cli/replay.ts';
import { fold } from '../../src/engine/fold.ts';
import { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const deadlineAt = '2026-11-03T12:20:00.000Z';
const at = { batchId: '1-1', stepId: 'plan', attempt: 1 };

/** `foedrum replay` of a batch whose plan step ran once, with this claude report. */
const replayOf = (claude: { version: string; model: string; apiKeySource?: string }): string => {
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: deadlineAt }),
    eventBuilders['step.scheduled']({ ...at, deadlineAt }),
    eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...at }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...at,
      outcome: { kind: 'succeeded', output: null },
      claude,
    }),
  ].map((event) => Event.parse(event));
  const batch = fold(events).batches.get('1-1');
  assert.ok(batch);
  return formatReplay(
    batch,
    events.map((event, i) => ({ id: i + 1, event })),
  );
};

/** The line of the plan step in the steps section. */
const stepLine = (replay: string): string =>
  replay.split('\n').find((line) => /^ {4}plan {2,}#1 /.test(line)) ?? '';

describe('foedrum replay, a finished attempt whose claude report holds no login (ADR 1671a)', () => {
  it('ends the attempt’s line at its outcome, with no "login not recorded"', () => {
    const line = stepLine(replayOf({ version: '2.1.301', model: 'claude-haiku-5-5' }));
    assert.match(line, /^ {4}plan {2,}#1 finished: succeeded$/);
  });
});
