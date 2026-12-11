// The status comment of a batch Stuck on findings that are all under `.claude/` (ADR 1266): they are
// left for a person, and no step-back advice follows, since no brewer can change those files.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Batch } from '../../src/engine/fold.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { StuckReason } from '../../src/schemas/events.ts';

const at = '2026-10-18T09:00:00.000Z';
const onClaude = {
  file: '.claude/rules/demo.md',
  line: 11,
  severity: 'minor',
  why: 'the page still names four Tasters',
  introduced: true,
  confidence: 0.9,
} as const;
const onCode = { ...onClaude, file: 'src/poll.ts', line: 3, why: 'the poll has no deadline' };

const stopped = (open: readonly (typeof onClaude | typeof onCode)[], more = 0): Batch => {
  const reason: StuckReason = {
    kind: 'blocked',
    stepId: 'taste',
    blockerKind: 'findings',
    summary: 'the Taster asks for changes',
    roundsOut: { rounds: 2, open: open.map((finding) => ({ ...finding })), more },
  };
  return {
    id: '7-1',
    issue: 7,
    recipe: { name: 'nip', reason: 'label', source: 'label' },
    lane: { kind: 'stuck', reason, options: ['answer', 'skip'], remindAt: at },
    steps: new Map(),
    rewinds: [],
  };
};
const rendered = (batch: Batch): string => renderStatus(batch, ['brew', 'taste']);

describe('the findings of a stop that are all under .claude/ (ADR 1266)', () => {
  it('are headed as left for a person, numbered, with no advice to step back', () => {
    const text = rendered(stopped([onClaude]));
    assert.match(text, /^Left for a person: no brewer can change a file under \.claude\/:$/m);
    assert.match(
      text,
      /^1\. `taste`: minor in \.claude\/rules\/demo\.md:11: the page still names/m,
    );
    assert.doesNotMatch(text, /Still open after|Another round is unlikely to help/);
  });

  const nextOf = (text: string): string =>
    text.split('\n').find((line) => line.startsWith('Next:')) ?? '';

  it('offer only ignore on the Next line, since no brewer can fix them (#1756)', () => {
    const text = rendered(stopped([onClaude]));
    const next = nextOf(text);
    assert.match(next, /foedrum answer \S+ ignore <numbers>/, next);
    assert.doesNotMatch(next, /\bfix\b/, next);
  });

  it('offer only ignore in the options list either (#1756)', () => {
    const text = rendered(stopped([onClaude]));
    assert.match(text, /foedrum answer \S+ ignore <numbers>/);
    assert.doesNotMatch(text, /fix <numbers>|fix all/);
  });

  it('keep fix and ignore on the Next line of a stop that lists a finding elsewhere too: regression test', () => {
    const next = nextOf(rendered(stopped([onClaude, onCode])));
    assert.match(next, /foedrum answer \S+ fix <numbers> ignore <numbers>/, next);
  });

  it('keep fix and ignore on the Next line of a stop with no finding under .claude/: regression test', () => {
    const next = nextOf(rendered(stopped([onCode])));
    assert.match(next, /foedrum answer \S+ fix <numbers> ignore <numbers>/, next);
  });

  it('keep the heading of a stop that ran out of rounds when one finding is elsewhere: regression test', () => {
    const text = rendered(stopped([onClaude, onCode]));
    assert.match(text, /^Still open after 2 rounds:$/m);
    assert.match(text, /Another round is unlikely to help/);
    assert.doesNotMatch(text, /Left for a person/);
  });

  it('keep it when more findings are open than the stop lists: regression test', () => {
    const text = rendered(stopped([onClaude], 3));
    assert.match(text, /^Still open after 2 rounds:$/m);
    assert.doesNotMatch(text, /Left for a person/);
  });

  it('keep it when the stop lists none: regression test', () => {
    const text = rendered(stopped([]));
    assert.match(text, /^Still open after 2 rounds: no finding was recorded\.$/m);
    assert.doesNotMatch(text, /Left for a person/);
  });
});
