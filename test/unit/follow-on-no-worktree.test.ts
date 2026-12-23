// What a follow-on reads of an attempt that made no worktree of its own. One that resumed a session
// ran in that session's worktree, so its repository is that one (#2148); any other names none.
// Folded events and a fake host; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { followOnIssueEffects } from '../../src/engine/follow-on-issues.ts';
import type { Event } from '../../src/schemas/events.ts';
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

/**
 * Attempt 1 of `stepId`, which failed in its own worktree of acme/web, and attempt 2, which resumed
 * its session there, made none, and ended with `finished`.
 */
const resumedAttempt = (
  stepId: string,
  finished: Partial<Extract<Event, { type: 'step.finished' }>>,
): Event[] => {
  const first = { batchId, stepId, attempt: 1 };
  const second = { batchId, stepId, attempt: 2 };
  const session = {
    id: `${stepId}-session`,
    agent: 'claude_sub',
    worktree: `/w/${stepId}`,
  } as const;
  const worktree = {
    repo: 'acme/web',
    path: `/w/${stepId}`,
    branch: stepId,
    commit: 'c'.repeat(40),
  };
  return [
    eventBuilders['step.scheduled']({ ...first, deadlineAt: at }),
    eventBuilders['step.started']({ ...first, at, session, worktree }),
    eventBuilders['step.finished']({
      ...first,
      at,
      outcome: { kind: 'failed', retryable: true, reason: 'ran out of turns' },
    }),
    eventBuilders['step.scheduled']({ ...second, deadlineAt: at, retry: true }),
    eventBuilders['step.started']({
      ...second,
      at,
      session: { ...session, resumes: session.id },
    }),
    eventBuilders['step.finished']({ ...second, at, ...finished }),
  ];
};

/** The issues the effects open once the pull request of the batch of `events` merged. */
const filed = async (events: Event[]): Promise<{ repo: string; body: string }[]> => {
  const state = fold([
    ...ordered(batchId, 12, 'pint'),
    ...events,
    eventBuilders['batch.on_tap']({ batchId, pullRequests: [pullRequest] }),
    eventBuilders['pull_request.ended']({ batchId, pullRequest, state: 'merged' }),
  ]);
  const issues: { repo: string; body: string }[] = [];
  const effects = followOnIssueEffects({
    brewery: 'acme/brewery',
    host: {
      findIssue: async () => undefined,
      openIssue: async (repo, _title, body) => issues.push({ repo, body }),
      createLabel: async () => {},
      milestone: async () => undefined,
    },
  });
  for (const key of effects.due(state, batchId)) {
    await effects.target.apply(effectKey.encode(key), new AbortController().signal);
  }
  return issues;
};

const missing = [{ capability: 'A store of orders', file: 'src/order.ts', line: 1 }];

describe('a follow-on of a batch with a resumed attempt (#2148)', () => {
  it('files the capability a resumed attempt reported, in the repository it ran in', async () => {
    const issues = await filed(
      resumedAttempt('implement', { outcome: { kind: 'succeeded', output }, missing }),
    );
    assert.deepEqual(
      issues.map(({ repo }) => repo),
      ['acme/web'],
    );
  });

  it('files the item a resumed Taster attempt judged unmet, in the repository it ran in', async () => {
    const unmet = {
      file: 'src/flags.ts',
      line: 7,
      severity: 'minor',
      why: 'The item "add a --yaml flag" is not built',
      introduced: true,
      confidence: 0.9,
      unmet: 'missing',
    };
    const issues = await filed(
      resumedAttempt('acceptance', {
        outcome: {
          kind: 'succeeded',
          output: {
            status: 'done',
            summary: 'Tasted',
            assumptions: [],
            verdict: 'approve',
            findings: [unmet],
          },
        },
      }),
    );
    assert.deepEqual(
      issues.map(({ repo }) => repo),
      ['acme/web'],
    );
    assert.match(issues[0]?.body ?? '', /--yaml flag/);
  });

  it('lists what a resumed attempt said it built', async () => {
    const audit = { batchId, stepId: 'audit', attempt: 1 };
    const worktree = {
      repo: 'acme/web',
      path: '/w/audit',
      branch: 'audit',
      commit: 'c'.repeat(40),
    };
    const [issue] = await filed([
      ...resumedAttempt('implement', { outcome: { kind: 'succeeded', output } }),
      eventBuilders['step.scheduled']({ ...audit, deadlineAt: at }),
      eventBuilders['step.started']({ ...audit, at, worktree }),
      eventBuilders['step.finished']({
        ...audit,
        at,
        outcome: { kind: 'succeeded', output: {} },
        missing,
      }),
    ]);
    assert.match(issue?.body ?? '', /Resumed work/);
  });
});
