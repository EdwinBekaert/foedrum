import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { historyLinesOf, historyTableOf } from '../../scripts/tasting-compare/escaped.ts';
import { realRecordOf } from '../../scripts/tasting-compare/real.ts';
import { eventBuilders } from '../helpers/events.ts';

describe('the history of a run whose session reported no Claude Code version', () => {
  it('leaves the version empty, in a line the table still reads', () => {
    const finished = eventBuilders['step.finished']({
      stepId: 'correctness',
      outcome: { kind: 'succeeded', output: { findings: [] } },
    });
    const record = realRecordOf([{ event: finished }], () => undefined);
    const lines = historyLinesOf({
      date: '2026-12-26',
      commit: 'c'.repeat(40),
      setup: 'nip',
      keys: {},
      effort: 'shipped',
      records: [{ ...record, setup: 'case-a', run: 1, wallMs: 1000 }],
    });
    assert.deepEqual(
      lines.map((line) => (JSON.parse(line) as { claudeVersion: string }).claudeVersion),
      [''],
    );
    assert.match(historyTableOf(lines.join('\n')), /\| shipped \|/);
  });
});
