// The edges of measuring with planted samples: a tasting room named by a relative path, a room with
// files beside its cases, a change of text that holds a sample, files that cannot be read, and the
// round after a lens was not measured. Git and the tasting comparison are fakes; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { escapedCaseIn, escapedRunOf } from '../../scripts/tasting-compare/escaped.ts';
import { tastingModeOf } from '../../scripts/tasting-compare/options.ts';
import { type TextFiles, textMeasureOf } from '../../src/checks/text-comparison.ts';
import { measureText, type TextComparisonCall } from '../../src/checks/text-measure.ts';
import { evaluateStep } from '../../src/engine/evaluate-text.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Git } from '../../src/workspace/git.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';
import { CORRECTNESS, defectOf, keyOf, run } from '../helpers/text-comparison.ts';

const TEST_DESIGN = 'defaults/lenses/diff/test-design.md';
const KEY = JSON.stringify(keyOf(defectOf('diff/correctness')));

describe('a tasting room of the escaped mode', () => {
  const inRoom = (files: Record<string, string>, use: (room: string) => void) => {
    const dir = makeTempDir('sample-edges');
    try {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir.path, path)), { recursive: true });
        writeFileSync(join(dir.path, path), text);
      }
      use(dir.path);
    } finally {
      dir.remove();
    }
  };
  const runOf = (room: string) => {
    const mode = tastingModeOf({ escaped: true, room });
    assert.ok(mode.kind === 'escaped', JSON.stringify(mode));
    return escapedRunOf(mode, join(room, 'no-checkout'));
  };
  const escaped = {
    'escaped/case-a/order.md': 'Order',
    'escaped/case-a/key.json': KEY,
    'escaped/case-a/case.json': JSON.stringify({ start: 'a', head: 'b' }),
  };

  it('takes its folders for cases, not the README beside them', () => {
    inRoom({ ...escaped, 'escaped/README.md': 'How a case is added' }, (room) => {
      assert.deepEqual(runOf(room).names, ['case-a']);
    });
  });

  it('gives a run by hand its recipe alone, no lens files', () => {
    inRoom(escaped, (room) => {
      const run = runOf(room);
      assert.deepEqual(Object.keys(run.breweryFiles()), [`recipes/${run.recipe}.jsonc`]);
    });
  });

  it('asks the checkout for the commits of the escaped cases alone', () => {
    const files = {
      ...escaped,
      'lenses/planted-a/key.json': KEY,
      'lenses/planted-a/0001-Base.patch': 'base',
    };
    inRoom(files, (room) => {
      const mode = tastingModeOf({
        escaped: true,
        cases: 'case-a,planted-a',
        texts: 'lenses',
        folder: 'new-1',
        room,
      });
      assert.ok(mode.kind === 'escaped', JSON.stringify(mode));
      assert.deepEqual(escapedRunOf(mode, join(room, 'no-checkout')).commits, ['a', 'b']);
    });
  });

  it('refuses a name the run does not hold', () => {
    inRoom(escaped, (room) => {
      assert.throws(() => runOf(room).order('case-b'), /no case case-b/);
    });
  });

  it('reads the patches by absolute paths when it is named by a relative one', () => {
    const files = {
      'lenses/planted-a/order.md': 'Order',
      'lenses/planted-a/key.json': KEY,
      'lenses/planted-a/0001-Base.patch': 'base',
    };
    inRoom(files, (room) => {
      const source = escapedCaseIn(relative(process.cwd(), room), 'planted-a');
      assert.ok('patches' in source);
      assert.deepEqual(source.patches, [join(room, 'lenses', 'planted-a', '0001-Base.patch')]);
      assert.ok(isAbsolute(source.order), source.order);
    });
  });
});

describe('a change of text that holds a planted sample', () => {
  it('is asked no evaluation question: the sample is no code', () => {
    const changed = [TEST_DESIGN, 'tasting-room/lenses/planted-a/key.json'];
    assert.deepEqual(evaluateStep(changed, undefined), { kind: 'proceed' });
  });
});

describe('the measuring step over a worktree it cannot wholly read', () => {
  const WORKTREE = join('/work', 'tree');
  const failure = (code: string) => Object.assign(new Error(`${code} reading`), { code });

  /** One measuring of a changed lens and a sample, the sample's files read by `read`. */
  const measure = (read: (path: string) => string) => {
    const files: TextFiles = {
      folders: (folder) =>
        folder === join(WORKTREE, 'tasting-room', 'lenses') ? ['planted-a'] : [],
      read,
      write: () => {},
      remove: () => {},
    };
    const git: Git = async (_cwd, args) => ({
      code: 0,
      stdout: args[0] === 'diff' ? `${TEST_DESIGN}\0` : '',
      stderr: '',
    });
    const exec: ExecProcess = async () => ({ exitCode: 0, stdout: '', stderr: '', output: '' });
    return textMeasureOf({ exec, gitOf: () => git, checkout: join('/foedrum'), files })(
      { repo: 'acme/app', path: WORKTREE },
      undefined,
      new AbortController().signal,
      'b'.repeat(40),
      'batch-12',
    );
  };

  it('takes a changed text that is gone to name no sample', async () => {
    const end = await measure(() => {
      throw failure('ENOENT');
    });
    assert.equal(end.measuring?.kind, 'skipped', JSON.stringify(end));
  });

  it('is tried again when a file is there and cannot be read, not taken for none', async () => {
    const end = await measure(() => {
      throw failure('EACCES');
    });
    assert.deepEqual(end.ending, { kind: 'failed', retryable: true, reason: 'EACCES reading' });
  });
});

describe('the round after a lens was not measured', () => {
  it('runs both versions of its case again, and keeps one record of each run', async () => {
    const keys = {
      untried: keyOf(defectOf('diff/test-design')),
      stale: keyOf(defectOf('diff/correctness')),
    };
    const input = { changed: [TEST_DESIGN, CORRECTNESS], keys, runs: 3 };
    const calls: TextComparisonCall[] = [];
    const tastedThrough = (lenses: readonly string[]) => async (call: TextComparisonCall) => {
      calls.push(call);
      return call.cases.flatMap((name) =>
        Array.from({ length: call.runs }, (_, n) => {
          const record = run(name, n + 1, []);
          return { ...record, attempts: record.attempts.map((each) => ({ ...each, lenses })) };
        }),
      );
    };
    const first = await measureText(input, tastedThrough(['diff/correctness']));
    assert.ok(first.kind === 'measured', JSON.stringify(first));
    assert.deepEqual(first.cases, ['stale']);

    calls.length = 0;
    const second = await measureText(
      { ...input, before: first },
      tastedThrough(['diff/correctness', 'diff/test-design']),
    );
    assert.ok(second.kind === 'measured', JSON.stringify(second));
    assert.deepEqual(
      calls.map(({ version, cases }) => [version, ...cases]),
      [
        ['old', 'untried'],
        ['new', 'untried', 'stale'],
      ],
    );
    assert.equal(second.records.old.length, 6);
    assert.equal(second.records.new.length, 6);
  });
});
