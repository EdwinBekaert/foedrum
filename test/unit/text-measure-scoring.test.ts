// What a measuring of a change to a lens counts: a finding at the expected severity, the lines
// that must get no finding, a lens that ran in no run, and the planted samples a batch of text may
// change. Pure: the tasting comparison is a fake that answers with scripted findings.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { foundIn, type Key, readKey } from '../../src/checks/escaped-defects.ts';
import {
  measureText,
  runTextMeasure,
  type TextComparison,
  type TextVersion,
} from '../../src/checks/text-measure.ts';
import { evaluateStep } from '../../src/engine/evaluate-text.ts';
import {
  CORRECTNESS,
  defectOf,
  finding,
  keyOf,
  type Places,
  run,
} from '../helpers/text-comparison.ts';

const TEST_DESIGN = 'defaults/lenses/diff/test-design.md';
const PLACE = { file: 'test/discount.test.mjs', line: 19 };

const defect = (lens: string, severity: 'blocker' | 'major' | 'minor' = 'major') =>
  defectOf(lens, { file: PLACE.file, lines: [[19, 19]], severity });
const DUPLICATE: Key = keyOf(defect('diff/test-design'));

const at = (severity: 'blocker' | 'major' | 'minor', file = PLACE.file, line = PLACE.line) => ({
  ...finding(file, line),
  severity,
});

/** A comparison whose every run was tasted by `lenses`, finding what `found` gives the version. */
const tastedBy =
  (
    lenses: readonly string[],
    found: (version: TextVersion, name: string) => readonly unknown[] = () => [],
  ): TextComparison =>
  async ({ version, cases, runs }) =>
    cases.flatMap((name) =>
      Array.from({ length: runs }, (_, n) => {
        const record = run(name, n + 1, found(version, name) as Places);
        return { ...record, attempts: record.attempts.map((each) => ({ ...each, lenses })) };
      }),
    );

const step = (changed: readonly string[], keys: Record<string, Key>, compare: TextComparison) =>
  runTextMeasure({ changed: async () => changed, keys: async () => keys, compare, runs: 3 });

describe('readKey: severity and the lines that must get no finding', () => {
  const plain = { id: 'x', lens: 'diff/test-design', file: 'a.mjs', lines: [[4, 4]], what: 'x' };
  const text = (more: object) =>
    JSON.stringify({ defects: [{ ...plain, severity: 'major' }], ...more });

  it('reads each severity, and refuses one that is none', () => {
    for (const severity of ['blocker', 'major', 'minor']) {
      const key = readKey(JSON.stringify({ defects: [{ ...plain, severity }] }));
      assert.equal(key.defects[0]?.severity, severity);
    }
    assert.throws(
      () => readKey(JSON.stringify({ defects: [{ ...plain, severity: 'medium' }] })),
      /invalid_value|expected one of/i,
    );
  });

  it('refuses a defect with no severity', () => {
    assert.throws(() => readKey(JSON.stringify({ defects: [plain] })), /severity/);
  });

  it('reads the lines that must get no finding', () => {
    const noFinding = [{ file: 'a.mjs', lines: [[9, 12]] }];
    assert.deepEqual(readKey(text({ noFinding })).noFinding, noFinding);
  });

  it('refuses a range of those lines that ends before it starts', () => {
    const noFinding = [{ file: 'a.mjs', lines: [[12, 9]] }];
    assert.throws(() => readKey(text({ noFinding })), /range must not end before it starts/i);
  });
});

describe('foundIn: the expected severity', () => {
  const found = (expected: 'blocker' | 'major' | 'minor', given: 'blocker' | 'major' | 'minor') =>
    foundIn([{ findings: [at(given)] }], { defects: [defect('diff/test-design', expected)] })
      .length === 1;

  it('counts a finding of the expected severity or a higher one, and never a lower one', () => {
    const levels = ['blocker', 'major', 'minor'] as const;
    assert.deepEqual(
      levels.map((expected) => levels.map((given) => found(expected, given))),
      [
        [true, false, false],
        [true, true, false],
        [true, true, true],
      ],
    );
  });
});

describe('measureText: the expected severity', () => {
  it('scores a minor finding as not found and a major one as found', async () => {
    const compare = tastedBy(['diff/test-design'], (version) => [
      at(version === 'old' ? 'minor' : 'major'),
    ]);
    const result = await measureText(
      { changed: [TEST_DESIGN], keys: { dup: DUPLICATE }, runs: 3 },
      compare,
    );
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(result.old.perRun, [0, 0, 0]);
    assert.deepEqual(result.new.perRun, [1, 1, 1]);
    assert.deepEqual(result.missed, []);
  });
});

