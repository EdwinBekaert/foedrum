// Which repositories' recipe lists an attempt is given, and at which commits. Pure: plain data, no
// process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { otherRepositories, repositoriesListed } from '../../src/brewers/attempt-recipe-lists.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepBrewer, StepBrewers } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { APP, HEAD, SITE, WORKTREE } from '../helpers/project-plans.ts';

const FIRST_AT = '7'.repeat(40);
const SECOND_AT = '8'.repeat(40);
const sessionId = (n: number): string => `0f8fad5b-d9cb-469f-a165-70867728950${n}`;

const brewers = { building: () => ({ choices: [] }) } as unknown as StepBrewers;

/** A step that names a recipe for orders, reading through `lens` when one is given. */
const lister = (lens?: string): StepBrewer =>
  ({ choices: {}, ...(lens === undefined ? {} : { lens }) }) as unknown as StepBrewer;

/** Attempt `attempt` of plan, on session `attempt` unless it resumes one. */
const ran = (
  attempt: number,
  more: { resumes?: number; siteAt?: string; failed?: true },
): Event[] => {
  const ref = { batchId: 'b1', stepId: 'plan', attempt };
  const { resumes, siteAt, failed } = more;
  const scheduled = eventBuilders['step.scheduled']({
    ...ref,
    ...(attempt > 1 ? { retry: true as const } : {}),
  });
  const started = eventBuilders['step.started']({
    ...ref,
    session: {
      id: sessionId(resumes ?? attempt),
      agent: 'claude_sub',
      worktree: WORKTREE,
      ...(resumes === undefined ? {} : { resumes: sessionId(resumes) }),
    },
  });
  const finished = eventBuilders['step.finished']({
    ...ref,
    outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
  });
  return [
    scheduled,
    siteAt === undefined ? started : { ...started, bases: [{ repo: SITE, commit: siteAt }] },
    ...(failed ? [finished] : []),
  ];
};

const order: Event[] = [
  eventBuilders['batch.ordered']({ order: { issue: 22, repo: APP } }),
  recipeChosenBy.label({ recipe: 'breakdown', base: HEAD, projectFiles: true }),
];

const asked = (events: Event[], repositories: readonly { repo: string; base: string }[]) => {
  const state = fold([...order, ...events]);
  const batch = state.batches.get('b1');
  assert.ok(batch);
  return { options: { state: () => state, brewers, repositories }, batch };
};

const app = { repo: APP, base: 'main' };
const both = [app, { repo: SITE, base: 'main' }];

describe("the repositories' lists of an attempt", () => {
  it('takes the commits of the session a resumed attempt continues, not of an earlier session', () => {
    const { options, batch } = asked(
      [
        ...ran(1, { siteAt: FIRST_AT, failed: true }),
        ...ran(2, { siteAt: SECOND_AT, failed: true }),
        ...ran(3, { resumes: 2 }),
      ],
      both,
    );

    const ref = { batchId: 'b1', stepId: 'plan', attempt: 3 };
    const listed = repositoriesListed(options, lister(), batch, ref);

    assert.deepStrictEqual(listed?.[1], { repo: SITE, commit: SECOND_AT });
  });

  it('are one list, none per repository, in a Brewery of one repository', () => {
    const { options, batch } = asked(ran(1, {}), [app]);

    const ref = { batchId: 'b1', stepId: 'plan', attempt: 1 };

    assert.equal(repositoriesListed(options, lister(), batch, ref), undefined);
  });

  it('have no base of another repository read for a plan lens', () => {
    const { options, batch } = asked(ran(1, {}), both);
    const ref = { batchId: 'b1', stepId: 'plan', attempt: 1 };

    assert.deepStrictEqual(otherRepositories(options, lister('plan/scope'), batch, ref), []);
    // The same step without a plan lens reads the other repository's.
    assert.deepStrictEqual(otherRepositories(options, lister(), batch, ref), [SITE]);
  });
});
