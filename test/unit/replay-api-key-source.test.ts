// `foedrum replay` shows, beside each finished attempt in its steps, the login source claude's init
// named (`apiKeySource`): the one place a person can tell which login a run used (#1637).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatReplay } from '../../src/cli/replay.ts';
import { fold } from '../../src/engine/fold.ts';
import { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const deadlineAt = '2026-11-03T12:20:00.000Z';
const at = (attempt: number) => ({ batchId: '1-1', stepId: 'plan', attempt });

/** What claude's init reported of an attempt: its source, or nothing when it ended before the init. */
type Reported = string | undefined;

/** `foedrum replay` of a batch whose plan step ran once per entry of `reported`. */
const replayOf = (...reported: Reported[]): string => {
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: deadlineAt }),
    ...reported.flatMap((apiKeySource, index): Event[] => [
      eventBuilders['step.scheduled']({ ...at(index + 1), deadlineAt }),
      eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...at(index + 1) }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...at(index + 1),
        outcome: { kind: 'succeeded', output: null },
        ...(apiKeySource === undefined
          ? {}
          : { claude: { version: '2.1.301', model: 'claude-haiku-5-5', apiKeySource } }),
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

/** The lines a reader sees: every line break of Unicode, not only the line feed. */
const linesOf = (text: string): string[] =>
  text
    .replaceAll(String.fromCodePoint(0x2028), '\n')
    .replaceAll(String.fromCodePoint(0x2029), '\n')
    .split(/\r\n|\n|\r/);

describe('foedrum replay, the login source of a finished attempt (#1637)', () => {
  it('shows the source claude named beside the attempt it ran', () => {
    assert.match(stepLine(replayOf('apiKeyHelper')), /#1 finished: succeeded.*apiKeyHelper/);
  });

  it('shows the source of each attempt of a step, in the order they ran', () => {
    const line = stepLine(replayOf('/login managed key', 'apiKeyHelper'));
    assert.match(
      line,
      /#1 finished: succeeded[^;]*\/login managed key; #2 finished: succeeded[^;]*apiKeyHelper$/,
    );
  });

  it('shows the source the subscription logs in with, none, as it is', () => {
    assert.match(stepLine(replayOf('none')), /#1 finished: succeeded.*\bnone\b/);
  });

  it('names no source for an attempt that ended before claude’s init: regression test', () => {
    assert.match(stepLine(replayOf(undefined)), /^ {4}plan {2,}#1 finished: succeeded$/);
  });

  // The source is claude's own text, which a person or a script reads line by line.
  for (const [name, lineBreak] of [
    ['a line feed', '\n'],
    ['a carriage return', '\r'],
    ['U+2028', String.fromCodePoint(0x2028)],
    ['U+2029', String.fromCodePoint(0x2029)],
  ] as const) {
    it(`keeps a source holding ${name} on the attempt's line, so it forges no line of its own`, () => {
      const replay = replayOf(`none${lineBreak}    FORGED  #9 finished: succeeded`);
      assert.match(stepLine(replay), /#1 finished: succeeded.*\bnone\b.*FORGED/);
      const lines = linesOf(replay);
      const steps = lines.slice(lines.indexOf('  steps') + 1);
      assert.deepEqual(
        steps.filter((line) => line.trimStart().startsWith('FORGED')),
        [],
      );
    });
  }
});
