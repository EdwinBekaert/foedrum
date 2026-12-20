// tasting-score's confidence spread (#817): the planted hits of a seeded comparison and the
// scorer's real and noise findings of a real one, as the table after the scored table.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { RunRecord, TasterAttempt } from '../../scripts/tasting-compare/core.ts';
import {
  blinded,
  codeOf,
  type TastedRecord,
  type TasterSettings,
} from '../../scripts/tasting-compare/real.ts';
import {
  markedConfidences,
  type ScoreFiles,
  scoreRun,
} from '../../scripts/tasting-compare/score.ts';

const SEED = 'a seed';
const USAGE = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };

const KEY = [
  '| Id | Order | What a Taster must name | Place at the brewed head |',
  '|---|---|---|---|',
  '| D1 | #855 | A synthetic stale page | `docs/a.md:3` |',
].join('\n');

const SEEDED_KEY = JSON.stringify({
  defects: [
    {
      id: 'logic',
      lens: 'diff/correctness',
      file: 'src/a.ts',
      lines: [[3, 4]],
      what: 'a wrong condition',
      severity: 'minor',
    },
  ],
});

const TASTER: TasterSettings = {
  brewer: 'taster',
  model: 'claude-opus-5-5',
  effort: 'full',
  lenses: 'together',
  rules: 'bare',
};
const SETUP = `855-taster-${TASTER.model}-${TASTER.effort}-${TASTER.lenses}-${TASTER.rules}`;

const found = (line: number, why: string, confidence: number) => ({
  file: 'src/a.ts',
  line,
  severity: 'major' as const,
  why,
  introduced: true,
  confidence,
});

const attemptOf = (
  stepId: string,
  lenses: string[],
  findings: TasterAttempt['findings'],
): TasterAttempt => ({
  stepId,
  lenses,
  failure: undefined,
  findings,
  usage: USAGE,
  turns: 1,
  durationMs: 1,
  models: ['claude-opus-5-5'],
});

const real = [
  {
    setup: SETUP,
    run: 1,
    ended: 'on_tap',
    wallMs: 1,
    attempts: [
      attemptOf(
        'together',
        ['diff/together'],
        [found(1, 'a real defect', 0.6), found(2, 'a nitpick', 0.2)],
      ),
    ],
    taster: TASTER,
  },
] as TastedRecord[];

/** What the blinded list shows a finding as, after its bullet. */
const shown = (why: string): string => {
  const line = (blinded(real, SEED).lists['855'] ?? '')
    .split('\n')
    .find((each) => each.startsWith('- ') && each.includes(why));
  assert.ok(line !== undefined, why);
  return line.slice(2);
};

const marksOf = (code: string, outside: { finding: string; verdict: 'true' | 'false' }[]) =>
  JSON.stringify({ runs: [{ order: 855, code, caught: [], outside }] });

const CODE = codeOf(SEED, SETUP, 1);
const MARKS = marksOf(CODE, [
  { finding: shown('a real defect'), verdict: 'true' },
  { finding: shown('a nitpick'), verdict: 'false' },
]);

const seededRun = (ended: string): RunRecord => ({
  setup: 'together-nip',
  run: 1,
  ended,
  wallMs: 1,
  attempts: [
    attemptOf(
      'taste',
      ['diff/correctness', 'diff/acceptance'],
      [found(3, 'the planted one', 0.9), found(50, 'elsewhere', 0.4)],
    ),
  ],
});
const jsonl = (records: readonly object[]): string =>
  `${records.map((each) => JSON.stringify(each)).join('\n')}\n`;

const TEXTS: Record<string, string> = {
  'key.md': KEY,
  [join('cmp', 'codes.md')]: blinded(real, SEED).codes,
  [join('cmp', 'seed.txt')]: SEED,
  'marks.json': MARKS,
  'real.jsonl': jsonl(real),
  'seeded.jsonl': jsonl([seededRun('on_tap')]),
  'seeded-key.json': SEEDED_KEY,
};
const GIVEN = { folder: 'cmp', key: 'key.md', marks: 'marks.json' };
const MEASURED = {
  records: 'real.jsonl',
  seeded: 'seeded.jsonl',
  'seeded-key': 'seeded-key.json',
} as const;

const filesOf = (texts: Record<string, string>) => {
  const written = new Map<string, string>();
  const files: ScoreFiles = {
    read: (path) => {
      const text = texts[path];
      if (text === undefined) throw new Error(`ENOENT: no such file, open '${path}'`);
      return text;
    },
    write: (path, text) => {
      written.set(path, text);
    },
  };
  return { files, written };
};

