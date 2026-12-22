// What a follow-on lists as built when an attempt of its batch had no worktree, as a resumed
// session's has none: it names no repository. Folded events and a fake host; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { followOnIssueEffects } from '../../src/engine/follow-on-issues.ts';
import { eventBuilders } from '../helpers/events.ts';
import { finishedAttempt } from '../helpers/finished-attempt.ts';
import { ordered } from '../helpers/lens-events.ts';

const batchId = '12-1';
const at = '2026-12-22T12:00:00.000Z';
const pullRequest = 'https://github.com/acme/web/pull/31';
const output = { status: 'done', summary: 'Resumed work', assumptions: [] };

describe('a follow-on of a batch with an attempt that had no worktree', () => {
  it('lists nothing that attempt said it built', async () => {
    const ref = { batchId, stepId: 'audit', attempt: 1 };
    const worktree = {
      repo: 'acme/web',
      path: '/w/audit',
      branch: 'audit',
      commit: 'c'.repeat(40),
    };
    const state = fold([
      ...ordered(batchId, 12, 'pint'),
      ...finishedAttempt(batchId, 'implement', 1, { outcome: { kind: 'succeeded', output } }),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({ ...ref, at, worktree }),
      eventBuilders['step.finished']({
        ...ref,
        at,
        outcome: { kind: 'succeeded', output: {} },
        missing: [{ capability: 'A store of orders', file: 'src/order.ts', line: 1 }],
      }),
      eventBuilders['batch.on_tap']({ batchId, pullRequests: [pullRequest] }),
      eventBuilders['pull_request.ended']({ batchId, pullRequest, state: 'merged' }),
    ]);
    const bodies: string[] = [];
    const effects = followOnIssueEffects({
      brewery: 'acme/brewery',
      host: {
        findIssue: async () => undefined,
        openIssue: async (_repo, _title, body) => bodies.push(body),
        createLabel: async () => {},
        milestone: async () => undefined,
      },
    });
    const [key] = effects.due(state, batchId);
    assert.ok(key !== undefined, 'no follow-on is due');
    await effects.target.apply(effectKey.encode(key), new AbortController().signal);
    const [body = ''] = bodies;
    assert.match(body, /No step said what it built/);
    assert.doesNotMatch(body, /Resumed work/);
  });
});
