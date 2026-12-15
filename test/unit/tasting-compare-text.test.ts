// Measuring a change to text a model reads (the split-batch recipe): which escaped cases it steers,
// what is measured with the old and the new text, the cases the new text still misses and the
// report. Pure: the tasting comparison is a fake that answers with scripted findings.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type MeasuredText,
  measureText,
  type TextComparison,
} from '../../scripts/tasting-compare/text.ts';
import {
  ACCEPTANCE,
  ANSWER,
  BRIEF,
  CORRECTNESS,
  fake,
  IMPROVED,
  KEYS,
  NEVER,
  ROUTE,
  run,
  type Script,
} from '../helpers/text-comparison.ts';

const input = (changed: readonly string[], more: { before?: MeasuredText } = {}) => ({
  changed,
  keys: KEYS,
  runs: 3,
  ...more,
});

const measured = async (changed: readonly string[], script: Script): Promise<MeasuredText> => {
  const result = await measureText(input(changed), fake(script).compare);
  assert.ok(result.kind === 'measured', JSON.stringify(result));
  return result;
};

describe('measureText: what is measured', () => {
  it('measures the old and the new text on the cases the changed lens steers, 3 runs each, blinded', async () => {
    const { compare, calls } = fake(NEVER);
    const result = await measureText(input([CORRECTNESS]), compare);
    assert.equal(result.kind, 'measured');
    assert.deepEqual(
      [...calls].sort((a, b) => a.version.localeCompare(b.version)),
      [
        { version: 'new', cases: ['stale-list'], runs: 3, blinded: true },
        { version: 'old', cases: ['stale-list'], runs: 3, blinded: true },
      ],
    );
  });

  it("measures the cases of every lens changed, in the keys' order", async () => {
    const { compare, calls } = fake(NEVER);
    const result = await measureText(input([ACCEPTANCE, CORRECTNESS]), compare);
    assert.ok(result.kind === 'measured');
    assert.deepEqual(result.cases, ['stale-list', 'answer-refusal']);
    assert.equal(calls.length, 2);
    for (const { cases } of calls) assert.deepEqual(cases, ['stale-list', 'answer-refusal']);
  });

  it('measures only the lens when a brewer file, a skill and a rule changed beside it', async () => {
    const { compare, calls } = fake(NEVER);
    const result = await measureText(
      input([
        CORRECTNESS,
        'defaults/brewers/cellarman.md',
        '.claude/skills/brew-review/SKILL.md',
        '.claude/rules/cli.md',
      ]),
      compare,
    );
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(result.cases, ['stale-list']);
    for (const { cases } of calls) assert.deepEqual(cases, ['stale-list']);
  });

  it('counts the defects of the steered cases only', async () => {
    const result = await measured([CORRECTNESS], NEVER);
    assert.equal(result.defects, 2);
  });
});

describe('measureText: text with no cases', () => {
  it('skips the measuring, saying there are no cases, for a lens no escaped defect names', async () => {
    const { compare, calls } = fake(NEVER);
    const result = await measureText(input(['defaults/lenses/diff/necessity.md']), compare);
    assert.ok(result.kind === 'skipped', JSON.stringify(result));
    assert.match(result.reason, /no cases/i);
    assert.equal(calls.length, 0);
  });

  for (const file of [
    'defaults/brewers/cellarman.md',
    '.claude/skills/brew-last-call/SKILL.md',
    '.claude/rules/check-and-tests.md',
    '.foedrum/house-yeast/commits-carry-no-attribution.md',
    'defaults/models.jsonc',
  ]) {
    it(`skips the measuring, and does not stop the batch, for ${file}`, async () => {
      const { compare, calls } = fake(NEVER);
      const result = await measureText(input([file]), compare);
      assert.ok(result.kind === 'skipped', JSON.stringify(result));
      assert.match(result.reason, /no cases/i);
      assert.equal(calls.length, 0);
    });
  }
});

