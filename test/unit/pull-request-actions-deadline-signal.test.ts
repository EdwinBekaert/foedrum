// Each effect of the openPullRequest action stops at its step's deadline: every call it makes
// while it reads the change gets the effect's signal. A fake push and host that record the signal
// of each call, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TEST_MAP_PATH } from '../../src/checks/test-map.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { State } from '../../src/engine/fold.ts';
import { pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import { brewingToOpen, OPENING_ACTION } from '../helpers/brewing-to-open.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';

/** The merge of the base on the line to the commit, which has the action ask git what is on it. */
const MERGE_COMMIT = 'c'.repeat(40);

const merged = (): State => {
  const state = brewingToOpen();
  const key = effectKey.encode(baseMergeKey({ batchId: '12-1', stepId: 'implement', attempt: 1 }));
  const result = { base: 'e'.repeat(40), merged: MERGE_COMMIT };
  return { ...state, effects: new Map([...state.effects, [key, result]]) };
};

interface Case {
  name: string;
  /** Which of the keys `due` gives is applied: the push or the changes first, then the pull request. */
  key: 0 | 1;
  run: 'apply' | 'find';
  /** With it the change's files are read before the first push. */
  evaluated?: true;
  /** What the remote's branch points at. */
  remote?: string;
  calls: readonly string[];
}

const CASES: readonly Case[] = [
  {
    name: 'the push',
    key: 0,
    run: 'apply',
    calls: [
      'baseTip',
      'changedLines',
      'commit',
      'fileAt',
      'isAncestor',
      'push',
      'remoteTip',
      'secretScan',
      'touchedFiles',
      'unmeasured',
    ],
  },
  {
    name: 'the look for a push already made',
    key: 0,
    run: 'find',
    remote: FAKE_COMMIT,
    calls: [
      'baseTip',
      'changedLines',
      'commit',
      'fileAt',
      'isAncestor',
      'remoteTip',
      'touchedFiles',
      'unmeasured',
    ],
  },
  {
    name: "the read of the change's files",
    key: 0,
    run: 'apply',
    evaluated: true,
    calls: ['commit', 'fileAt', 'isAncestor', 'touchedFiles'],
  },
  {
    name: 'the opening of the pull request',
    key: 1,
    run: 'apply',
    calls: ['commit', 'isAncestor', 'open', 'orderTitle', 'touchedFiles'],
  },
];

describe("the openPullRequest action: the signal of the step's deadline", () => {
  for (const { name, key, run, evaluated, remote, calls } of CASES) {
    it(`gives ${name} the signal of the step's deadline in every call`, async () => {
      const made: [name: string, signal: AbortSignal | undefined][] = [];
      const askedAbout: string[] = [];
      const answer = <T>(call: string, signal: AbortSignal | undefined, value: T): Promise<T> => {
        made.push([call, signal]);
        return Promise.resolve(value);
      };
      const push = fakeBranchPush({
        commit: (_revision, signal) => answer('commit', signal, FAKE_COMMIT),
        baseTip: (_base, signal) => answer('baseTip', signal, 'b'.repeat(40)),
        isAncestor: (commit, _of, signal) => {
          askedAbout.push(commit);
          return answer('isAncestor', signal, commit === MERGE_COMMIT);
        },
        remoteTip: (_branch, signal) => answer('remoteTip', signal, remote),
        push: (_commit, _branch, signal) => answer('push', signal, undefined),
        secretScan: (_base, _commit, signal) => answer('secretScan', signal, []),
        // A brewer file, a manifest and the test map: each has the action read more of the change.
        touchedFiles: (_since, _commit, signal) =>
          answer('touchedFiles', signal, [
            'defaults/brewers/cellarman.md',
            'package.json',
            TEST_MAP_PATH,
          ]),
        changedLines: (_since, _commit, signal) => answer('changedLines', signal, []),
        fileAt: (_commit, _path, signal) => answer('fileAt', signal, undefined),
      });
      const actions = pullRequestActions({
        brewery: 'acme/brewery',
        repositories: [
          {
            repo: 'acme/api',
            base: 'main',
            push,
            sensitivePaths: ['**'],
            unmeasured: (_since, _commit, signal) => answer('unmeasured', signal, []),
          },
        ],
        host: {
          find: async () => [],
          open: (_repo, _request, signal) =>
            answer('open', signal, 'https://github.com/acme/api/pull/9'),
          body: async () => '',
          update: async () => {},
        },
        orderTitle: (_order, signal) => answer('orderTitle', signal, 'Improve the Cellarman'),
        visibility: () => 'public',
        ...(evaluated
          ? { evaluation: { run: async () => ({ issue: 31 }), open: async () => false } }
          : {}),
      });
      const due = actions.due(merged(), OPENING_ACTION)[key];
      assert.ok(due !== undefined);
      const { signal } = new AbortController();

      await actions.target[run](effectKey.encode(due), signal);

      assert.deepEqual([...new Set(made.map(([call]) => call))].sort(), calls);
      assert.ok(askedAbout.includes(MERGE_COMMIT), 'the merge of the base was looked for');
      assert.deepEqual(
        made.filter(([, given]) => given !== signal).map(([call]) => call),
        [],
      );
    });
  }
});
