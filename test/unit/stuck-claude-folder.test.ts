// `foedrum stuck` on a findings stop whose findings are all under `.claude/` (ADR 1266): it heads
// them as left for a person and gives no advice to step back, since no brewer can change those files.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { numberedFindings } from '../../src/cli/finding-lines.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { STEP_BACK } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import {
  accepted,
  onCode,
  stopWithOpenFindings,
  withoutGauger,
} from '../helpers/gauger-answer-stop.ts';

const tip = 'c'.repeat(40);
const onClaude = {
  file: '.claude/rules/demo.md',
  line: 11,
  severity: 'minor',
  why: 'the page still names four Tasters',
  introduced: true,
  confidence: 0.9,
} as const;

const tasting: Event[] = [
  ...findingsStopEvents().slice(0, 2),
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, tip),
  succeededAttempt('implement', 1, tip),
  scheduledAttempt('taste', 1),
  startedAttempt('taste', 1, tip),
];
const asked: Ending = {
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'The Taster asks for changes',
  findings: [{ ...onClaude }],
};

const stoppedEvents = (): Event[] => [
  ...tasting,
  ...accepted(tasting, { kind: 'finish', ...roundRef('taste', 1), ending: asked }, withoutGauger),
];

describe('foedrum stuck on findings that are all under .claude/ (ADR 1266)', () => {
  it('offers only ignore for them, never fix (#1756)', () => {
    const text = formatStuck(fold(stoppedEvents()));
    assert.match(text, /foedrum answer \S+ ignore <numbers>/);
    assert.doesNotMatch(text, /fix <numbers>|fix all/);
  });

  it('writes the answer line of the terminal with ignore alone (#1756)', () => {
    const state = fold(stoppedEvents());
    const batch = state.batches.get('b1');
    assert.ok(batch !== undefined);
    const lines = numberedFindings(state, batch);
    const answer = lines.find((line) => line.startsWith('answer: ')) ?? '';
    assert.match(answer, /foedrum answer \S+ ignore <numbers>/, lines.join('\n'));
    assert.doesNotMatch(answer, /\bfix\b/, answer);
  });

  it('still writes fix and ignore for a stop with a finding about code too: regression test', () => {
    const state = fold(stopWithOpenFindings({ open: [onClaude, onCode] }));
    const batch = state.batches.get('b1');
    assert.ok(batch !== undefined);
    const answer = numberedFindings(state, batch).find((line) => line.startsWith('answer: ')) ?? '';
    assert.match(answer, /foedrum answer \S+ fix <numbers> ignore <numbers>/, answer);
  });

  it('heads them as left for a person, with no count of rounds and no advice to step back', () => {
    const events = stoppedEvents();
    const text = formatStuck(fold(events));
    assert.match(text, /^ {2}Left for a person: no brewer can change a file under \.claude\/:$/m);
    assert.match(text, /\.claude\/rules\/demo\.md:11/);
    assert.doesNotMatch(text, /still open after/i);
    assert.equal(text.includes(STEP_BACK), false);
  });
});