describe('measureText: the lines that must get no finding', () => {
  const keys = {
    dup: { ...DUPLICATE, noFinding: [{ file: PLACE.file, lines: [[30, 34] as const] }] },
  };
  const reportOf = async (found: (version: TextVersion) => readonly unknown[]) => {
    const result = await measureText(
      { changed: [TEST_DESIGN], keys, runs: 3 },
      tastedBy(['diff/test-design'], found),
    );
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    return result.report;
  };
  const named = (version: TextVersion, line: number) =>
    new RegExp(`^[^\\n]*\\b${version}\\b[^\\n]*test/discount\\.test\\.mjs:${line}\\b`, 'im');

  it('names in the report the line of the range a version put a finding on, for that version alone', async () => {
    const report = await reportOf((version) =>
      version === 'new'
        ? [
            at('major'),
            at('minor', PLACE.file, 32),
            at('minor', PLACE.file, 35),
            at('minor', 'test/other.test.mjs', 33),
          ]
        : [at('major'), at('minor', PLACE.file, 34)],
    );
    assert.match(report, named('new', 32));
    assert.doesNotMatch(report, named('old', 32));
    assert.match(report, named('old', 34));
    assert.doesNotMatch(report, named('new', 34));
    // Line 35 is past the range, and line 33 was found in another file.
    assert.doesNotMatch(report, /:(33|35)\b/);
  });

  it('counts a finding on those lines only for the case whose key lists them', async () => {
    const result = await measureText(
      { changed: [TEST_DESIGN], keys: { ...keys, other: DUPLICATE }, runs: 3 },
      async (call) => [
        ...(await tastedBy(['diff/test-design'], () => [at('minor', PLACE.file, 32)])({
          ...call,
          cases: ['dup'],
        })),
        ...(await tastedBy(['diff/test-design'], () => [at('minor', PLACE.file, 33)])({
          ...call,
          cases: ['other'],
        })),
      ],
    );
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.match(result.report, named('new', 32));
    assert.doesNotMatch(result.report, /test\/discount\.test\.mjs:33\b/);
  });

  it('names a line once, however many runs put a finding on it', async () => {
    const report = await reportOf((version) =>
      version === 'new' ? [at('minor', PLACE.file, 32)] : [],
    );
    assert.equal(report.match(/test\/discount\.test\.mjs:32\b/g)?.length, 1, report);
  });

  it("names the place as the key writes it, not as the Taster's finding does", async () => {
    const prefix = ['ghp', 'x'.repeat(36)].join('_');
    const report = await reportOf((version) =>
      version === 'new' ? [at('minor', `/${prefix}/${PLACE.file}`, 30)] : [],
    );
    assert.match(report, named('new', 30));
    assert.ok(!report.includes(prefix), report);
  });
});

