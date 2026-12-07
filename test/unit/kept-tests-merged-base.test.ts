// The test files a Taster's findings may name as the Gauger's are those of the base the batch has on
// the line to the Taster's tree, as the tests guard reads them: the base a merge of main brought
// in, not the one the batch started at. On a fake git and a fake test map.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keptTestsReader } from '../../src/checks/kept-tests-read.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { eventBuilders } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { orderedEvents } from '../helpers/rewind-events.ts';

const batchStart = 'a'.repeat(40);
const mainBase = 'b'.repeat(40);
const mergeCommit = 'd'.repeat(40);
const tasterStart = 'e'.repeat(40);
const ref = { batchId: '12-1', stepId: 'taste', attempt: 1 };
const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

const moduleMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'test.tap' },
        coverage: 'none',
      },
    ],
  },
};

const events: Event[] = [
  ...orderedEvents,
  ...attemptStartedAt('gauge', 1, batchStart),
  ...attemptStartedAt('implement', 1, tipOf(1)),
  // Main's merge into the batch's line, recorded for the Cellarman's attempt before the Taster's.
  eventBuilders['effect.applied']({
    key: effectKey.encode(baseMergeKey({ batchId: '12-1', stepId: 'implement', attempt: 1 })),
    result: { base: mainBase, merged: mergeCommit },
  }),
  ...attemptStartedAt('taste', 1, tasterStart),
];

/**
 * The reader on a git whose test files differ by base, and that says `ancestry` (git's exit code of
 * `merge-base --is-ancestor`) of the merge commit on the line to the Taster's tree.
 */
const setup = (ancestry: number) => {
  const calls: string[][] = [];
  const asked: string[] = [];
  const git: Git = async (_cwd, args) => {
    calls.push([...args]);
    if (args[0] === 'merge-base')
      return { code: ancestry, stdout: '', stderr: 'fatal: bad object\n' };
    if (args.includes('-r')) {
      return ok(args.at(-2) === mainBase ? 'test/main.test.mjs\0' : 'test/old.test.mjs\0');
    }
    return ok('');
  };
  const read = keptTestsReader({
    state: () => fold(events),
    provenOf: () => 'gauge',
    git,
    clone: (repo) => `/work/${repo}/clone`,
    testMap: async (_repo, commit) => {
      asked.push(commit);
      return moduleMap;
    },
    platform: 'linux',
  });
  return { read, calls, asked };
};

describe('the test files the Gauger’s findings may name, with main merged into the batch (ADR 0528)', () => {
  it('are the test files of the base the batch merged, when its merge is on the line to the Taster’s tree', async () => {
    const { read, calls, asked } = setup(0);
    const kept = await read(ref);
    assert.deepEqual(kept && [...kept.files], ['test/main.test.mjs']);
    assert.deepEqual(asked, [mainBase, tipOf(1)]);
    assert.deepEqual(calls[0], ['merge-base', '--is-ancestor', mergeCommit, tasterStart]);
  });

  it('are those of the batch’s start when its merge is not on that line: regression test', async () => {
    const { read, asked } = setup(1);
    const kept = await read(ref);
    assert.deepEqual(kept && [...kept.files], ['test/old.test.mjs']);
    assert.deepEqual(asked, [batchStart, tipOf(1)]);
  });

  it('are none known when git cannot say whether the merge is on that line', async () => {
    const { read } = setup(128);
    assert.equal(await read(ref), undefined);
  });
});
