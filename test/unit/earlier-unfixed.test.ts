// A fix round of the nip step reads the findings its earlier round left unfixed beside the
// sections, so that it returns the list for the whole change and the pull request keeps it (#1877).
// Plain events folded, no process (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { earlierSectionsInput } from '../../src/engine/earlier-sections.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const deadlineAt = '2026-12-16T13:00:00.000Z';

const wait = {
  file: 'src/wait.ts',
  line: 12,
  severity: 'major',
  finding: 'the wait has no deadline',
  why: 'the order sets none',
};
const name = { severity: 'minor', finding: 'the name reads oddly', why: 'the page uses it' };

/** Attempt `attempt` of the nip step, done with `fields` in its out doc. */
const nipped = (attempt: number, fields: Record<string, unknown>): Event[] => {
  const ref = { batchId: '30-1', stepId: 'nip', attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({ at: '2026-12-16T12:00:00.000Z', ...ref }),
    eventBuilders['step.finished']({
      at: '2026-12-16T12:30:00.000Z',
      ...ref,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: `Nipped ${attempt}`, assumptions: [], ...fields },
      },
    }),
  ];
};

const inputOf = (attempt: number, ...rounds: Record<string, unknown>[]) => {
  const state = fold([
    eventBuilders['batch.ordered']({ batchId: '30-1', order: { issue: 30 }, routeBy: deadlineAt }),
    ...rounds.flatMap((fields, at) => nipped(at + 1, fields)),
  ]);
  const batch = state.batches.get('30-1') ?? assert.fail('no batch 30-1');
  return earlierSectionsInput(batch, 'nip', attempt);
};

describe("a nip fix round's earlier input holds the findings the round before left unfixed (#1877)", () => {
  it('lists each with its place, severity, text and why, after the sections', () => {
    const input = inputOf(2, { howItWorks: 'It touches the wait.', unfixed: [wait, name] });
    const text = input?.text ?? '';
    assert.match(text, /^## Findings not fixed$/m);
    assert.ok(text.indexOf('## How it works') < text.indexOf('## Findings not fixed'), text);
    for (const part of [
      'src/wait.ts:12',
      '(major)',
      'the wait has no deadline',
      'the order sets none',
      '(minor)',
      'the name reads oddly',
      'the page uses it',
    ]) {
      assert.ok(text.includes(part), `no "${part}" in:\n${text}`);
    }
  });

  it('writes each finding as one line: place, severity, the finding, then "Not fixed:" and its why', () => {
    const input = inputOf(2, { unfixed: [wait, name] });
    const lines = (input?.text ?? '').split('\n').filter((line) => line.startsWith('- '));
    assert.deepEqual(lines, [
      '- src/wait.ts:12 (major): the wait has no deadline Not fixed: the order sets none',
      '- the change as a whole (minor): the name reads oddly Not fixed: the page uses it',
    ]);
  });

  it('gives the list of an attempt that wrote no sections, with that attempt', () => {
    const input = inputOf(3, { howItWorks: 'First.' }, { unfixed: [wait] });
    assert.equal(input?.attempt, 2);
    assert.match(input?.text ?? '', /the wait has no deadline/);
  });

  it('gives only the list of the round just before, which held the whole change, not an earlier one', () => {
    const input = inputOf(
      3,
      { howItWorks: 'First.', unfixed: [wait] },
      { howItWorks: 'Second.', unfixed: [name] },
    );
    assert.match(input?.text ?? '', /the name reads oddly/);
    assert.doesNotMatch(input?.text ?? '', /the wait has no deadline/);
  });

  it('gives no list once the round just before fixed what an earlier one left', () => {
    const input = inputOf(3, { howItWorks: 'First.', unfixed: [wait] }, { howItWorks: 'Second.' });
    assert.match(input?.text ?? '', /Second\./);
    assert.doesNotMatch(input?.text ?? '', /Findings not fixed|the wait has no deadline/);
  });

  it('reads past an attempt that failed and one that came after the one asking', () => {
    const ref = { batchId: '30-1', stepId: 'nip', attempt: 2 };
    const failed = [
      eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
      eventBuilders['step.started']({ at: '2026-12-16T12:00:00.000Z', ...ref }),
      eventBuilders['step.finished']({
        at: '2026-12-16T12:30:00.000Z',
        ...ref,
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      }),
    ];
    const state = fold([
      eventBuilders['batch.ordered']({
        batchId: '30-1',
        order: { issue: 30 },
        routeBy: deadlineAt,
      }),
      ...nipped(1, { unfixed: [wait] }),
      ...failed,
      ...nipped(3, { unfixed: [name] }),
    ]);
    const batch = state.batches.get('30-1') ?? assert.fail('no batch 30-1');
    const input = earlierSectionsInput(batch, 'nip', 3);
    assert.equal(input?.attempt, 1);
    assert.match(input?.text ?? '', /the wait has no deadline/);
    assert.doesNotMatch(input?.text ?? '', /the name reads oddly/);
  });

  it('gives no input when the round before wrote no sections and left nothing', () => {
    assert.equal(inputOf(2, {}), undefined);
  });
});
