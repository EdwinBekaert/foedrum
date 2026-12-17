// The effects the openPullRequest action adds for the stop of a mixed change (ADR 1896): the read of
// the change's files, which is kept per task tree, and when the action leaves the change alone: no
// recorded start, a push already in the ledger, a later round. A fake push and host, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { changesKey } from '../../src/engine/evaluate-effects.ts';
import type { State } from '../../src/engine/fold.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewingToOpen, OPENING_ACTION } from '../helpers/brewing-to-open.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { CORRECTNESS } from '../helpers/text-comparison.ts';

const CODE = 'src/engine/route.ts';
const url = 'https://github.com/acme/api/pull/9';
/** Where the batch started: the commit its first attempt's worktree was made at. */
const STARTED = 'd'.repeat(40);
const REVISION = 'refs/heads/foedrum/12-1/implement/1';

/** The action with an evaluation host that is never asked, over a push whose change touches `touched`. */
const actionsFor = (touched: readonly string[], seen: string[] = []) =>
  pullRequestActions({
    brewery: 'acme/brewery',
    repositories: [
      {
        repo: 'acme/api',
        base: 'main',
        push: fakeBranchPush({
          touchedFiles: async (since, commit) => {
            seen.push(`${since}..${commit}`);
            return [...touched];
          },
        }),
      },
    ],
    host: {
      find: async () => [],
      open: async () => url,
      body: async () => '',
      update: async () => {},
    },
    orderTitle: async () => 'Improve the lenses',
    visibility: () => 'public',
    evaluation: {
      run: async () => assert.fail('nothing was handed over'),
      open: async () => assert.fail('nothing waits'),
    },
  });

const keys = (state: State, actions: ReturnType<typeof actionsFor>): string[] =>
  actions.due(state, OPENING_ACTION).map((key) => effectKey.encode(key));

const scanned = effectKey.encode(changesKey('12-1', REVISION));
const pushed = effectKey.encode(pushKey('12-1'));
const opened = effectKey.encode(pullRequestKey('12-1'));

describe('the read of the files a change touches (ADR 1896)', () => {
  it('asks for it first, and reads the files from where the batch started to the tip of its task tree', async () => {
    const seen: string[] = [];
    const actions = actionsFor([CORRECTNESS, CODE], seen);
    assert.deepEqual(keys(brewingToOpen(), actions), [scanned]);
    const result = await actions.target.apply(scanned);
    assert.deepEqual(result, {
      since: STARTED,
      commit: FAKE_COMMIT,
      files: [CORRECTNESS, CODE],
    });
    assert.deepEqual(seen, [`${STARTED}..${FAKE_COMMIT}`]);
  });

  it('reads them from the base the batch merged last, when it merged one', async () => {
    const merged = 'e'.repeat(40);
    const mergeKey = effectKey.encode(
      baseMergeKey({ batchId: '12-1', stepId: 'implement', attempt: 1 }),
    );
    // The merge is the commit the task tree is at, so it is on the line to it.
    const state = brewingToOpen(
      eventBuilders['effect.applied']({
        key: mergeKey,
        result: { base: merged, merged: FAKE_COMMIT },
      }),
    );
    const seen: string[] = [];
    const actions = actionsFor([CORRECTNESS], seen);
    keys(state, actions);
    const result = await actions.target.apply(scanned);
    assert.deepEqual(result, { since: merged, commit: FAKE_COMMIT, files: [CORRECTNESS] });
    assert.deepEqual(seen, [`${merged}..${FAKE_COMMIT}`]);
  });

  it('is kept for the task tree it read: the read of another attempt’s tree does not stand for it', () => {
    const read = (revision: string) =>
      eventBuilders['effect.applied']({
        key: effectKey.encode(changesKey('12-1', revision)),
        result: { since: STARTED, commit: FAKE_COMMIT, files: [CORRECTNESS] },
      });
    // The task tree is attempt 1's: the read of attempt 2's tree leaves it to be read.
    const another = brewingToOpen(read('refs/heads/foedrum/12-1/implement/2'));
    assert.deepEqual(keys(another, actionsFor([])), [scanned]);
    // Its own read is in the ledger, and the text alone goes on to the push.
    const own = brewingToOpen(read(REVISION));
    assert.deepEqual(keys(own, actionsFor([])), [pushed, opened]);
  });

  it('leaves the change alone for a batch with no recorded start', () => {
    const state = brewingToOpen();
    const batch = state.batches.get('12-1');
    assert.ok(batch !== undefined);
    const unstarted: State = { ...state, batches: new Map([['12-1', { ...batch, starts: {} }]]) };
    assert.deepEqual(keys(unstarted, actionsFor([CORRECTNESS, CODE])), [pushed, opened]);
  });

  it('leaves the change alone once its push is in the ledger', () => {
    const state = brewingToOpen(
      eventBuilders['effect.applied']({
        key: pushed,
        result: {
          branch: 'foedrum/acme.brewery/12-1/acme.api',
          commit: FAKE_COMMIT,
          from: REVISION,
        },
      }),
    );
    assert.deepEqual(keys(state, actionsFor([CORRECTNESS, CODE])), [pushed, opened]);
  });

  it('leaves the change alone in a later round of the pull request', () => {
    const second: Event[] = [
      eventBuilders['effect.applied']({
        key: pushed,
        result: {
          branch: 'foedrum/acme.brewery/12-1/acme.api',
          commit: FAKE_COMMIT,
          from: REVISION,
        },
      }),
      eventBuilders['effect.applied']({ key: opened, result: url }),
      eventBuilders['step.finished']({
        batchId: '12-1',
        stepId: 'open-pull-request',
        outcome: { kind: 'succeeded', output: { pullRequest: url } },
      }),
      eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [url] }),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'implement',
        attempt: 2,
        deadlineAt: '2026-10-15T15:00:00.000Z',
        route: {
          from: 'open-pull-request',
          why: 'pull_request',
          pullRequest: url,
          head: FAKE_COMMIT,
        },
      }),
      eventBuilders['step.started']({
        batchId: '12-1',
        stepId: 'implement',
        attempt: 2,
        worktree: {
          repo: 'acme/api',
          path: '/work/acme.api/12-1/implement/2',
          branch: 'foedrum/12-1/implement/2',
          commit: FAKE_COMMIT,
        },
      }),
      eventBuilders['step.finished']({
        batchId: '12-1',
        stepId: 'implement',
        attempt: 2,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Fixed the test', assumptions: [] },
        },
      }),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'open-pull-request',
        attempt: 2,
        deadlineAt: '2026-10-15T16:00:00.000Z',
      }),
      eventBuilders['step.started']({ batchId: '12-1', stepId: 'open-pull-request', attempt: 2 }),
    ];
    // The first round's push is in the ledger, but the second's is not: only the round says so.
    const state = brewingToOpen(...second);
    const due = actionsFor([CORRECTNESS, CODE]).due(state, { ...OPENING_ACTION, attempt: 2 });
    assert.ok(due.length > 0);
    assert.ok(!due.some((key) => effectKey.encode(key).includes('evaluate')), JSON.stringify(due));
  });
});
