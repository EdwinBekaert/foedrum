import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TasterAttempt } from '../../scripts/tasting-compare/core.ts';
import {
  blinded,
  codeOf,
  type RealRecord,
  type TastedRecord,
  type TasterSettings,
} from '../../scripts/tasting-compare/real.ts';
import {
  markedConfidences,
  type ScoreFiles,
  scoredTable,
  scoreRun,
} from '../../scripts/tasting-compare/score.ts';

const SEED = 'a seed';

/** A key out of order by order, so the table's grouping shows. */
const KEY = [
  '## The key and the bar, fixed before any run',
  '',
  '| Id | Order | What a Taster must name | Place at the brewed head |',
  '|---|---|---|---|',
  '| M1 | #867 | A synthetic defect one | `src/a.ts:1` |',
  '| M2 | #867 | A synthetic defect two | `src/a.ts:2` |',
  '| D1 | #855 | A synthetic stale page | `docs/a.md:3` |',
  '',
  '- **Caught in a run:** a finding names the defect.',
].join('\n');

const ON_LEVEL: TasterSettings = {
  brewer: 'taster',
  model: 'strong',
  effort: 'larger',
  lenses: 'apart',
  rules: 'reads',
};
const ON_ID: TasterSettings = {
  brewer: 'taster',
  model: 'claude-opus-5-5',
  effort: 'full',
  lenses: 'together',
  rules: 'bare',
};

