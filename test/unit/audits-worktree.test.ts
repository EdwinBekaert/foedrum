// The audits branch's worktree has one caller at a time: a stocktake's first attempt reads the
// last findings file there while another's report writes and commits one, and every open builds
// the worktree again. A fake worktree records its calls; no git runs.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { oneCallerAt } from '../../src/engine/audits-worktree.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';

const AUDITS = 'foedrum/audits/stocktake';
const OTHER = 'foedrum/learning/rules';

/** A worktree that logs each call and fails the call named in `failing`. */
const fakeWorktree = (failing?: 'open' | 'write' | 'read' | 'commit') => {
  const log: string[] = [];
  const answer = async <T>(call: string, value: T): Promise<T> => {
    log.push(call);
    if (call.split(' ')[0] === failing) throw new Error(`${call} failed`);
    return value;
  };
  const worktree: LearningWorktree = {
    open: (branch) => answer(`open ${branch}`, `/w/${branch}`),
    write: (path) => answer(`write ${path}`, undefined),
    read: (path) => answer(`read ${path}`, undefined),
    commit: (path) => answer(`commit ${path}`, 'c'.repeat(40)),
  };
  return { log, worktree };
};

/** Lets every call that can go on without waiting for another go on. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
};

describe('oneCallerAt: the worktree of one branch', () => {
  it('lets a second open wait until the first caller has committed what it wrote', async () => {
    const { log, worktree } = fakeWorktree();
    const shared = oneCallerAt(worktree, AUDITS);
    const writer = (async () => {
      const path = await shared.open(AUDITS);
      await shared.write(path, []);
      await settle();
      await shared.commit(path, 'message');
    })();
    const reader = (async () => {
      const path = await shared.open(AUDITS);
      await shared.read(path, 'acme.web/findings.json');
    })();
    await Promise.all([writer, reader]);
    assert.deepEqual(log, [
      `open ${AUDITS}`,
      `write /w/${AUDITS}`,
      `commit /w/${AUDITS}`,
      `open ${AUDITS}`,
      `read /w/${AUDITS}`,
    ]);
  });

  it('lets a third caller wait for the second, which waits for the first', async () => {
    const { log, worktree } = fakeWorktree();
    const shared = oneCallerAt(worktree, AUDITS);
    const readers = [1, 2, 3].map(async () => {
      const path = await shared.open(AUDITS);
      await settle();
      await shared.read(path, 'acme.web/findings.json');
    });
    await Promise.all(readers);
    assert.deepEqual(
      log,
      Array.from({ length: 3 }, () => [`open ${AUDITS}`, `read /w/${AUDITS}`]).flat(),
    );
  });

  for (const failing of ['open', 'write', 'read', 'commit'] as const) {
    it(`frees the branch when the ${failing} of the caller before it failed`, async () => {
      const { log, worktree } = fakeWorktree(failing);
      const shared = oneCallerAt(worktree, AUDITS);
      // A reader opens and reads; a writer opens, writes and commits.
      const first = (async () => {
        const path = await shared.open(AUDITS);
        if (failing === 'read') {
          await shared.read(path, 'file');
        } else {
          await shared.write(path, []);
          await shared.commit(path, 'message');
        }
      })();
      await assert.rejects(first, new RegExp(`^Error: ${failing} `));
      const second = shared.open(AUDITS).catch(() => undefined);
      await settle();
      assert.equal(log.filter((call) => call === `open ${AUDITS}`).length, 2, log.join(', '));
      await second;
    });
  }

  it('keeps the branch while the caller before it has written and not yet committed', async () => {
    const { log, worktree } = fakeWorktree();
    const shared = oneCallerAt(worktree, AUDITS);
    const path = await shared.open(AUDITS);
    await shared.write(path, []);
    const second = shared.open(AUDITS);
    await settle();
    assert.deepEqual(log, [`open ${AUDITS}`, `write /w/${AUDITS}`]);
    await shared.commit(path, 'message');
    await second;
    assert.equal(log.at(-1), `open ${AUDITS}`);
  });

  it('passes every other branch through, and leaves the held branch held by their paths', async () => {
    const { log, worktree } = fakeWorktree();
    const shared = oneCallerAt(worktree, AUDITS);
    const held = await shared.open(AUDITS);
    const other = await shared.open(OTHER);
    await shared.write(other, []);
    await shared.read(other, 'file');
    await shared.commit(other, 'message');
    const second = shared.open(AUDITS);
    await settle();
    assert.equal(log.filter((call) => call === `open ${AUDITS}`).length, 1, log.join(', '));
    await shared.commit(held, 'message');
    await second;
    assert.equal(log.filter((call) => call === `open ${AUDITS}`).length, 2);
  });
});
