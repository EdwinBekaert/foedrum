// What the leftovers issue reads of an attempt that made no worktree of its own. One that resumed a
// session ran in that session's worktree, so its repository is that one (#2148); any other names
// none. Folded events and the Brewery's marks on a fake GitHub API; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { ordered } from '../helpers/lens-events.ts';
import { mutantsHost } from '../helpers/mutants-host.ts';

const batchId = '12-1';
const at = '2026-12-22T12:00:00.000Z';
const pullRequest = 'https://github.com/acme/web/pull/31';
const output = { status: 'done', summary: 'Resumed work', assumptions: [] };
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['implement', 'acceptance', 'audit'], pullRequests: [pullRequest] }),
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
  const github = mutantsHost();
  const effects = mutantsCapEffects({ host: github.host, recipes, subOrderLines: 1500 });
  for (const key of effects.due(state, batchId)) {
    await effects.target.apply(effectKey.encode(key), new AbortController().signal);
  }
  return Object.entries(github.api.issues).flatMap(([repo, issues]) =>
    issues.map(({ body = '' }) => ({ repo, body })),
  );
};

const missing = [{ capability: 'A store of orders', file: 'src/order.ts', line: 1 }];

describe('the leftovers issue of a batch with a resumed attempt (#2148)', () => {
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
});
