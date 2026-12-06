// The affected tests' shell on git's answers for one change, in place of the real git of the removed
// test/integration/affected-tests.test.ts (#1530): a commit, an unstaged edit, a deleted file and an
// untracked one. The answers are test/fixtures/git/affected-tests/change.json (see its README).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { affectedByChange } from '../../scripts/affected-tests.ts';
import { checkTestsFrom } from '../../scripts/check.ts';
import { changedTestsFrom } from '../../scripts/test-changed.ts';
import {
  checkoutOf,
  MERGE_BASE,
  ok,
  TYPESCRIPT,
  UNTRACKED,
} from '../helpers/affected-tests-checkout.ts';

interface Recording {
  worktree: Record<string, string>;
  answers: Record<
    'diffSinceMergeBase' | 'diffSinceLastCommit' | 'untracked' | 'typescript',
    string
  >;
}

const recorded: Recording = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '..', 'fixtures', 'git', 'affected-tests', 'change.json'),
    'utf8',
  ),
);

// Commit ids of the test's own: the answers do not name one.
const BASE = `${'ab12cd'.repeat(6)}ef01`;
const LAST_COMMIT = `${'34ef56'.repeat(6)}ab23`;
const WHERE = join('work', 'repo');

const diffSince = (commit: string) => `diff --name-only --no-renames -z ${commit}`;

const checkout = checkoutOf(recorded.worktree, {
  [MERGE_BASE]: ok(`${BASE}\n`),
  [diffSince(BASE)]: ok(recorded.answers.diffSinceMergeBase),
  [diffSince(LAST_COMMIT)]: ok(recorded.answers.diffSinceLastCommit),
  [UNTRACKED]: ok(recorded.answers.untracked),
  [TYPESCRIPT]: ok(recorded.answers.typescript),
});

describe('the affected tests on git’s answers for a committed, an unstaged, a deleted and an untracked change', () => {
  it('reaches the test files of the change since the base it is given (ADR 0242): regression test', async () => {
    // The commit that changed the format: its own change is left out.
    assert.deepEqual(await affectedByChange({ ...(await checkout(WHERE)), base: LAST_COMMIT }), {
      kind: 'some',
      files: ['test/unit/gone.test.ts', 'test/unit/new.test.ts', 'test/unit/order.test.ts'],
    });
  });

  it('reaches the test files of every kind of change since the merge base, and no other: regression test', async () => {
    assert.deepEqual(await affectedByChange(await checkout(WHERE)), {
      kind: 'some',
      files: [
        'test/unit/cli/format.test.ts',
        'test/unit/cli/status.test.ts',
        'test/unit/gone.test.ts',
        'test/unit/new.test.ts',
        'test/unit/order.test.ts',
      ],
    });
  });

  it("reaches only the test files closest to the change through test-changed's reader, for green (ADR 0540)", async () => {
    // cli/status.test.ts reaches the changed deep/format.ts only through status.ts, and
    // cli/format.test.ts imports it itself.
    assert.deepEqual(await changedTestsFrom(checkout, WHERE, BASE, 'direct'), {
      kind: 'some',
      files: [
        'test/unit/cli/format.test.ts',
        'test/unit/gone.test.ts',
        'test/unit/new.test.ts',
        'test/unit/order.test.ts',
      ],
    });
  });

  it("reaches only the test files closest to the change since the base test-changed's reader is given, not since the merge base", async () => {
    // Since the merge base cli/format.test.ts is reached too: only the base given leaves it out.
    assert.deepEqual(await changedTestsFrom(checkout, WHERE, LAST_COMMIT, 'direct'), {
      kind: 'some',
      files: ['test/unit/gone.test.ts', 'test/unit/new.test.ts', 'test/unit/order.test.ts'],
    });
  });

  it('reaches only the test files closest to the change since the base it is given, whatever base the checkout carries', async () => {
    // A checkout that names its own base (the merge base) must not win over the one given.
    const carrying = async (where: string) => ({ ...(await checkout(where)), base: BASE });
    assert.deepEqual(await changedTestsFrom(carrying, WHERE, LAST_COMMIT, 'direct'), {
      kind: 'some',
      files: ['test/unit/gone.test.ts', 'test/unit/new.test.ts', 'test/unit/order.test.ts'],
    });
  });

  it("reaches the whole chain through npm run check's reader, from the merge base with origin/main (ADR 0540)", async () => {
    // cli/status.test.ts reaches the changed deep/format.ts only through status.ts.
    assert.deepEqual(await checkTestsFrom(checkout, WHERE), {
      kind: 'some',
      files: [
        'test/unit/cli/format.test.ts',
        'test/unit/cli/status.test.ts',
        'test/unit/gone.test.ts',
        'test/unit/new.test.ts',
        'test/unit/order.test.ts',
      ],
    });
  });

  it("reaches the whole chain through npm run check's reader, from the base it is given", async () => {
    assert.deepEqual(await checkTestsFrom(checkout, WHERE, LAST_COMMIT), {
      kind: 'some',
      files: ['test/unit/gone.test.ts', 'test/unit/new.test.ts', 'test/unit/order.test.ts'],
    });
  });
});
