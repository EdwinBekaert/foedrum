// The shell's decisions after a test-changed run (ADR 0541): the git call, the LCOV read and what a
// failure of either prints, which never changes the run's exit code.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { untestedChangedLines, untestedReport } from '../../scripts/test-changed/core.ts';

const ROOT = '/work/repo';
const BASE = 'a'.repeat(40);
const LCOV = `SF:${ROOT}/src/a.ts\nDA:1,1\nDA:2,0\nend_of_record\n`;
const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,0 +2,1 @@',
  '+added',
  '',
].join('\n');

const gitSaying =
  (code: number | null, stdout: string, stderr = '') =>
  async (args: string[]) => {
    calls.push(args);
    return { code, stdout, stderr };
  };
let calls: string[][] = [];

const reading = (text: string) => async () => text;
const failing = (code: string, message: string) => async () => {
  throw Object.assign(new Error(message), { code });
};

describe('untestedReport prints the changed lines no test ran after a run (ADR 0541)', () => {
  it('asks git for the change since the base with the options green pins and no pathspec', async () => {
    calls = [];
    await untestedReport({
      base: BASE,
      root: ROOT,
      git: gitSaying(0, DIFF),
      readLcov: reading(LCOV),
    });
    assert.deepEqual(calls, [
      [
        '-c',
        'core.quotePath=false',
        'diff',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--text',
        '--no-renames',
        '--unified=0',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        BASE,
        '--',
      ],
    ]);
  });

  it('prints the untested lines of the diff against the LCOV', async () => {
    assert.equal(
      await untestedReport({
        base: BASE,
        root: ROOT,
        git: gitSaying(0, DIFF),
        readLcov: reading(LCOV),
      }),
      '1 changed line no test runs, all in src/a.ts: line 2\n',
    );
  });

  it('prints nothing for a run that wrote no LCOV, where the diff has an added line', async () => {
    assert.equal(
      await untestedReport({
        base: BASE,
        root: ROOT,
        git: gitSaying(0, DIFF),
        readLcov: failing('ENOENT', 'no such file'),
      }),
      '',
    );
  });

  it('says in one line that an LCOV it cannot read is not read, and does not throw', async () => {
    assert.equal(
      await untestedReport({
        base: BASE,
        root: ROOT,
        git: gitSaying(0, DIFF),
        readLcov: failing('EACCES', 'permission denied'),
      }),
      'The changed lines no test ran could not be read: permission denied\n',
    );
  });

  it('says in one line that an LCOV cut off partway is not read, and names the added lines for an empty one (#1344)', async () => {
    const cut = `SF:${ROOT}/src/a.ts\nDA:1,1\nDA:2,\n`;
    assert.equal(
      await untestedReport({
        base: BASE,
        root: ROOT,
        git: gitSaying(0, DIFF),
        readLcov: reading(cut),
      }),
      'The changed lines no test ran could not be read: the LCOV is not read: its line 3 is not LCOV\n',
    );
    assert.equal(
      await untestedReport({
        base: BASE,
        root: ROOT,
        git: gitSaying(0, DIFF),
        readLcov: reading(' \n'),
      }),
      '1 changed line no test runs, all in src/a.ts: line 2\n',
    );
  });

  it('says in one line that a failed git diff is not read, and does not throw', async () => {
    assert.equal(
      await untestedReport({
        base: BASE,
        root: ROOT,
        git: gitSaying(128, '', 'fatal: bad object second line \r\n here\n'),
        readLcov: reading(LCOV),
      }),
      'The changed lines no test ran could not be read: git diff failed: fatal: bad object second line here\n',
    );
  });

  it('says in one line that a git that could not start is not read', async () => {
    assert.equal(
      await untestedReport({
        base: BASE,
        root: ROOT,
        git: async () => {
          throw 'spawn failed';
        },
        readLcov: reading(LCOV),
      }),
      'The changed lines no test ran could not be read: spawn failed\n',
    );
  });
});

describe('untestedChangedLines looks a file up in the case green does (ADR 0541)', () => {
  // The LCOV names the file in the case a test imported it; git tracks it in another.
  const lcov = `SF:${ROOT}/src/Checks/x.ts\nDA:2,0\nend_of_record\n`;
  const diff = DIFF.replaceAll('src/a.ts', 'src/checks/x.ts');

  it('finds a file the LCOV names in another case where the file system folds case', () => {
    assert.equal(
      untestedChangedLines({ lcov, diff, root: ROOT, foldCase: true }),
      '1 changed line no test runs, all in src/checks/x.ts: line 2\n',
    );
  });

  it('finds no file in another case where the file system keeps case', () => {
    assert.equal(untestedChangedLines({ lcov, diff, root: ROOT, foldCase: false }), '');
  });
});