describe('the measuring step: a changed lens that ran in no run', () => {
  const others = ['diff/correctness', 'diff/acceptance'];
  const STALE: Key = { defects: [defect('diff/correctness')] };
  const both = { dup: DUPLICATE, stale: STALE };

  it('reports the lens as not measured, with why, and does not send the batch back', async () => {
    const end = await step([TEST_DESIGN], { dup: DUPLICATE }, tastedBy(others));
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    const report = end.measurement ?? '';
    assert.match(report, /not measured/i);
    assert.match(report, /diff\/test-design/);
    assert.match(report, /\b(ran|run)\b/i);
    assert.doesNotMatch(report, /found 0|No run of the new text found|not better/i);
  });

  it('names an unread lens once, however many defects name it', async () => {
    const end = await step([TEST_DESIGN], { dup: DUPLICATE, twin: DUPLICATE }, tastedBy(others));
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    const report = end.measurement ?? '';
    assert.equal(report.match(/diff\/test-design/g)?.length, 1, report);
  });

  it('measures no sample of another lens when no changed lens ran', async () => {
    const samples = { 'planted-security': keyOf(defect('diff/security')) };
    const result = await measureText(
      { changed: [TEST_DESIGN], keys: {}, samples, runs: 3 },
      tastedBy(others),
    );
    assert.ok(result.kind === 'skipped', JSON.stringify(result));
    assert.match(result.reason, /not measured[^\n]*diff\/test-design/i);
  });

  it('still measures a changed lens that did run, without the defects of the one that did not', async () => {
    const compare = tastedBy(others, (_version, name) => (name === 'stale' ? [at('major')] : []));
    const end = await step([TEST_DESIGN, CORRECTNESS], both, compare);
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.match(end.measurement ?? '', /^new: found 1, 1, 1 of 1 defects/m);
    assert.match(
      end.measurement ?? '',
      /not measured[^\n]*diff\/test-design|diff\/test-design[^\n]*not measured/i,
    );
  });

  /** A comparison whose runs of each case were tasted through the lenses `read` gives that case. */
  const tastedPerCase =
    (
      read: Readonly<Record<string, readonly string[]>>,
      found: readonly unknown[] = [],
    ): TextComparison =>
    async (call) =>
      (
        await Promise.all(
          call.cases.map((name) =>
            tastedBy(read[name] ?? [], () => found)({ ...call, cases: [name] }),
          ),
        )
      ).flat();
  const bothLenses = ['diff/test-design', 'diff/correctness'];

  it("does not blame the new text for a case its lens's Taster read in no run, when it read another", async () => {
    const compare = tastedPerCase({ 'crashed-case': others, 'read-case': bothLenses }, [
      at('major'),
    ]);
    const end = await step(
      [TEST_DESIGN],
      { 'crashed-case': DUPLICATE, 'read-case': DUPLICATE },
      compare,
    );
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.ok(end.measuring?.kind === 'measured', JSON.stringify(end));
    assert.deepEqual(end.measuring.cases, ['read-case']);
    assert.equal(end.measuring.defects, 1);
    assert.deepEqual(end.measuring.missed, []);
    const said = end.measuring.report.split('\n').find((line) => line.includes('crashed-case'));
    assert.match(said ?? '', /diff\/test-design/, end.measuring.report);
    assert.match(said ?? '', /\b(not|no)\b/i, end.measuring.report);
  });

  it('keeps the defect of a lens that read a case, and reports the case and the lens that read it in no run', async () => {
    const mixed: Key = { defects: [defect('diff/test-design'), ...STALE.defects] };
    const compare = tastedPerCase({ mixed: others, 'read-case': bothLenses }, [at('major')]);
    const end = await step([TEST_DESIGN, CORRECTNESS], { mixed, 'read-case': DUPLICATE }, compare);
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.ok(end.measuring?.kind === 'measured', JSON.stringify(end));
    assert.deepEqual(end.measuring.cases, ['mixed', 'read-case']);
    assert.equal(end.measuring.defects, 2);
    assert.deepEqual(end.measuring.missed, []);
    const said = end.measuring.report
      .split('\n')
      .find((line) => line.includes('mixed') && line.includes('diff/test-design'));
    assert.match(said ?? '', /\b(not|no)\b/i, end.measuring.report);
  });

  it('leaves nothing out, and says so of no case, when each case was read by the lens of its defect', async () => {
    const compare = tastedPerCase({ dup: ['diff/test-design'], stale: ['diff/correctness'] }, [
      at('major'),
    ]);
    const result = await measureText(
      { changed: [TEST_DESIGN, CORRECTNESS], keys: both, runs: 3 },
      compare,
    );
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.equal(result.defects, 2);
    assert.deepEqual(result.missed, []);
    assert.doesNotMatch(result.report, /not measured/i);
  });

  it('skips, naming the lens, when no case was read by the lens of its defect', async () => {
    const compare = tastedPerCase({
      dup: ['diff/correctness'],
      stale: ['diff/test-design'],
    });
    const result = await measureText(
      { changed: [TEST_DESIGN, CORRECTNESS], keys: both, runs: 3 },
      compare,
    );
    assert.ok(result.kind === 'skipped', JSON.stringify(result));
    assert.match(result.reason, /diff\/test-design/);
    assert.match(result.reason, /diff\/correctness/);
  });

  it('sends back only the cases of the lens that ran and missed', async () => {
    const end = await step([TEST_DESIGN, CORRECTNESS], both, tastedBy(others));
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /\bstale\b/);
    assert.doesNotMatch(end.ending.reason, /\bdup\b/);
  });

  it('sends the batch back when the changed lens ran and found nothing', async () => {
    const end = await step([TEST_DESIGN], { dup: DUPLICATE }, tastedBy(['diff/test-design']));
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.equal(end.ending.retryable, false);
    assert.match(end.ending.reason, /found no defect of dup/);
  });

  it('does not send the text back for a planted sample whose lens no Taster of the run has', async () => {
    const naming = defectOf('diff/naming', { file: 'test/other.test.mjs' });
    const end = await runTextMeasure({
      changed: async () => [TEST_DESIGN],
      keys: async () => ({ dup: DUPLICATE }),
      samples: async () => ({ 'planted-naming': keyOf(naming) }),
      compare: tastedBy(['diff/test-design'], () => [at('major')]),
      runs: 3,
    });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.ok(end.measuring?.kind === 'measured', JSON.stringify(end));
    assert.deepEqual(end.measuring.missed, []);
    assert.deepEqual(end.measuring.new.perRun, [1, 1, 1]);
  });

  it('reports a lens that only samples name, read in no run, once for the whole run', async () => {
    const naming = keyOf(defectOf('diff/naming', { file: 'test/other.test.mjs' }));
    const result = await measureText(
      {
        changed: [TEST_DESIGN],
        keys: { dup: DUPLICATE },
        samples: { 'planted-naming': naming, 'planted-name': naming },
        runs: 3,
      },
      tastedBy(['diff/test-design'], () => [at('major')]),
    );
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(
      result.report.split('\n').filter((line) => line.includes('diff/naming')),
      [
        'Not measured: diff/naming was read in no run of the new text, so nothing is said of its text.',
      ],
    );
  });

  it('reports cases missed, not a lens not measured, when a comparison left no record', async () => {
    const end = await step([TEST_DESIGN], { dup: DUPLICATE }, async () => []);
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /found no defect of dup/);
    assert.ok(end.measuring?.kind === 'measured', JSON.stringify(end));
    assert.match(end.measuring.report, /No run of the new text found every defect of: dup\./);
    assert.doesNotMatch(end.measuring.report, /not measured/i);
  });

  it('measures a changed lens that ran in only one run of all', async () => {
    const all = tastedBy(others);
    const compare: TextComparison = async (call) =>
      (await all(call)).map((record) =>
        call.version === 'new' && record.run === 2
          ? {
              ...record,
              attempts: record.attempts.map((each) => ({
                ...each,
                lenses: [...others, 'diff/test-design'],
              })),
            }
          : record,
      );
    const end = await step([TEST_DESIGN], { dup: DUPLICATE }, compare);
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /found no defect of dup/);
    assert.ok(end.measuring?.kind === 'measured', JSON.stringify(end));
    assert.doesNotMatch(end.measuring.report, /not measured/i);
  });
});

