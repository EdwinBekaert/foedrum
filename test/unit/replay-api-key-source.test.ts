// `foedrum replay` shows no login beside a finished attempt: the report holds claude's version and
// model only, since the login its init named is not recorded (ADR 1671a, amending ADR 1637).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatReplay } from '../../src/cli/replay.ts';
import { fold } from '../../src/engine/fold.ts';
import { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const deadlineAt = '2026-11-03T12:20:00.000Z';
const at = (attempt: number) => ({ batchId: '1-1', stepId: 'plan', attempt });

/** What claude's init reported of an attempt: its model, or nothing when it ended before the init. */
type Reported = string | undefined;

/** `foedrum replay` of a batch whose plan step ran once per entry of `reported`. */
const replayOf = (...reported: Reported[]): string => {
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: deadlineAt }),
    ...reported.flatMap((model, index): Event[] => [
      eventBuilders['step.scheduled']({ ...at(index + 1), deadlineAt }),
      eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...at(index + 1) }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...at(index + 1),
        outcome: { kind: 'succeeded', output: null },
        ...(model === undefined ? {} : { claude: { version: '2.1.301', model } }),
      }),
    ]),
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

describe('foedrum replay, a finished attempt and its claude report (ADR 1671a)', () => {
  it('shows no login beside the attempt it ran', () => {
    assert.match(stepLine(replayOf('claude-haiku-5-5')), /^ {4}plan {2,}#1 finished: succeeded$/);
  });

  it('shows no login for any attempt of a step, each ending at its outcome', () => {
    const line = stepLine(replayOf('claude-haiku-5-5', 'claude-sonnet-5-5'));
    assert.match(line, /^ {4}plan {2,}#1 finished: succeeded; #2 finished: succeeded$/);
  });

  it('shows an attempt that ended before claude’s init as it did: regression test', () => {
    assert.match(stepLine(replayOf(undefined)), /^ {4}plan {2,}#1 finished: succeeded$/);
  });
});
