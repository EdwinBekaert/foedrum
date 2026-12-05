// How a worktree is removed, from the state of its folder and its record (ADR 0021): one decision
// for each state, with and without a record under .git/worktrees/. Pure; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dirtyReason, type FolderState, removalOf } from '../../src/workspace/worktree-removal.ts';

const path = '/work/attempts/7-1';
const record = '/clone/.git/worktrees/7-1';

const NO_RECORD = 'no record under .git/worktrees/ points at it';
const FOREIGN = 'its .git file does not point at its record under the clone';
const DIRTY = 'it has uncommitted or untracked changes';

describe('removalOf', () => {
  describe('a clean folder', () => {
    it('is removed through git, with its record', () => {
      assert.deepEqual(removalOf({ path, record, state: 'clean' }), {
        kind: 'remove',
        path,
        record,
      });
    });

    it('is removed with no record to name, for the remover to find the folder by', () => {
      assert.deepEqual(removalOf({ path, record: undefined, state: 'clean' }), {
        kind: 'remove',
        path,
        record: undefined,
      });
    });
  });

  describe('a dirty folder', () => {
    it('stays, whatever its record says', () => {
      assert.deepEqual(removalOf({ path, record, state: 'dirty' }), {
        kind: 'keep',
        reason: DIRTY,
      });
      assert.deepEqual(removalOf({ path, record: undefined, state: 'dirty' }), {
        kind: 'keep',
        reason: DIRTY,
      });
    });
  });

  describe('a folder without its .git file', () => {
    it('is finished: the folder and the record go', () => {
      assert.deepEqual(removalOf({ path, record, state: 'no-git' }), {
        kind: 'finish',
        path,
        record,
      });
    });

    it('stays when no record points at it', () => {
      assert.deepEqual(removalOf({ path, record: undefined, state: 'no-git' }), {
        kind: 'keep',
        reason: NO_RECORD,
      });
    });
  });

  describe('a record without its folder', () => {
    it('is pruned, and only the record is named', () => {
      assert.deepEqual(removalOf({ path, record, state: 'gone' }), { kind: 'prune', record });
    });

    it('stays when there is no record either: nothing is left to prune', () => {
      assert.deepEqual(removalOf({ path, record: undefined, state: 'gone' }), {
        kind: 'keep',
        reason: NO_RECORD,
      });
    });
  });

  describe('a folder whose .git file names another git folder', () => {
    it('stays, so git never runs there', () => {
      assert.deepEqual(removalOf({ path, record, state: 'foreign' }), {
        kind: 'keep',
        reason: FOREIGN,
      });
      assert.deepEqual(removalOf({ path, record: undefined, state: 'foreign' }), {
        kind: 'keep',
        reason: FOREIGN,
      });
    });
  });

  describe('a folder nobody looked at', () => {
    it('stays, with or without a record', () => {
      assert.deepEqual(removalOf({ path, record, state: 'unchecked' }), {
        kind: 'keep',
        reason: NO_RECORD,
      });
      assert.deepEqual(removalOf({ path, record: undefined, state: 'unchecked' }), {
        kind: 'keep',
        reason: NO_RECORD,
      });
    });
  });

  it('removes only a clean folder, finishes only one without .git and prunes only a gone one', () => {
    const states: FolderState[] = ['clean', 'dirty', 'no-git', 'gone', 'foreign', 'unchecked'];
    assert.deepEqual(
      states.map((state) => [state, removalOf({ path, record, state }).kind]),
      [
        ['clean', 'remove'],
        ['dirty', 'keep'],
        ['no-git', 'finish'],
        ['gone', 'prune'],
        ['foreign', 'keep'],
        ['unchecked', 'keep'],
      ],
    );
  });
});

describe('dirtyReason', () => {
  it('says why a folder with changes stays', () => {
    assert.equal(dirtyReason('dirty'), DIRTY);
  });

  it('is undefined for any other state', () => {
    const others: FolderState[] = ['clean', 'no-git', 'gone', 'foreign', 'unchecked'];
    assert.deepEqual(
      others.map((state) => dirtyReason(state)),
      others.map(() => undefined),
    );
  });
});
