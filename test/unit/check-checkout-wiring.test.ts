// What scripts/check.ts and scripts/test-changed.ts hand their mode and plan: the checkout reader of
// the real script and its composition with checkTestsFrom and changedTestsFrom, answered here without
// a git of its own.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { checkTestsIn, realCheckout } from '../../scripts/check.ts';
import { changedTestsIn } from '../../scripts/test-changed.ts';
import {
  checkoutOf,
  MERGE_BASE,
  ok,
  TYPESCRIPT,
  UNTRACKED,
  z,
} from '../helpers/affected-tests-checkout.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

// Commit ids of the test's own: the merge base and the base the mode is given differ.
const MERGE = `${'ab12cd'.repeat(6)}ef01`;
const SINCE = `${'34ef56'.repeat(6)}ab23`;
const WHERE = join('work', 'repo');

const checkout = checkoutOf(
  {
    'src/a.ts': 'export const a = 1;\n',
    'src/b.ts': 'export const b = 1;\n',
    'test/unit/a.test.ts': "import '../../src/a.ts';\n",
    'test/unit/b.test.ts': "import '../../src/b.ts';\n",
  },
  {
    [MERGE_BASE]: ok(`${MERGE}\n`),
    [`diff --name-only --no-renames -z ${MERGE}`]: ok(z('src/a.ts', 'src/b.ts')),
    [`diff --name-only --no-renames -z ${SINCE}`]: ok(z('src/b.ts')),
    [UNTRACKED]: ok(''),
    [TYPESCRIPT]: ok(z('src/a.ts', 'src/b.ts', 'test/unit/a.test.ts', 'test/unit/b.test.ts')),
  },
);

describe('checkTestsIn', () => {
  it('reaches the tests of the change since the base it is given, through the checkout it is given', async () => {
    assert.deepEqual(await checkTestsIn(WHERE, checkout)(SINCE), {
      kind: 'some',
      files: ['test/unit/b.test.ts'],
    });
  });

  it('reaches them since the merge base when it is given no base', async () => {
    assert.deepEqual(await checkTestsIn(WHERE, checkout)(), {
      kind: 'some',
      files: ['test/unit/a.test.ts', 'test/unit/b.test.ts'],
    });
  });
});

describe('changedTestsIn', () => {
  it('reaches the tests of the change since the base it is given, through the checkout it is given', async () => {
    assert.deepEqual(await changedTestsIn(WHERE, checkout)(SINCE, 'direct'), {
      kind: 'some',
      files: ['test/unit/b.test.ts'],
    });
  });
});

describe('changedTestsIn with the base the tip holds (ADR 1834)', () => {
  const MERGED = `${'cd34ab'.repeat(6)}0123`;
  const merging = checkoutOf(
    { 'src/a.ts': '', 'src/b.ts': '', 'test/unit/a.test.ts': "import '../../src/a.ts';\n" },
    {
      [`diff --name-only --no-renames -z ${SINCE}`]: ok(z('src/a.ts', 'src/b.ts')),
      [`diff --name-only --no-renames -z ${SINCE}...${MERGED}`]: ok(z('src/a.ts')),
      [`diff --name-only --no-renames -z ${MERGED}...${SINCE}`]: ok(''),
      [`diff --name-only --no-renames -z ${MERGED}`]: ok(z('src/b.ts')),
      [UNTRACKED]: ok(''),
      [TYPESCRIPT]: ok(z('src/a.ts', 'src/b.ts', 'test/unit/a.test.ts')),
    },
  );

  it('hands the merged base to the change it reads, so a file only main changed reaches no test', async () => {
    assert.deepEqual(await changedTestsIn(WHERE, merging)(SINCE, 'direct', MERGED), {
      kind: 'some',
      files: [],
    });
  });
});

describe('realCheckout', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('real-checkout');
  });
  afterEach(() => dir.remove());

  it('is the checkout at the folder it is given, which reads the files there', async () => {
    writeFileSync(join(dir.path, 'there.ts'), 'export const there = 1;\n');
    const { cwd, read } = await realCheckout(dir.path);
    assert.equal(cwd, dir.path);
    assert.equal(await read(join(dir.path, 'there.ts')), 'export const there = 1;\n');
  });
});
