// The measuring step over the batch's worktree: the tasting room it reads its cases from, the
// planted samples the change adds or names, and the lenses each run of the script was tasted
// through. No process starts: the fake script reads its command line as the script does and leaves
// the records, and git and the files are in memory.

import assert from 'node:assert/strict';
import { basename, dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { parseArgs } from 'node:util';
import { recordIn, type TasterAttempt } from '../../scripts/tasting-compare/core.ts';
import { escapedTastingOf } from '../../scripts/tasting-compare/escaped.ts';
import { TASTING_OPTIONS, tastingModeOf } from '../../scripts/tasting-compare/options.ts';
import { type TextFiles, textMeasureOf } from '../../src/checks/text-comparison.ts';
import type { TextVersion } from '../../src/checks/text-measure.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { eventBuilders } from '../helpers/events.ts';
import { finding as found, kept as recordedFindings } from '../helpers/lens-events.ts';
import {
  defectOf,
  finding,
  keyOf,
  lensesOfRecipe,
  type Places,
  run,
} from '../helpers/text-comparison.ts';

const CHECKOUT = join('/foedrum', 'checkout');
const WORKTREE = join('/work', 'acme.app', 'attempts', '12-1', 'measure', '1');
const BASE = 'b'.repeat(40);
const HEAD = 'e'.repeat(40);
const ESCAPED_TEXT = join(CHECKOUT, '.foedrum', 'tmp', 'tasting-compare', 'escaped-text');
const LENS = 'defaults/lenses/diff/test-design.md';
const ROOM = join(WORKTREE, 'tasting-room');
const PLACE = { file: 'test/discount.test.mjs', line: 19 };

const keyText = (lens = 'diff/test-design') =>
  JSON.stringify(keyOf(defectOf(lens, { file: PLACE.file, lines: [[19, 19]] })));

const at = (severity: 'major' | 'minor') => ({ ...finding(PLACE.file, PLACE.line), severity });

const valueAfter = (args: readonly string[], option: string) =>
  args[args.indexOf(option) + 1] ?? '';
const versionOf = (args: readonly string[]): TextVersion =>
  valueAfter(args, '--texts') === join(WORKTREE, 'defaults', 'lenses') ? 'new' : 'old';

interface Setup {
  /** The files the change holds, by path. */
  changed?: readonly string[];
  /** The text of a file of the worktree, by path. */
  texts?: Record<string, string>;
  /** The key of each escaped case and planted sample of the worktree. */
  escaped?: Record<string, string>;
  samples?: Record<string, string>;
  /** Sample folders with no key. */
  unkeyed?: readonly string[];
  /** The key of each escaped case of the checkout Foedrum runs from. */
  checkout?: Record<string, string>;
  /** The lenses of each run's Tasters, from the script's command line. */
  lenses?: (args: readonly string[]) => readonly string[];
  /** The Taster attempts each run's record holds, in place of the one that tasted `lenses`. */
  attempts?: readonly TasterAttempt[];
}

/** One measuring of a change in the worktree, and what the script was asked. */
const measure = async ({
  changed = [LENS],
  texts = {},
  escaped = {},
  samples = {},
  unkeyed = [],
  checkout = {},
  lenses = () => ['diff/test-design'],
  attempts: recorded,
}: Setup) => {
  const scripts: (readonly string[])[] = [];
  const records = new Map<string, string>();
  const exec: ExecProcess = async (_file, args) => {
    scripts.push(args);
    const tasted = lenses(args);
    const version = versionOf(args);
    const lines = valueAfter(args, '--cases')
      .split(',')
      .flatMap((name) =>
        [1, 2, 3].map((n) => {
          const found: Places = [at(version === 'old' ? 'minor' : 'major')];
          const record = run(name, n, found);
          const attempts = recorded ?? record.attempts.map((each) => ({ ...each, lenses: tasted }));
          return JSON.stringify({ ...record, attempts });
        }),
      );
    records.set(valueAfter(args, '--folder'), lines.join('\n'));
    return { exitCode: 0, stdout: '', stderr: '', output: '' };
  };

  const disk = new Map<string, string>();
  for (const [name, key] of Object.entries(escaped)) {
    disk.set(join(ROOM, 'escaped', name, 'key.json'), key);
  }
  for (const [name, key] of Object.entries(samples)) {
    disk.set(join(ROOM, 'lenses', name, 'key.json'), key);
  }
  for (const [name, key] of Object.entries(checkout)) {
    disk.set(join(CHECKOUT, 'tasting-room', 'escaped', name, 'key.json'), key);
  }
  for (const file of changed) {
    if (!disk.has(join(WORKTREE, file))) disk.set(join(WORKTREE, file), texts[file] ?? 'text');
  }
  const files: TextFiles = {
    folders: (folder) => {
      if (folder === join(CHECKOUT, 'tasting-room', 'escaped')) return Object.keys(checkout);
      if (folder === join(ROOM, 'escaped')) return Object.keys(escaped);
      if (folder === join(ROOM, 'lenses')) return [...Object.keys(samples), ...unkeyed];
      return [];
    },
    read: (path) => {
      const left =
        basename(path) === 'results.jsonl' && dirname(dirname(path)) === ESCAPED_TEXT
          ? records.get(basename(dirname(path)))
          : undefined;
      const text = left ?? disk.get(path);
      if (text !== undefined) return text;
      throw Object.assign(new Error(`no file ${path}`), { code: 'ENOENT' });
    },
    write: () => {},
    remove: () => {},
  };

  const git: Git = async (_cwd, args) => {
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    if (args[0] === 'diff') return ok(changed.map((file) => `${file}\0`).join(''));
    if (args[0] === 'rev-parse') return ok(`${HEAD}\n`);
    if (args[0] === 'ls-tree') return ok('');
    const spec = String(args[1]);
    return ok(texts[spec.slice(spec.indexOf(':') + 1)] ?? 'text');
  };

  const end = await textMeasureOf({ exec, gitOf: () => git, checkout: CHECKOUT, files })(
    { repo: 'acme/app', path: WORKTREE },
    undefined,
    new AbortController().signal,
    BASE,
    'batch-12',
  );
  const asked = scripts.map((args) => valueAfter(args, '--cases').split(',').sort());
  return { end, scripts, asked };
};

const measuredOf = ({ end }: Awaited<ReturnType<typeof measure>>) => {
  assert.ok(end.measuring?.kind === 'measured', JSON.stringify(end));
  return end.measuring;
};

describe('the measuring step: the tasting of a changed lens', () => {
  it('tastes every run of both versions through the changed diff/test-design lens', async () => {
    const escaped = { 'case-a': keyText() };
    const result = await measure({
      escaped,
      // The same case in the checkout, so this test is about the tasting and not where it is read.
      checkout: escaped,
      // What the script brews for this command line, so each run has the lenses of its recipe.
      lenses: (args) => {
        const { values } = parseArgs({ args: args.slice(1), options: TASTING_OPTIONS });
        const mode = tastingModeOf(values);
        assert.ok(mode.kind === 'escaped', JSON.stringify(mode));
        const keys = { 'case-a': JSON.parse(keyText()) };
        return lensesOfRecipe(escapedTastingOf(mode, keys).text);
      },
    });
    const { records } = measuredOf(result);
    for (const version of ['old', 'new'] as const) {
      assert.equal(records[version].length, 3);
      for (const { attempts } of records[version]) {
        const ran = attempts.flatMap(
          (each) => (each as { lenses?: readonly string[] }).lenses ?? [],
        );
        assert.ok(ran.includes('diff/test-design'), `${version}: ${ran.join()}`);
      }
    }
  });
});

describe('the measuring step: a Taster attempt that failed', () => {
  type Finished = Extract<Event, { type: 'step.finished' }>;

  /**
   * The attempts the script records of a run whose correctness Taster succeeded and whose
   * test-design Taster ended with `reason`, having recorded `findings`.
   */
  const recordedWith = (reason: string, findings?: Finished['findings']) => {
    const finished = (stepId: string, ran: Partial<Finished>) => ({
      event: eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '1-1',
        stepId,
        attempt: 1,
        outcome: { kind: 'succeeded', output: { findings: [] } },
        ...ran,
      }),
    });
    const steps = new Map([
      ['correctness', ['diff/correctness']],
      ['test-design', ['diff/test-design']],
    ]);
    const failed: Finished['outcome'] = { kind: 'failed', retryable: false, reason };
    return recordIn(
      [
        finished('correctness', {}),
        finished('test-design', { outcome: failed, ...(findings && { findings }) }),
      ],
      steps,
    ).attempts;
  };

  it('does not count a crashed Taster as a run that read the text', async () => {
    const { end } = await measure({
      escaped: { 'case-a': keyText() },
      attempts: recordedWith('claude exited with code 1'),
    });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.match(end.measurement ?? '', /not measured[^\n]*diff\/test-design/i);
  });

  it('counts a Taster blocked by its findings, some not recorded, as a run that read the text: regression test', async () => {
    const { end } = await measure({
      escaped: { 'case-a': keyText() },
      attempts: recordedWith(
        'blocked (findings): the Taster asks for changes: Three findings',
        recordedFindings(2, found('test/other.test.mjs', 3)),
      ),
    });
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /found no defect of case-a/);
  });
});

