// Who holds a bottle branch an earlier batch's name left (ADR 0507): the first push asks for the
// pull requests of any author, and only the newest of them says whether the tip is an ended
// batch's; the open effect's find asks for the Brewery's own only.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import {
  type FoundPullRequest,
  type PullRequestHost,
  pullRequestActions,
} from '../../src/engine/pull-request-actions.ts';
import { brewingToOpen, brewingToOpenAfter, OPENING_ACTION } from '../helpers/brewing-to-open.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';

const branch = 'foedrum/acme.brewery/12-1/acme.api';
const from = 'refs/heads/foedrum/12-1/implement/1';
const tip = 'e'.repeat(40);
const older = 'f'.repeat(40);
const pushKey = effectKey.encode({ batchId: '12-1', effect: 'push' });
const openKey = effectKey.encode({ batchId: '12-1', effect: 'pull_request' });
const urlOf = (n: number) => `https://github.com/acme/api/pull/${n}`;
const closedAt = (n: number, commit: string): FoundPullRequest => ({
  url: urlOf(n),
  open: false,
  commit,
});

/**
 * A code host that lists `own` pull requests of the Brewery's login, and `others` of any author only
 * when asked for any author, newest first; it records what each find asked.
 */
const setup = (own: FoundPullRequest[], others: FoundPullRequest[] = []) => {
  const asked: (boolean | undefined)[] = [];
  const replaces: string[] = [];
  const pushes: string[] = [];
  const host: PullRequestHost = {
    find: async (_repo, _head, _signal, anyAuthor) => {
      asked.push(anyAuthor);
      return anyAuthor === true ? [...others, ...own] : own;
    },
    open: async () => urlOf(99),
    body: async () => '',
    update: async () => {},
  };
  const actions = pullRequestActions({
    brewery: 'acme/brewery',
    repositories: [
      {
        repo: 'acme/api',
        base: 'main',
        push: fakeBranchPush({
          remoteTip: async () => tip,
          push: async (commit) => {
            pushes.push(commit);
          },
          replace: async (commit, _branch, expected) => {
            replaces.push(`${commit} over ${expected}`);
          },
        }),
      },
    ],
    host,
    orderTitle: async () => 'Add a --json flag',
    visibility: () => 'public',
  });
  return { actions, asked, replaces, pushes };
};

describe('pullRequestActions: who holds the branch the first push finds (ADR 0507)', () => {
  it("asks the host for the pull requests of any author, and leaves a person's open pull request its branch", async () => {
    const person: FoundPullRequest = { url: urlOf(5), open: true, commit: tip };
    const { actions, asked, replaces, pushes } = setup([], [person]);
    actions.due(brewingToOpen(), OPENING_ACTION);
    assert.deepEqual(await actions.target.apply(pushKey), {
      branch,
      commit: FAKE_COMMIT,
      from,
      held: { tip, pullRequest: urlOf(5) },
    });
    assert.deepEqual(asked, [true]);
    assert.deepEqual([...replaces, ...pushes], []);
  });

  it('takes the newest pull request to say whether the tip is an ended batch’s, not any closed one that ended at it', async () => {
    // Pull request 8 is the newest and ended at another tip; pull request 3 ended at the tip.
    const { actions, replaces } = setup([closedAt(8, older), closedAt(3, tip)]);
    actions.due(brewingToOpen(), OPENING_ACTION);
    const result = (await actions.target.apply(pushKey)) as { held?: unknown };
    assert.deepEqual(result.held, { tip, pullRequest: urlOf(8) });
    assert.deepEqual(replaces, []);
  });

  it('pushes over the tip when the newest closed pull request ended at it, though an older one ended elsewhere', async () => {
    const { actions, replaces } = setup([closedAt(8, tip), closedAt(3, older)]);
    actions.due(brewingToOpen(), OPENING_ACTION);
    const result = (await actions.target.apply(pushKey)) as { replaced?: string };
    assert.equal(result.replaced, tip);
    assert.deepEqual(replaces, [`${FAKE_COMMIT} over ${tip}`]);
  });

  describe('a tip an ended batch of this Brewery pushed with no pull request recorded', () => {
    /** An earlier batch that pushed `commit` to this branch, opened no pull request and was cancelled. */
    const pushedBy = (commit: string) => [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: '11-1', effect: 'push' }),
        result: { branch, commit, from },
      }),
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T15:00:00.000Z',
        batchId: '11-1',
        by: 'ann',
        via: 'terminal',
      }),
    ];

    it('is replaced, not held, though the newest pull request ended at another tip', async () => {
      const { actions, replaces, pushes } = setup([closedAt(8, older)]);
      actions.due(brewingToOpenAfter(pushedBy(tip)), OPENING_ACTION);
      const result = (await actions.target.apply(pushKey)) as { held?: unknown; replaced?: string };
      assert.equal(result.held, undefined);
      assert.equal(result.replaced, tip);
      assert.deepEqual(replaces, [`${FAKE_COMMIT} over ${tip}`]);
      assert.deepEqual(pushes, []);
    });

    it("is still held by a person's open pull request: regression test", async () => {
      const person: FoundPullRequest = { url: urlOf(5), open: true, commit: tip };
      const { actions, replaces } = setup([], [person]);
      actions.due(brewingToOpenAfter(pushedBy(tip)), OPENING_ACTION);
      const result = (await actions.target.apply(pushKey)) as { held?: unknown };
      assert.deepEqual(result.held, { tip, pullRequest: urlOf(5) });
      assert.deepEqual(replaces, []);
    });

    it('is not the tip when the ended batch pushed another commit, which the newest pull request holds: regression test', async () => {
      const { actions, replaces } = setup([closedAt(8, older)]);
      actions.due(brewingToOpenAfter(pushedBy('9'.repeat(40))), OPENING_ACTION);
      const result = (await actions.target.apply(pushKey)) as { held?: unknown };
      assert.deepEqual(result.held, { tip, pullRequest: urlOf(8) });
      assert.deepEqual(replaces, []);
    });
  });

  it("asks the open effect's find for the Brewery's own pull requests only", async () => {
    const person: FoundPullRequest = { url: urlOf(5), open: true, commit: tip };
    const { actions, asked } = setup([], [person]);
    const pushed = brewingToOpen(
      eventBuilders['effect.applied']({
        key: pushKey,
        result: { branch, commit: FAKE_COMMIT, from },
      }),
    );
    actions.due(pushed, OPENING_ACTION);
    assert.equal(await actions.target.find(openKey), undefined);
    assert.deepEqual(asked, [undefined]);
  });
});