describe('measureText: the path check', () => {
  for (const file of [
    'src/engine/route.ts',
    'test/unit/route.test.ts',
    'scripts/tasting-compare.ts',
    'package.json',
    'defaults/lenses/diff/helper.ts',
    // Starts like a text folder, and is a file of src/.
    'defaults/lenses/../../src/engine/route.ts',
  ]) {
    it(`stops a batch that changed ${file}, measuring nothing`, async () => {
      const { compare, calls } = fake(NEVER);
      const result = await measureText(input([CORRECTNESS, file]), compare);
      assert.ok(result.kind === 'stopped', JSON.stringify(result));
      assert.deepEqual(result.outside, [file]);
      assert.match(result.reason, /\S/);
      assert.equal(calls.length, 0);
    });
  }

  // Each file is one pattern of the text folders with one constraint broken: a folder that only
  // ends like a text folder, a file in a folder below a single-folder one, or another extension.
  for (const file of [
    'src/defaults/lenses/diff/x.md',
    'xdefaults/models.jsonc',
    'defaults/lenses/diff/x.txt',
    'defaults/lenses/diff/x.md.bak',
    'defaults/brewers/sub/x.md',
    'defaults/brewers/x.txt',
    'defaults/recipes/pint.json',
    'defaults/recipes/sub/x.jsonc',
    'defaults/models.json',
    'defaults/models.jsonc.bak',
    '.foedrum/house-yeast/sub/x.md',
    '.foedrum/house-yeast/x.txt',
    '.claude/agents/x.md',
    '.claude/ruleset/x.md',
    '.claude/skills/x/SKILL.txt',
  ]) {
    it(`stops a batch that changed ${file}, which is no text a model reads`, async () => {
      const { compare, calls } = fake(NEVER);
      const result = await measureText(input([CORRECTNESS, file]), compare);
      assert.ok(result.kind === 'stopped', JSON.stringify(result));
      assert.deepEqual(result.outside, [file]);
      assert.equal(calls.length, 0);
    });
  }

  it('lists every file outside the text, in the order the batch changed them', async () => {
    const result = await measureText(
      input(['src/b.ts', CORRECTNESS, 'src/a.ts']),
      fake(NEVER).compare,
    );
    assert.ok(result.kind === 'stopped', JSON.stringify(result));
    assert.deepEqual(result.outside, ['src/b.ts', 'src/a.ts']);
  });

  it('stops a batch of a skill and code, which steers no case, as well', async () => {
    const result = await measureText(
      input(['.claude/skills/brew-last-call/SKILL.md', 'src/a.ts']),
      fake(NEVER).compare,
    );
    assert.ok(result.kind === 'stopped', JSON.stringify(result));
    assert.deepEqual(result.outside, ['src/a.ts']);
  });
});

describe('measureText: the report', () => {
  it('counts the defects found in each run of each version, with the lowest and the highest run', async () => {
    const result = await measured([CORRECTNESS, ACCEPTANCE], IMPROVED);
    assert.equal(result.defects, 3);
    assert.deepEqual(result.old, { perRun: [1, 1, 0], lowest: 0, highest: 1 });
    assert.deepEqual(result.new, { perRun: [2, 1, 2], lowest: 1, highest: 2 });
    assert.equal(result.better, true);
  });

  it('says in the report what each version found, of how many, lowest and highest', async () => {
    const { report } = await measured([CORRECTNESS, ACCEPTANCE], IMPROVED);
    assert.match(report, /^old\b[^\n]*\bof 3\b[^\n]*\blowest\D*0\b[^\n]*\bhighest\D*1\b/im);
    assert.match(report, /^new\b[^\n]*\bof 3\b[^\n]*\blowest\D*1\b[^\n]*\bhighest\D*2\b/im);
  });

  it('does not say the new text is not better when it found more', async () => {
    const { report, better } = await measured([CORRECTNESS, ACCEPTANCE], IMPROVED);
    assert.equal(better, true);
    assert.match(report, /lowest/);
    assert.doesNotMatch(report, /not better/i);
  });

  it('says plainly that the new text is not better when it found the same', async () => {
    const result = await measured([CORRECTNESS, ACCEPTANCE], {
      old: IMPROVED.old,
      new: IMPROVED.old,
    });
    assert.equal(result.better, false);
    assert.match(result.report, /not better/i);
  });

  it('says plainly that the new text is not better when it found less', async () => {
    const result = await measured([CORRECTNESS, ACCEPTANCE], {
      old: IMPROVED.new,
      new: IMPROVED.old,
    });
    assert.deepEqual(result.new.perRun, [1, 1, 0]);
    assert.equal(result.better, false);
    assert.match(result.report, /not better/i);
  });

  it('counts a defect once in a run, however many findings are on it', async () => {
    const result = await measured([CORRECTNESS], {
      old: {},
      new: { 'stale-list': [[ROUTE, ROUTE, ROUTE], [], []] },
    });
    assert.deepEqual(result.new.perRun, [1, 0, 0]);
  });
});

