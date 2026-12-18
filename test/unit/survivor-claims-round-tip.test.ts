// Where a survivor claim finds the round's own commit (#1931): the tip of the Gauger's branch. When
// the engine cannot tell it, or cannot read the claimed file there, the claim is judged at the
// commit Brett tested, so a failure of git never moves a claim to a commit nobody read.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { HEAD, T0 } from '../helpers/brett-mutated.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  claim,
  claimEvents,
  claimGitWith,
  claimsOver,
  GAUGE,
  GAUGE_BRANCH,
  GAUGER_TIP,
  gaugerAnswering,
  killsSubtractionAt,
  survivedAdd,
  TEST,
} from '../helpers/survivor-claims.ts';

const failing: GitResult = { code: 128, stdout: '', stderr: 'fatal: bad revision' };

/** `inner`, except that a call `refuses` answers as a git that could not read what it was asked. */
const refusing =
  (inner: Git, refuses: (args: readonly string[]) => boolean): Git =>
  (cwd, args, options) =>
    refuses(args) ? Promise.resolve(failing) : inner(cwd, args, options);

const judgedAtBretts = async (git: Git, events = claimEvents([survivedAdd])) => {
  const { end, opened, asked } = claimsOver({
    runner: gaugerAnswering([claim(TEST)]),
    events,
    git,
    runs: killsSubtractionAt(HEAD),
  });
  const ended = await end();
  return { ended, opened, asked };
};

describe('claimed, a round whose own commit cannot be told', () => {
  it('judges at Brett’s commit when the Gauger’s attempt ran in no worktree, and asks git for no branch', async () => {
    const unstarted = claimEvents([survivedAdd]).map((event) =>
      event.type === 'step.started' && event.stepId === GAUGE.stepId
        ? eventBuilders['step.started']({ ...GAUGE, at: T0 })
        : event,
    );
    const { ended, opened, asked } = await judgedAtBretts(
      claimGitWith({ changed: [TEST] }),
      unstarted,
    );
    assert.equal(ended.survivorAnswers?.[0]?.verdict.kind, 'killed');
    assert.deepStrictEqual(
      opened.map(({ commit }) => commit),
      [HEAD, HEAD],
    );
    assert.equal(
      asked.some((args) => args.some((arg) => arg.includes(GAUGE_BRANCH))),
      false,
    );
  });

  it('judges at Brett’s commit when git cannot read the Gauger’s branch, after asking for it', async () => {
    const { ended, opened, asked } = await judgedAtBretts(
      refusing(claimGitWith({ changed: [TEST] }), (args) =>
        args.some((arg) => arg.includes(GAUGE_BRANCH)),
      ),
    );
    assert.equal(ended.survivorAnswers?.[0]?.verdict.kind, 'killed');
    assert.deepStrictEqual(
      opened.map(({ commit }) => commit),
      [HEAD, HEAD],
    );
    assert.equal(
      asked.some((args) => args.some((arg) => arg.includes(GAUGE_BRANCH))),
      true,
    );
  });

  it('judges at Brett’s commit a file git cannot read at the round’s commit', async () => {
    const { ended, opened } = await judgedAtBretts(
      refusing(claimGitWith({ changed: [TEST] }), (args) =>
        args.some((arg) => arg === `${GAUGER_TIP}:${TEST}`),
      ),
    );
    assert.equal(ended.survivorAnswers?.[0]?.verdict.kind, 'killed');
    assert.deepStrictEqual(
      opened.map(({ commit }) => commit),
      [HEAD, HEAD],
    );
  });
});
