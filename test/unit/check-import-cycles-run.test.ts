// The import-cycle guard's command without the process, on the folders under
// test/fixtures/import-cycles/: ring/ holds a ring of three, one of which also loads a leaf outside
// it, with a tail, and a module that loads itself; single/ one ring of two; clean/ a module whose
// way back is an import type. The matching is tested in check-import-cycles.test.ts, and the real src/ is read by the
// guard step of `npm run check`.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { exitCodeWhenMain, runCycleGuard } from '../../scripts/check-import-cycles.ts';

const fixtures = join(import.meta.dirname, '..', 'fixtures', 'import-cycles');

const guard = (folder: string) => {
  const written: string[] = [];
  const code = runCycleGuard(join(fixtures, folder), (text) => written.push(text));
  return { code, lines: written.join('').split('\n').slice(0, -1) };
};

describe('runCycleGuard', () => {
  it('exits 0 and writes nothing when the only way back is an import type', () => {
    assert.deepEqual(guard('clean'), { code: 0, lines: [] });
  });

  it('exits 1 for one ring alone', () => {
    assert.deepEqual(guard('single'), {
      code: 1,
      lines: [
        'src/a.ts and src/b.ts load each other: move what one of them needs into a module none of them loads, or import it with import type when it is only a type (ADR 1861)',
        'src/a.ts:1 loads src/b.ts',
        'src/b.ts:1 loads src/a.ts',
      ],
    });
  });

  it('exits 1 with a line per ring naming its modules, then a line per edge inside it', () => {
    const { code, lines } = guard('ring');
    assert.equal(code, 1);
    assert.equal(lines.length, 6);
    assert.match(lines[0] ?? '', /^src\/a\.ts, src\/c\.ts and src\/inner\/b\.ts load each other: /);
    assert.deepEqual(lines.slice(1, 4), [
      'src/a.ts:1 loads src/inner/b.ts',
      'src/c.ts:3 loads src/a.ts',
      'src/inner/b.ts:2 loads src/c.ts',
    ]);
    assert.match(lines[4] ?? '', /^src\/x\.ts loads itself: /);
    assert.equal(lines[5], 'src/x.ts:1 loads src/x.ts');
  });
});

describe('exitCodeWhenMain', () => {
  it('does nothing when the file is imported', () => {
    const written: string[] = [];
    assert.equal(
      exitCodeWhenMain(false, join(fixtures, 'ring'), (text) => written.push(text)),
      undefined,
    );
    assert.deepEqual(written, []);
  });

  it('runs the guard when the file is the script run', () => {
    const written: string[] = [];
    assert.equal(
      exitCodeWhenMain(true, join(fixtures, 'ring'), (text) => written.push(text)),
      1,
    );
    assert.notDeepEqual(written, []);
  });
});
