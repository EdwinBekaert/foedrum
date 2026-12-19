// The pull request's section of unmeasured text reads the change from where the batch started. A
// fake push and host, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { State } from '../../src/engine/fold.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { type BranchPush, pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import { brewingToOpen, OPENING_ACTION } from '../helpers/brewing-to-open.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';

const BREWER = 'defaults/brewers/cellarman.md';
const url = 'https://github.com/acme/api/pull/9';
const opened = effectKey.encode(pullRequestKey('12-1'));

/** The body the pull request of `state` opens with, by default over a change of a brewer file. */
const bodyOf = async (
  state: State,
  touchedFiles: BranchPush['touchedFiles'] = async () => [BREWER],
  signal?: AbortSignal,
): Promise<string> => {
  const bodies: string[] = [];
  const actions = pullRequestActions({
    brewery: 'acme/brewery',
    repositories: [{ repo: 'acme/api', base: 'main', push: fakeBranchPush({ touchedFiles }) }],
    host: {
      find: async () => [],
      open: async (_repo, request) => {
        bodies.push(request.body);
        return url;
      },
      body: async () => '',
      update: async () => {},
    },
    orderTitle: async () => 'Improve the Cellarman',
    visibility: () => 'public',
  });
  actions.due(state, OPENING_ACTION);
  await actions.target.apply(opened, signal);
  return bodies[0] ?? '';
};

describe('the openPullRequest action: unmeasured text and where the batch started', () => {
  it('names the text of a batch with a recorded start, and none for a batch without one', async () => {
    const state = brewingToOpen();
    const batch = state.batches.get('12-1');
    assert.ok(batch !== undefined);
    const unstarted: State = { ...state, batches: new Map([['12-1', { ...batch, starts: {} }]]) };

    assert.ok((await bodyOf(state)).includes(BREWER));
    const body = await bodyOf(unstarted);
    assert.match(body, /^## How this was brewed$/m);
    assert.doesNotMatch(body, /not measured/i);
  });

  it('reads the unmeasured text from where the batch started to the commit it pushes', async () => {
    // The start of `brewingToOpen`'s batch, and the tip the fake push answers with.
    const start = 'd'.repeat(40);
    const body = await bodyOf(brewingToOpen(), async (since, commit) =>
      since === start && commit === FAKE_COMMIT ? [BREWER] : [],
    );

    assert.ok(body.includes(BREWER), body);
  });

  it("reads the unmeasured text under the signal of the step's deadline", async () => {
    const { signal } = new AbortController();
    const signals: (AbortSignal | undefined)[] = [];
    await bodyOf(
      brewingToOpen(),
      async (_since, _commit, given) => {
        signals.push(given);
        return [BREWER];
      },
      signal,
    );

    assert.equal(signals.length, 1);
    assert.equal(signals[0], signal);
  });
});