describe('measureText: the cases the new text still misses', () => {
  it('lists a case with a defect that no run of the new text found', async () => {
    const result = await measured([CORRECTNESS, ACCEPTANCE], IMPROVED);
    assert.deepEqual(result.missed, ['answer-refusal']);
  });

  it('does not list a case whose defects the runs found between them', async () => {
    const result = await measured([CORRECTNESS], {
      old: {},
      new: { 'stale-list': [[ROUTE], [BRIEF], []] },
    });
    assert.deepEqual(result.missed, []);
  });

  it('lists a case with one defect of two found in no run', async () => {
    const result = await measured([CORRECTNESS], {
      old: {},
      new: { 'stale-list': [[ROUTE], [ROUTE], [ROUTE]] },
    });
    assert.deepEqual(result.missed, ['stale-list']);
  });

  it('lists a case the old text found and the new text does not', async () => {
    const result = await measured([ACCEPTANCE], {
      old: { 'answer-refusal': [[ANSWER], [ANSWER], [ANSWER]] },
      new: { 'answer-refusal': [[], [], []] },
    });
    assert.deepEqual(result.missed, ['answer-refusal']);
  });

  it('lists a case the comparison returned no record of for the new text', async () => {
    const compare: TextComparison = async ({ version, cases, runs }) =>
      version === 'old'
        ? cases.flatMap((name) => Array.from({ length: runs }, (_, n) => run(name, n + 1, [])))
        : [];
    const result = await measureText(input([CORRECTNESS]), compare);
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(result.missed, ['stale-list']);
  });

  it('lists nothing when the new text found every defect', async () => {
    const result = await measured([CORRECTNESS, ACCEPTANCE], {
      old: {},
      new: { 'stale-list': [[ROUTE, BRIEF], [], []], 'answer-refusal': [[], [ANSWER], []] },
    });
    assert.deepEqual(result.missed, []);
  });
});

describe('measureText: the round after the brewer tightened the text', () => {
  const FIXED: Script = {
    old: {},
    new: { 'answer-refusal': [[ANSWER], [ANSWER], []] },
  };

  const firstRound = () => measured([CORRECTNESS, ACCEPTANCE], IMPROVED);

  it('measures only the missed cases again, with the new text, once, 3 runs, blinded', async () => {
    const before = await firstRound();
    const { compare, calls } = fake(FIXED);
    const result = await measureText(input([CORRECTNESS, ACCEPTANCE], { before }), compare);
    assert.equal(result.kind, 'measured');
    assert.deepEqual(calls, [
      { version: 'new', cases: ['answer-refusal'], runs: 3, blinded: true },
    ]);
  });

  it('reports the new text with the missed case measured again, and the old text as it was', async () => {
    const before = await firstRound();
    const result = await measureText(
      input([CORRECTNESS, ACCEPTANCE], { before }),
      fake(FIXED).compare,
    );
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(result.old, before.old);
    assert.deepEqual(result.new, { perRun: [3, 2, 2], lowest: 2, highest: 3 });
    assert.equal(result.defects, 3);
    assert.deepEqual(result.cases, ['stale-list', 'answer-refusal']);
    assert.match(result.report, /^new\b[^\n]*\blowest\D*2\b[^\n]*\bhighest\D*3\b/im);
    assert.match(result.report, /^old\b[^\n]*\blowest\D*0\b[^\n]*\bhighest\D*1\b/im);
  });

  it('keeps what the first round recorded of the cases it does not measure again', async () => {
    const before = await firstRound();
    const result = await measureText(
      input([CORRECTNESS, ACCEPTANCE], { before }),
      fake(FIXED).compare,
    );
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(
      result.records.new.filter(({ setup }) => setup === 'stale-list'),
      before.records.new.filter(({ setup }) => setup === 'stale-list'),
    );
    assert.deepEqual(result.records.old, before.records.old);
    assert.equal(result.records.new.filter(({ setup }) => setup === 'answer-refusal').length, 3);
  });

  it('lists no case as missed once the measuring again found its defect', async () => {
    const before = await firstRound();
    const result = await measureText(
      input([CORRECTNESS, ACCEPTANCE], { before }),
      fake(FIXED).compare,
    );
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(result.missed, []);
  });

  it('still lists the case as missed when the tightened text misses it again, and measures no third time', async () => {
    const before = await firstRound();
    const { compare, calls } = fake(NEVER);
    const result = await measureText(input([CORRECTNESS, ACCEPTANCE], { before }), compare);
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(result.missed, ['answer-refusal']);
    assert.equal(calls.length, 1);
    assert.equal(result.better, true);
  });

  it('measures nothing again when the first round missed no case', async () => {
    const before = await measured([CORRECTNESS], {
      old: {},
      new: { 'stale-list': [[ROUTE, BRIEF], [], []] },
    });
    assert.deepEqual(before.missed, []);
    const { compare, calls } = fake(NEVER);
    const result = await measureText(input([CORRECTNESS], { before }), compare);
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.equal(calls.length, 0);
    assert.deepEqual(result.new, before.new);
    assert.deepEqual(result.missed, []);
  });
});
