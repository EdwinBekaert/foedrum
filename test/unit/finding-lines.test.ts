// The open findings of a findings stop as the terminal's lines say them (ADR 0192, ADR 0469, ADR
// 0491): a finding's text is a model's, so a control character in it (an escape that moves the
// cursor or rewrites a line) never reaches the terminal, in `foedrum stuck`, serve's line or the
// status row. Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findingLines } from '../../src/cli/finding-lines.ts';
import { lastingLines } from '../../src/cli/serve-lines.ts';
import { formatStatus } from '../../src/cli/status.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, OpenFinding } from '../../src/schemas/events.ts';
import { findingsStopEvents, noDeadline } from '../helpers/findings-stop.ts';

const batchId = '100-1';

/** The stop of the helper with `open` as its open findings. */
const stopWith = (...open: OpenFinding[]): Event[] =>
  findingsStopEvents({ batchId }).map((event) =>
    event.type === 'batch.stuck' && event.reason.kind === 'blocked'
      ? { ...event, reason: { ...event.reason, roundsOut: { rounds: 1, open, more: 0 } } }
      : event,
  );

/** The characters of `text` a terminal acts on: C0 and C1 controls other than tab, line feed and carriage return. */
const controls = (text: string): string[] =>
  [...text].filter((char) => {
    const code = char.codePointAt(0) ?? 0;
    return (code < 0x20 && !'\t\n\r'.includes(char)) || (code >= 0x7f && code <= 0x9f);
  });

/** What a person who controls the finding's text writes in it: an erase of the line, a bell, a delete, a C1 control. */
const forged = '\u001b[2Kthe poll\u0007 has no\u007f deadline\u009b31m';

const linesOf = (state: ReturnType<typeof fold>) => {
  const batch = state.batches.get(batchId);
  assert.ok(batch?.lane.kind === 'stuck' && batch.lane.reason.kind === 'blocked');
  const { roundsOut } = batch.lane.reason;
  assert.ok(roundsOut !== undefined);
  return findingLines(state, batch, batch.lane.reason.stepId, roundsOut, true);
};

describe('a control character in a finding of a findings stop (ADR 0491)', () => {
  it('never reaches the lines of `foedrum stuck`, and the words around it stay', () => {
    const lines = linesOf(fold(stopWith({ ...noDeadline, why: forged })));
    assert.deepStrictEqual(controls(lines.join('\n')), []);
    assert.match(lines.join('\n'), /the poll.*has no.*deadline/);
  });

  it("never reaches a finding's file", () => {
    const lines = linesOf(fold(stopWith({ ...noDeadline, file: 'src/a\u001b[31m.ts' })));
    assert.deepStrictEqual(controls(lines.join('\n')), []);
    assert.match(lines.join('\n'), /major in src\/a.*\.ts:3/);
  });

  it('never reaches the status row, and the words around it stay', () => {
    const text = formatStatus(fold(stopWith({ ...noDeadline, why: forged })));
    assert.deepStrictEqual(controls(text), []);
    assert.match(text, /open findings: 1\. major in src\/a\.ts:3: .*the poll.*has no.*deadline/);
  });

  it("never reaches serve's line, and the words around it stay", () => {
    const events = stopWith({ ...noDeadline, why: forged });
    const lines = lastingLines(fold(events.slice(0, -1)), fold(events));
    assert.equal(lines.length, 1, JSON.stringify(lines));
    assert.deepStrictEqual(controls(lines.join('\n')), []);
    assert.match(lines.join('\n'), /the poll.*has no.*deadline/);
  });
});

describe('the whitespace of a finding of a findings stop (regression test)', () => {
  it('is one space on its line, as a line break and a tab are', () => {
    const lines = linesOf(fold(stopWith({ ...noDeadline, why: 'the poll\n\thas   no deadline' })));
    assert.deepStrictEqual(lines, ['1. major in src/a.ts:3: the poll has no deadline']);
  });
});