describe("the measuring step: the cases of the batch's worktree", () => {
  it('reads the escaped cases there, and has the script read them there too', async () => {
    const result = await measure({ escaped: { 'case-a': keyText() } });
    assert.deepEqual(measuredOf(result).cases, ['case-a']);
    assert.deepEqual(
      result.scripts.map((args) => valueAfter(args, '--room')),
      [ROOM, ROOM],
    );
  });

  it('scores the old text’s minor finding on planted-duplicate-test as not found, and the new text’s major one as found', async () => {
    const sample = 'tasting-room/lenses/planted-duplicate-test';
    const result = await measure({
      changed: [LENS, `${sample}/key.json`, `${sample}/order.md`],
      samples: { 'planted-duplicate-test': keyText() },
    });
    assert.deepEqual(result.asked, [['planted-duplicate-test'], ['planted-duplicate-test']]);
    assert.equal(result.end.ending.kind, 'succeeded', JSON.stringify(result.end.ending));
    assert.match(result.end.measurement ?? '', /^old: found 0, 0, 0 of 1 defects/m);
    assert.match(result.end.measurement ?? '', /^new: found 1, 1, 1 of 1 defects/m);
  });

  it('measures the sample the change changes beside the escaped cases, and no other sample', async () => {
    const result = await measure({
      changed: [LENS, 'tasting-room/lenses/planted-added/0002-Change.patch'],
      escaped: { 'case-a': keyText() },
      samples: { 'planted-added': keyText(), 'planted-other': keyText() },
    });
    assert.deepEqual(result.asked[0], ['case-a', 'planted-added']);
    assert.deepEqual([...measuredOf(result).cases].sort(), ['case-a', 'planted-added']);
  });

  it('measures a sample the change adds although its key names a lens the change did not touch', async () => {
    const sample = 'tasting-room/lenses/planted-security';
    const result = await measure({
      changed: [LENS, `${sample}/key.json`, `${sample}/order.md`],
      escaped: { 'case-a': keyText() },
      samples: { 'planted-security': keyText('diff/security') },
      lenses: () => ['diff/test-design', 'diff/security'],
    });
    assert.deepEqual(result.asked[0], ['case-a', 'planted-security']);
    assert.deepEqual([...measuredOf(result).cases].sort(), ['case-a', 'planted-security']);
  });

  it('measures the sample a changed text names', async () => {
    const result = await measure({
      texts: { [LENS]: 'Measure this on tasting-room/lenses/planted-named/ as well.\n' },
      samples: { 'planted-named': keyText(), 'planted-other': keyText() },
    });
    assert.deepEqual(measuredOf(result).cases, ['planted-named']);
  });

  it('measures the sample a changed text names at the end of a sentence', async () => {
    const result = await measure({
      texts: { [LENS]: 'Measure this on tasting-room/lenses/planted-named.\n' },
      samples: { 'planted-named': keyText() },
    });
    assert.deepEqual(measuredOf(result).cases, ['planted-named']);
  });

  it('names a sample with more than one dot in its name', async () => {
    const result = await measure({
      texts: { [LENS]: 'Measure this on tasting-room/lenses/a.b.c as well.\n' },
      samples: { 'a.b.c': keyText(), 'a.b': keyText() },
    });
    assert.deepEqual(measuredOf(result).cases, ['a.b.c']);
  });

  it('measures the escaped cases alone when the change edits a sample that has no key', async () => {
    const result = await measure({
      changed: [LENS, 'tasting-room/lenses/planted-plain/README.md'],
      escaped: { 'case-a': keyText() },
      unkeyed: ['planted-plain'],
    });
    assert.deepEqual(measuredOf(result).cases, ['case-a']);
  });
});