describe("tasting-score's confidence spread (#817)", () => {
  it('with the records of both comparisons, writes the spread of planted hits, real others and noise after the table', () => {
    const { files, written } = filesOf(TEXTS);
    const plain = scoreRun(GIVEN, files);
    assert.ok(plain.kind === 'scored');
    const result = scoreRun({ ...GIVEN, ...MEASURED }, files);
    assert.ok(result.kind === 'scored');
    assert.ok(result.table.startsWith(plain.table));
    assert.deepEqual(
      result.table
        .slice(plain.table.length)
        .split('\n')
        .filter((line) => /^\| (planted found|real other|noise) /.test(line)),
      [
        '| planted found | 1 | 0.90 | 0.90 | 0.90 |',
        '| real other | 1 | 0.60 | 0.60 | 0.60 |',
        '| noise | 1 | 0.20 | 0.20 | 0.20 |',
      ],
    );
    assert.equal(written.get(join('cmp', 'scored.md')), result.table);
  });

  it('writes no spread without the three options', () => {
    const { files } = filesOf(TEXTS);
    const result = scoreRun(GIVEN, files);
    assert.ok(result.kind === 'scored');
    assert.doesNotMatch(result.table, /planted found/);
  });

  it('leaves a seeded run that did not end on tap out of the planted hits', () => {
    const { files } = filesOf({
      ...TEXTS,
      'seeded.jsonl': jsonl([seededRun('on_tap'), { ...seededRun('stuck: blocked'), run: 2 }]),
    });
    const result = scoreRun({ ...GIVEN, ...MEASURED }, files);
    assert.ok(result.kind === 'scored');
    assert.match(result.table, /^\| planted found \| 1 \| /m);
  });

  for (const left of ['records', 'seeded', 'seeded-key'] as const) {
    it(`a run with the other two but without --${left} is refused`, () => {
      const { files, written } = filesOf(TEXTS);
      const { [left]: _left, ...others } = MEASURED;
      assert.deepEqual(scoreRun({ ...GIVEN, ...others }, files), {
        kind: 'refused',
        message: 'give --records, --seeded and --seeded-key together',
      });
      assert.equal(written.size, 0);
    });
  }

  it('a mark that names no finding of the records is refused with what markedConfidences says', () => {
    const marks = marksOf(CODE, [{ finding: 'a finding nobody wrote', verdict: 'true' }]);
    const { files, written } = filesOf({ ...TEXTS, 'marks.json': marks });
    const result = scoreRun({ ...GIVEN, ...MEASURED }, files);
    assert.ok(result.kind === 'refused');
    assert.match(result.message, /^tasting-score: .*no finding starts with a finding nobody wrote/);
    assert.equal(written.size, 0);
  });
});

describe('markedConfidences (#817)', () => {
  it('names every mark it cannot join, a line for each, when two are broken together', () => {
    const marks = JSON.stringify({
      runs: [
        {
          order: 855,
          code: CODE,
          caught: [],
          outside: [
            { finding: shown('a real defect'), verdict: 'true' },
            { finding: 'a finding nobody wrote', verdict: 'false' },
          ],
        },
        { order: 855, code: 'no such code', caught: [], outside: [] },
      ],
    });
    assert.throws(
      () => markedConfidences(real, SEED, marks),
      (error: Error) => {
        const lines = error.message.split('\n');
        assert.equal(lines.length, 2);
        assert.match(lines[0] ?? '', /no finding starts with a finding nobody wrote/);
        assert.match(lines[1] ?? '', /the mark's code no such code is not a run/);
        return true;
      },
    );
  });

  it('refuses a mark whose text starts more than one finding of its run', () => {
    const twice = [
      {
        ...real[0],
        attempts: [
          attemptOf(
            'together',
            ['diff/together'],
            [found(1, 'same why', 0.6), found(1, 'same why', 0.2)],
          ),
        ],
      },
    ] as TastedRecord[];
    const marks = marksOf(CODE, [{ finding: 'major in', verdict: 'true' }]);
    assert.throws(() => markedConfidences(twice, SEED, marks), /more than one finding starts with/);
  });
});

describe('a finding of a Taster blocked by its findings, which the engine records without a confidence (#817)', () => {
  const { confidence: _kept, ...recorded } = found(3, 'the recorded one', 0.5);
  const blocked = (record: RunRecord): RunRecord => ({
    ...record,
    attempts: [
      ...record.attempts,
      attemptOf('together', ['diff/together'], [recorded, found(3, 'the planted twin', 0.7)]),
    ],
  });

  it('is left out of the planted group, beside the planted finding that has one', () => {
    const { files } = filesOf({ ...TEXTS, 'seeded.jsonl': jsonl([blocked(seededRun('on_tap'))]) });
    const result = scoreRun({ ...GIVEN, ...MEASURED }, files);
    assert.ok(result.kind === 'scored');
    assert.match(result.table, /^\| planted found \| 2 \| 0\.70 \| 0\.80 \| 0\.90 \|$/m);
  });

  it('is left out of the real and noise groups, though the scorer marked it', () => {
    const withRecorded = [
      {
        ...real[0],
        attempts: [
          attemptOf('together', ['diff/together'], [recorded, found(2, 'a nitpick', 0.2)]),
        ],
      },
    ] as TastedRecord[];
    const listed = (why: string): string => {
      const line = (blinded(withRecorded, SEED).lists['855'] ?? '')
        .split('\n')
        .find((each) => each.startsWith('- ') && each.includes(why));
      assert.ok(line !== undefined, why);
      return line.slice(2);
    };
    const marks = marksOf(CODE, [
      { finding: listed('the recorded one'), verdict: 'true' },
      { finding: listed('a nitpick'), verdict: 'false' },
    ]);
    assert.deepEqual(markedConfidences(withRecorded, SEED, marks), { real: [], noise: [0.2] });
  });
});

describe('marks saved with a byte order mark (#817)', () => {
  it('are read for the spread as for the table', () => {
    // The marks' text below starts with the U+FEFF an editor writes.
    const { files } = filesOf({ ...TEXTS, 'marks.json': `﻿${MARKS}` });
    const result = scoreRun({ ...GIVEN, ...MEASURED }, files);
    assert.ok(result.kind === 'scored');
    assert.match(result.table, /^\| noise \| 1 \| 0\.20 /m);
  });
});
