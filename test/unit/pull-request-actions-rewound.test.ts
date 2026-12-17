// The openPullRequest action and a task tree that is no attempt branch: the text of a mixed change
// can never be taken off a rewind's commit, so the stop asks nothing there and the pull request goes
// on as it always did. A fake push, host and evaluation host; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { changesKey } from '../../src/engine/evaluate-effects.ts';
import type { EvaluationHost } from '../../src/engine/evaluate-text.ts';
import { pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import { brewingToOpen, OPENING_ACTION } from '../helpers/brewing-to-open.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { ACCEPTANCE, CORRECTNESS } from '../helpers/text-comparison.ts';

const CODE = 'src/engine/route.ts';
const REWOUND = 'f'.repeat(40);
const ATTEMPT = 'refs/heads/foedrum/12-1/implement/1';

const actions = pullRequestActions({
  brewery: 'acme/brewery',
  repositories: [{ repo: 'acme/api', base: 'main', push: fakeBranchPush() }],
  host: {
    find: async () => [],
    open: async () => 'https://github.com/acme/api/pull/9',
    body: async () => '',
    update: async () => {},
  },
  orderTitle: async () => 'Improve the lenses and the router',
  visibility: () => 'public',
  evaluation: { run: async () => ({ issue: 31 }), open: async () => true } satisfies EvaluationHost,
});

/** A batch whose change of text and code was read at `revision`, with its task tree `rewound` or not. */
const stateAt = (revision: string, rewound: boolean) => {
  const state = brewingToOpen(
    eventBuilders['effect.applied']({
      key: effectKey.encode(changesKey('12-1', revision)),
      result: {
        since: 'e'.repeat(40),
        commit: FAKE_COMMIT,
        files: [CORRECTNESS, ACCEPTANCE, CODE],
      },
    }),
  );
  const batch = state.batches.get('12-1');
  assert.ok(batch !== undefined);
  if (!rewound) return state;
  const taskTree = { kind: 'rewound', shas: { 'acme/api': REWOUND } } as const;
  return { ...state, batches: new Map([['12-1', { ...batch, taskTree }]]) };
};

describe('the openPullRequest action: a task tree that is no attempt branch', () => {
  it('asks nothing of a rewind’s commit, though its change holds text and code', () => {
    const ending = actions.ending(stateAt(REWOUND, true), OPENING_ACTION);
    assert.notEqual(ending.kind, 'needs_input', JSON.stringify(ending));
  });

  it('asks the same change on an attempt branch', () => {
    const ending = actions.ending(stateAt(ATTEMPT, false), OPENING_ACTION);
    assert.equal(ending.kind, 'needs_input', JSON.stringify(ending));
  });
});