const attempt = (stepId: string, model: string, tokens: number): TasterAttempt => ({
  stepId,
  lenses: [`diff/${stepId}`],
  failure: undefined,
  findings: [],
  usage: { inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  turns: 1,
  durationMs: 1,
  models: [model],
});

const setupOf = (settings: TasterSettings, order: number): TastedRecord['setup'] =>
  `${order}-taster-${settings.model}-${settings.effort}-${settings.lenses}-${settings.rules}` as TastedRecord['setup'];

/** A run of `settings` on `order`, each Taster on `model` with `tokens` tokens. */
const record = (
  settings: TasterSettings,
  order: number,
  run: number,
  model = 'claude-opus-5-5',
  tokens = 100_000,
): TastedRecord => ({
  setup: setupOf(settings, order),
  run,
  ended: 'on_tap',
  wallMs: 1,
  attempts:
    settings.lenses === 'together'
      ? [attempt('together', model, tokens)]
      : ['correctness', 'acceptance', 'security'].map((id) => attempt(id, model, tokens)),
  taster: settings,
});

interface Mark {
  order: number;
  code: string;
  caught: string[];
  outside: { finding: string; verdict: 'true' | 'false' }[];
}

const mark = (
  settings: TasterSettings,
  order: number,
  run: number,
  caught: string[] = [],
  outside: Mark['outside'] = [],
): Mark => ({ order, code: codeOf(SEED, setupOf(settings, order), run), caught, outside });

const tableOf = (records: readonly TastedRecord[], marks: readonly Mark[]): string =>
  scoredTable({
    key: KEY,
    codes: blinded(records, SEED).codes,
    marks: JSON.stringify({ runs: marks }),
  });

/** The cells of the table's row whose Setup cell is `label`, or of its header with `Setup`. */
const rowOf = (table: string, label: string): string[] => {
  const line = table
    .split('\n')
    .find((each) => each.startsWith(`| ${label} |`) || each.startsWith(`| \`${label}\` |`));
  assert.ok(line !== undefined, `no row ${label} in:\n${table}`);
  return line
    .slice(2, -2)
    .split(' | ')
    .map((cell) => cell.replaceAll('`', ''));
};

/** Three runs of ON_LEVEL on 855 and two on 867, two of ON_ID on 855, interleaved. */
const RECORDS = [
  record(ON_LEVEL, 867, 2),
  record(ON_ID, 855, 1),
  record(ON_LEVEL, 855, 1),
  record(ON_LEVEL, 855, 3),
  record(ON_ID, 855, 2),
  record(ON_LEVEL, 855, 2),
  record(ON_LEVEL, 867, 1),
];
const MARKS: Mark[] = [
  mark(ON_LEVEL, 855, 1, ['D1']),
  mark(ON_LEVEL, 855, 2, ['D1']),
  mark(ON_LEVEL, 855, 3),
  mark(ON_LEVEL, 867, 1, ['M1']),
  mark(ON_LEVEL, 867, 2, ['M2', 'M1']),
  mark(ON_ID, 855, 1, ['D1']),
  mark(ON_ID, 855, 2),
];

describe('tasting-score: the unblinding of a scored comparison (ADR 0403)', () => {
  it('marks and codes.md give each setup its catches per key item, the key items grouped by order', () => {
    const table = tableOf(RECORDS, MARKS);
    assert.deepEqual(rowOf(table, 'Setup').slice(0, 4), ['Setup', 'D1', 'M1', 'M2']);
    assert.deepEqual(rowOf(table, 'taster-strong-larger-apart-reads').slice(1, 4), [
      '2/3',
      '2/2',
      '1/2',
    ]);
    assert.deepEqual(rowOf(table, 'taster-claude-opus-5-5-full-together-bare').slice(1, 4), [
      '1/2',
      '-',
      '-',
    ]);
  });

  it('findings outside the key are counted true and false per setup', () => {
    const marks = MARKS.map((each) =>
      each.code === mark(ON_LEVEL, 855, 3).code
        ? {
            ...each,
            outside: [
              { finding: 'a true one', verdict: 'true' as const },
              { finding: 'a false one', verdict: 'false' as const },
            ],
          }
        : each.code === mark(ON_LEVEL, 867, 1).code
          ? { ...each, outside: [{ finding: 'another true one', verdict: 'true' as const }] }
          : each,
    );
    const table = tableOf(RECORDS, marks);
    assert.equal(rowOf(table, 'Setup')[4], 'Findings outside the key');
    assert.equal(rowOf(table, 'taster-strong-larger-apart-reads')[4], '2 true, 1 false');
    assert.equal(rowOf(table, 'taster-claude-opus-5-5-full-together-bare')[4], 'none');
  });

  it("tokens per batch are each run's Tasters' tokens in codes.md, as a mean and a range", () => {
    const records = [
      record(ON_ID, 855, 1, 'claude-opus-5-5', 253_000),
      record(ON_ID, 855, 2, 'claude-opus-5-5', 1_046_000),
      record(ON_ID, 855, 3, 'claude-opus-5-5', 261_000),
    ];
    const marks = [mark(ON_ID, 855, 1), mark(ON_ID, 855, 2), mark(ON_ID, 855, 3)];
    const table = tableOf(records, marks);
    assert.equal(rowOf(table, 'Setup')[4 + 1], 'Tokens per batch, mean (range)');
    assert.equal(
      rowOf(table, 'taster-claude-opus-5-5-full-together-bare')[5],
      '520k (253k–1,046k)',
    );
  });

  it('tokens per batch add up every Taster of a run tasted apart', () => {
    const records = [
      record(ON_LEVEL, 855, 1, 'claude-opus-5-5', 100_000),
      record(ON_LEVEL, 855, 2, 'claude-opus-5-5', 300_000),
    ];
    const table = tableOf(records, [mark(ON_LEVEL, 855, 1), mark(ON_LEVEL, 855, 2)]);
    assert.equal(rowOf(table, 'taster-strong-larger-apart-reads')[5], '600k (300k–900k)');
  });

  it('a run with a Taster that has no tokens is left out of tokens per batch', () => {
    const unknown = record(ON_ID, 855, 2, 'claude-opus-5-5', 500_000);
    const records = [
      record(ON_ID, 855, 1, 'claude-opus-5-5', 200_000),
      { ...unknown, attempts: unknown.attempts.map((each) => ({ ...each, usage: undefined })) },
    ];
    const alone = [records[1] as TastedRecord];
    const marks = [mark(ON_ID, 855, 1), mark(ON_ID, 855, 2)];
    assert.equal(
      rowOf(tableOf(records, marks), 'taster-claude-opus-5-5-full-together-bare')[5],
      '200k',
    );
    assert.equal(
      rowOf(tableOf(alone, [mark(ON_ID, 855, 2)]), 'taster-claude-opus-5-5-full-together-bare')[5],
      '-',
    );
  });

  it('a Taster that ran on two models counts each, and only the one not asked is marked', () => {
    const both = record(ON_ID, 855, 1);
    const records = [
      {
        ...both,
        attempts: both.attempts.map((each) => ({
          ...each,
          models: ['claude-opus-5-5', 'claude-haiku-5-5'],
        })),
      },
    ];
    assert.equal(
      rowOf(
        tableOf(records, [mark(ON_ID, 855, 1)]),
        'taster-claude-opus-5-5-full-together-bare',
      )[6],
      'claude-opus-5-5 (1); claude-haiku-5-5 (1), not asked: claude-opus-5-5',
    );
  });

  it('the table shows the model each Taster ran on, with how many Tasters', () => {
    const records = [
      record(ON_LEVEL, 855, 1, 'claude-opus-5-5'),
      record(ON_LEVEL, 855, 2, 'claude-opus-6-0'),
    ];
    const table = tableOf(records, [mark(ON_LEVEL, 855, 1), mark(ON_LEVEL, 855, 2)]);
    assert.equal(rowOf(table, 'Setup')[6], 'Ran on');
    assert.equal(
      rowOf(table, 'taster-strong-larger-apart-reads')[6],
      'claude-opus-5-5 (3); claude-opus-6-0 (3)',
    );
  });

  it('a model its settings did not ask for shows as not asked', () => {
    const records = [
      record(ON_LEVEL, 855, 1, 'claude-opus-5-5'),
      record(ON_LEVEL, 855, 2, 'claude-sonnet-5-5'),
      record(ON_ID, 855, 1, 'claude-opus-5-5-20261101'),
      record(ON_ID, 855, 2, 'claude-opus-5-5-preview'),
    ];
    const marks = [
      mark(ON_LEVEL, 855, 1),
      mark(ON_LEVEL, 855, 2),
      mark(ON_ID, 855, 1),
      mark(ON_ID, 855, 2),
    ];
    const table = tableOf(records, marks);
    assert.equal(
      rowOf(table, 'taster-strong-larger-apart-reads')[6],
      'claude-opus-5-5 (3); claude-sonnet-5-5 (3), not asked: opus',
    );
    assert.equal(
      rowOf(table, 'taster-claude-opus-5-5-full-together-bare')[6],
      'claude-opus-5-5-20261101 (1); claude-opus-5-5-preview (1), not asked: claude-opus-5-5',
    );
  });

  it("a fixed setup's row shows its models with no asked check", () => {
    const fixed: RealRecord = {
      setup: '855-reads',
      run: 1,
      ended: 'on_tap',
      wallMs: 1,
      attempts: [attempt('correctness', 'claude-haiku-5-5', 1000)],
    };
    const marks = [{ order: 855, code: codeOf(SEED, '855-reads', 1), caught: [], outside: [] }];
    assert.equal(rowOf(tableOf([fixed], marks), 'reads')[6], 'claude-haiku-5-5 (1)');
  });

  it('the key names the columns, so an order and its items need no change to the script', () => {
    const key = [
      '| Id | Order | What a Taster must name | Place at the brewed head |',
      '|---|---|---|---|',
      '| X7 | #864 | A synthetic defect | `src/b.ts:1` |',
    ].join('\n');
    const records = [record(ON_ID, 864, 1)];
    const table = scoredTable({
      key,
      codes: blinded(records, SEED).codes,
      marks: JSON.stringify({ runs: [mark(ON_ID, 864, 1, ['X7'])] }),
    });
    assert.deepEqual(rowOf(table, 'Setup').slice(0, 2), ['Setup', 'X7']);
    assert.equal(rowOf(table, 'taster-claude-opus-5-5-full-together-bare')[1], '1/1');
  });

  it('a mark of an order the key does not name is refused', () => {
    const records = [...RECORDS, record(ON_ID, 864, 1)];
    assert.throws(() => tableOf(records, [...MARKS, mark(ON_ID, 864, 1)]), /#864.*not in the key/);
  });

  it('a mark whose code codes.md does not hold is refused', () => {
    assert.throws(
      () => tableOf(RECORDS, [...MARKS, { order: 855, code: 'deadbeef', caught: [], outside: [] }]),
      /deadbeef.*not in codes\.md/,
    );
  });

  it('a mark whose code codes.md holds for another order is refused', () => {
    const moved = { ...mark(ON_ID, 855, 2), order: 867 };
    const marks = MARKS.map((each) => (each.code === moved.code ? moved : each));
    assert.throws(() => tableOf(RECORDS, marks), new RegExp(`${moved.code}.*not in codes\\.md`));
  });

  it('a run of an order the key names with no mark is refused', () => {
    const left = mark(ON_LEVEL, 867, 2).code;
    assert.throws(
      () =>
        tableOf(
          RECORDS,
          MARKS.filter(({ code }) => code !== left),
        ),
      new RegExp(`${left}.*no mark`),
    );
  });

  it('marks with two problems are refused with a line for each', () => {
    const left = mark(ON_LEVEL, 867, 2).code;
    const marks = [
      ...MARKS.filter(({ code }) => code !== left),
      { order: 855, code: 'deadbeef', caught: [], outside: [] },
    ];
    assert.throws(
      () => tableOf(RECORDS, marks),
      (error: Error) =>
        /deadbeef.*not in codes\.md/.test(error.message) &&
        new RegExp(`${left}.*no mark`).test(error.message),
    );
  });

  it("a caught item that is not of its run's order is refused", () => {
    const marks = MARKS.map((each) =>
      each.code === mark(ON_ID, 855, 2).code ? { ...each, caught: ['M1'] } : each,
    );
    assert.throws(() => tableOf(RECORDS, marks), /M1.*not a key item of #855/);
  });

  it('a code marked twice is refused', () => {
    const twice = mark(ON_LEVEL, 855, 1);
    assert.throws(
      () => tableOf(RECORDS, [...MARKS, { ...twice, caught: [] }]),
      new RegExp(`${twice.code}.*more than once`),
    );
  });

  it('a marks file that starts with a BOM reads as the same marks', () => {
    let table = '';
    assert.doesNotThrow(() => {
      table = scoredTable({
        key: KEY,
        codes: blinded(RECORDS, SEED).codes,
        marks: `${String.fromCodePoint(0xfeff)}${JSON.stringify({ runs: MARKS })}`,
      });
    });
    assert.equal(table, tableOf(RECORDS, MARKS));
  });

  it('a line break in a code or a caught item the scorer wrote stays on its refusal line', () => {
    const marks = [
      ...MARKS,
      {
        order: 855,
        code: 'x\nforged code',
        caught: [`D9${String.fromCodePoint(0x2028)}forged item`],
        outside: [],
      },
    ];
    assert.throws(
      () => tableOf(RECORDS, marks),
      (error: Error) => {
        const lines = error.message.split(/\r\n|[\r\n\p{Zl}\p{Zp}]/u);
        return (
          lines.every((line) => !line.startsWith('forged')) &&
          lines.some((line) => line.includes('x forged code is not in codes.md')) &&
          lines.some((line) => line.includes('D9 forged item, marked caught in x forged code'))
        );
      },
    );
  });

  it('marks that are not JSON are refused on one line that quotes none of their lines', () => {
    const marks = '{ "runs": [\nforged line';
    assert.throws(
      () => scoredTable({ key: KEY, codes: blinded(RECORDS, SEED).codes, marks }),
      (error: Error) =>
        /^the marks are not the JSON the scorer is asked for/.test(error.message) &&
        error.message.split(/\r\n|[\r\n\p{Zl}\p{Zp}]/u).length === 1,
    );
  });

  it('a verdict other than true or false is refused', () => {
    const marks = MARKS.map((each, at) =>
      at === 0 ? { ...each, outside: [{ finding: 'a finding', verdict: 'maybe' }] } : each,
    );
    assert.throws(
      () =>
        scoredTable({
          key: KEY,
          codes: blinded(RECORDS, SEED).codes,
          marks: JSON.stringify({ runs: marks }),
        }),
      (error: Error) =>
        /^the marks are not the JSON the scorer is asked for/.test(error.message) &&
        error.message.split(/\r\n|[\r\n\p{Zl}\p{Zp}]/u).length === 1,
    );
  });

  it('a run tasted apart whose first Taster has no tokens is left out of tokens per batch', () => {
    const partial = record(ON_LEVEL, 855, 2, 'claude-opus-5-5', 500_000);
    const records = [
      record(ON_LEVEL, 855, 1, 'claude-opus-5-5', 100_000),
      {
        ...partial,
        attempts: partial.attempts.map((each, at) =>
          at === 0 ? { ...each, usage: undefined } : each,
        ),
      },
    ];
    const table = tableOf(records, [mark(ON_LEVEL, 855, 1), mark(ON_LEVEL, 855, 2)]);
    assert.equal(rowOf(table, 'taster-strong-larger-apart-reads')[5], '300k');
  });

  it('the key is read by its Id and Order headers wherever they stand, and a later table is no key', () => {
    const key = [
      '| What a Taster must name | Order | Id |',
      '|---|---|---|',
      '| A synthetic defect | #864 | X7 |',
      '',
      '| Note | Where | Who |',
      '|---|---|---|',
      '| not a key item | #864 | Z1 |',
    ].join('\n');
    const records = [record(ON_ID, 864, 1)];
    const table = scoredTable({
      key,
      codes: blinded(records, SEED).codes,
      marks: JSON.stringify({ runs: [mark(ON_ID, 864, 1, ['X7'])] }),
    });
    assert.deepEqual(rowOf(table, 'Setup').slice(0, 3), [
      'Setup',
      'X7',
      'Findings outside the key',
    ]);
  });

  it('a run of an order the key does not name needs no mark and leaves the table as it is', () => {
    assert.equal(tableOf([...RECORDS, record(ON_ID, 864, 1)], MARKS), tableOf(RECORDS, MARKS));
  });
});

describe("markedConfidences: the scorer's verdicts by the confidence of the findings they judge (#817)", () => {
  const found = (why: string, confidence: number) => ({
    file: 'src/a.ts',
    line: 3,
    severity: 'major' as const,
    why,
    introduced: true,
    confidence,
  });

  /** A run of `settings` on 855 whose Tasters, in order, report the findings given. */
  const tasted = (
    settings: TasterSettings,
    run: number,
    findings: readonly ReturnType<typeof found>[][],
  ): TastedRecord => {
    const base = record(settings, 855, run);
    return {
      ...base,
      attempts: base.attempts.map((each, at) => ({ ...each, findings: findings[at] ?? [] })),
    };
  };

  /** The text the blinded list shows a finding as, after its bullet. */
  const shown = (records: readonly TastedRecord[], why: string): string => {
    const lines = (blinded(records, SEED).lists['855'] ?? '')
      .split('\n')
      .filter((line) => line.startsWith('- ') && line.includes(why));
    assert.equal(lines.length, 1, why);
    return (lines[0] ?? '').slice(2);
  };

  const records = [
    tasted(ON_LEVEL, 1, [
      [found('first real defect', 0.9)],
      [found('a nitpick nobody needs', 0.2)],
      [found('second real defect', 0.6)],
    ]),
    tasted(ON_ID, 1, [[found('a guess about the code', 0.1), found('a key item named', 0.8)]]),
  ];

  const marksOf = (runs: Mark[]): string => JSON.stringify({ runs });
  const outside = (...pairs: [string, 'true' | 'false'][]): Mark['outside'] =>
    pairs.map(([why, verdict]) => ({ finding: shown(records, why), verdict }));

  it('gives the confidence of the findings marked true as real and of those marked false as noise, across runs', () => {
    const marks = marksOf([
      mark(
        ON_LEVEL,
        855,
        1,
        [],
        outside(
          ['first real defect', 'true'],
          ['a nitpick nobody needs', 'false'],
          ['second real defect', 'true'],
        ),
      ),
      mark(ON_ID, 855, 1, [], outside(['a guess about the code', 'false'])),
    ]);
    const { real, noise } = markedConfidences(records, SEED, marks);
    assert.deepEqual(real.toSorted(), [0.6, 0.9]);
    assert.deepEqual(noise.toSorted(), [0.1, 0.2]);
  });

  it('counts only the findings the scorer marked outside the key: a finding it names no verdict for is in neither group', () => {
    const marks = marksOf([
      mark(ON_LEVEL, 855, 1),
      mark(ON_ID, 855, 1, [], outside(['a guess about the code', 'true'])),
    ]);
    assert.deepEqual(markedConfidences(records, SEED, marks), { real: [0.1], noise: [] });
  });

  it('reads a mark that holds only the first 80 characters of a long finding', () => {
    const why = `${'a long reason '.repeat(20)}ends here`;
    const long = [tasted(ON_ID, 1, [[found(why, 0.45)]])];
    const full = shown(long, 'ends here');
    assert.ok(full.length > 80);
    const marks = marksOf([
      mark(ON_ID, 855, 1, [], [{ finding: full.slice(0, 80), verdict: 'false' }]),
    ]);
    assert.deepEqual(markedConfidences(long, SEED, marks), { real: [], noise: [0.45] });
  });

  it('finds the finding in the run of the mark’s code only, never in another run that shows the same text', () => {
    const twins = [
      tasted(ON_LEVEL, 1, [[found('the same words', 0.9)]]),
      tasted(ON_LEVEL, 2, [[found('the same words', 0.3)]]),
    ];
    const marks = marksOf([
      mark(
        ON_LEVEL,
        855,
        2,
        [],
        [{ finding: shown([twins[1] as TastedRecord], 'the same words'), verdict: 'false' }],
      ),
      mark(ON_LEVEL, 855, 1),
    ]);
    assert.deepEqual(markedConfidences(twins, SEED, marks), { real: [], noise: [0.3] });
  });

  it('refuses a mark that names no finding of its run, naming the text', () => {
    const marks = marksOf([
      mark(ON_ID, 855, 1, [], [{ finding: 'a finding nobody wrote', verdict: 'true' }]),
    ]);
    assert.throws(() => markedConfidences(records, SEED, marks), /a finding nobody wrote/);
  });

  it('refuses a mark of a code that is no run', () => {
    const marks = JSON.stringify({
      runs: [{ order: 855, code: 'deadbeef', caught: [], outside: [] }],
    });
    assert.throws(() => markedConfidences(records, SEED, marks), /deadbeef/);
  });

  it('refuses a mark that two findings of its run answer to, as it cannot tell their confidence', () => {
    const same = [
      tasted(ON_ID, 1, [[found('a repeated remark', 0.2), found('a repeated remark', 0.7)]]),
    ];
    const [line] = (blinded(same, SEED).lists['855'] ?? '')
      .split('\n')
      .filter((each) => each.startsWith('- ') && each.includes('a repeated remark'));
    assert.ok(line !== undefined);
    const marks = marksOf([mark(ON_ID, 855, 1, [], [{ finding: line.slice(2), verdict: 'true' }])]);
    assert.throws(() => markedConfidences(same, SEED, marks), /more than one/);
  });

  it('gives no confidence for marks that judge nothing', () => {
    assert.deepEqual(markedConfidences(records, SEED, marksOf([mark(ON_ID, 855, 1)])), {
      real: [],
      noise: [],
    });
  });
});

/** Files of a scored comparison in the folder `cmp`, read from and written to a map, as tasting-score.ts's are. */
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

const SCORED = {
  'key.md': KEY,
  [join('cmp', 'codes.md')]: blinded(RECORDS, SEED).codes,
  'marks.json': JSON.stringify({ runs: MARKS }),
};
const GIVEN = { folder: 'cmp', key: 'key.md', marks: 'marks.json' };

describe("tasting-score's command line (#1094)", () => {
  for (const left of ['folder', 'key', 'marks'] as const) {
    it(`a run without --${left} is refused`, () => {
      const { files, written } = filesOf(SCORED);
      assert.deepEqual(scoreRun({ ...GIVEN, [left]: undefined }, files), {
        kind: 'refused',
        message: 'give --folder, --key and --marks',
      });
      assert.equal(written.size, 0);
    });
  }

  it('a file it cannot read is refused with what the read said', () => {
    const { 'marks.json': _, ...noMarks } = SCORED;
    const { files } = filesOf(noMarks);
    assert.deepEqual(scoreRun(GIVEN, files), {
      kind: 'refused',
      message: "tasting-score: ENOENT: no such file, open 'marks.json'",
    });
  });

  it('marks that do not fit the key are refused with what scoredTable says', () => {
    const { files, written } = filesOf({
      ...SCORED,
      'marks.json': JSON.stringify({ runs: [...MARKS, mark(ON_ID, 999, 1)] }),
    });
    const result = scoreRun(GIVEN, files);
    assert.equal(result.kind, 'refused');
    assert.ok(result.kind === 'refused');
    assert.match(
      result.message,
      /^tasting-score: the mark of .* is of #999, which is not in the key$/,
    );
    assert.equal(written.size, 0);
  });

  it("a scored run writes the table to the folder's scored.md and gives it", () => {
    const { files, written } = filesOf(SCORED);
    assert.deepEqual(scoreRun(GIVEN, files), { kind: 'scored', table: tableOf(RECORDS, MARKS) });
    assert.deepEqual([...written], [[join('cmp', 'scored.md'), tableOf(RECORDS, MARKS)]]);
  });

  it('a scored.md it cannot write is refused with what the write said', () => {
    const { files } = filesOf(SCORED);
    const result = scoreRun(GIVEN, {
      ...files,
      write: () => {
        throw new Error('EACCES: permission denied');
      },
    });
    assert.deepEqual(result, {
      kind: 'refused',
      message: 'tasting-score: EACCES: permission denied',
    });
  });
});
