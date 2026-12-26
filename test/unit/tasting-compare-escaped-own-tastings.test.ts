import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, it } from 'node:test';
import type { RunRecord } from '../../scripts/tasting-compare/core.ts';
import * as escaped from '../../scripts/tasting-compare/escaped.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';
import { BRIEF, KEYS, ROUTE, run } from '../helpers/text-comparison.ts';

const { historyLinesOf, historyPathOf } = escaped;

/** A run of the case `stale-list` alone, from a folder that may hold more. */
const input = {
  date: '2026-12-26',
  commit: 'c'.repeat(40),
  setup: 'nip',
  keys: { 'stale-list': KEYS['stale-list'] },
  effort: 'larger',
};

/** A tasting of a case the run did not choose, on another model and Claude Code version. */
const notChosen = (number: number): RunRecord<string> => {
  const record = run('answer-refusal', number, []);
  return {
    ...record,
    attempts: record.attempts.map((attempt) => ({
      ...attempt,
      models: ['claude-sonnet-5-6'],
      claudeVersion: '2.1.356',
    })),
  };
};

describe('historyLinesOf over a folder that holds tastings of another choice of cases', () => {
  it('takes the model, version, tokens and time from its own tastings alone', () => {
    const lines = historyLinesOf({
      ...input,
      records: [notChosen(1), run('stale-list', 1, [ROUTE])],
    });
    const { model, claudeVersion, tokens, wallMs } = JSON.parse(lines[0] ?? '{}');
    assert.deepEqual(
      { model, claudeVersion, tokens, wallMs },
      { model: 'claude-opus-5-5', claudeVersion: '', tokens: 1420, wallMs: 60_000 },
    );
  });

  it('writes no line for a run number that only another tasting has', () => {
    const lines = historyLinesOf({
      ...input,
      records: [notChosen(2), run('stale-list', 1, [ROUTE])],
    });
    assert.deepEqual(
      lines.map((line) => JSON.parse(line).run),
      [1],
    );
  });
});

describe('tableWithHistory', () => {
  it("appends a dry run's lines to its own file and returns the table of that file", () => {
    const tmp = makeTempDir('tasting-compare-escaped-own');
    try {
      const lineOf = (record: RunRecord<string>) => historyLinesOf({ ...input, records: [record] });
      for (const [dryRun, number] of [
        [true, 1],
        [false, 3],
      ] as const) {
        const file = historyPathOf(tmp.path, dryRun);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `${lineOf(run('stale-list', number, []))[0]}\n`);
      }

      const table = escaped.tableWithHistory(
        tmp.path,
        true,
        lineOf(run('stale-list', 2, [ROUTE, BRIEF])),
      );

      assert.deepEqual(table.trimEnd().split('\n').slice(2), [
        '| claude-opus-5-5 | larger | 0, 2 of 2 | 0 | 1,420 | 60 s |',
      ]);
    } finally {
      tmp.remove();
    }
  });
});