describe('measureText: the planted samples in a batch of text', () => {
  const samples = ['README.md', 'order.md', 'key.json', '0001-Base.patch'].map(
    (name) => `tasting-room/lenses/planted-duplicate-test/${name}`,
  );

  it('measures a lens beside the samples the batch adds or changes', async () => {
    const result = await measureText(
      { changed: [TEST_DESIGN, ...samples], keys: { dup: DUPLICATE }, runs: 3 },
      tastedBy(['diff/test-design']),
    );
    assert.ok(result.kind === 'measured', JSON.stringify(result));
    assert.deepEqual(result.cases, ['dup']);
  });

  it('skips, and does not stop, a batch that changed samples and no lens', async () => {
    const result = await measureText(
      {
        changed: samples,
        keys: { dup: DUPLICATE },
        samples: { 'planted-duplicate-test': DUPLICATE },
        runs: 3,
      },
      tastedBy(['diff/test-design']),
    );
    assert.equal(result.kind, 'skipped', JSON.stringify(result));
  });

  for (const file of [
    'tasting-room/escaped/1241-x/key.json',
    'tasting-room/lenses/../escaped/1241-x/key.json',
    'src/tasting-room/lenses/planted-x/key.json',
    'tasting-room/lenses-old/planted-x/key.json',
  ]) {
    it(`still stops a batch that changed ${file}`, async () => {
      const result = await measureText(
        { changed: [TEST_DESIGN, file], keys: { dup: DUPLICATE }, runs: 3 },
        tastedBy(['diff/test-design']),
      );
      assert.ok(result.kind === 'stopped', JSON.stringify(result));
      assert.deepEqual(result.outside, [file]);
    });
  }

  it('asks no evaluation question of a sample beside code: it is no text a model reads', () => {
    const changed = ['src/a.ts', 'tasting-room/lenses/planted-x/README.md'];
    assert.deepEqual(evaluateStep(changed, undefined), { kind: 'proceed' });
  });
});
