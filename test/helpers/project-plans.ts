// The attempt plans over the shelf of a project's load, for the tests of what a project's files
// hold a batch to. The order's text, git and, unless a test reads real ones, the files are fakes.

import { join } from 'node:path';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { AttemptPlansOptions } from '../../src/brewers/attempt-plans-options.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepBrewers } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import { claudeModels } from './models.ts';

export const APP = 'owner/app';
export const SITE = 'owner/site';
export const HEAD = 'd'.repeat(40);
export const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
export const WORKTREE = join('/work', 'attempt-1');

export const fakeFiles: NonNullable<AttemptPlansOptions['files']> = {
  read: () => ({ kind: 'text', text: '# Plan' }),
  makeFolder: () => {},
};

/** The plans over `events` and `brewers` of a Brewery of APP and SITE, with `options` on top. */
export const plansOver = (
  events: readonly Event[],
  brewers: StepBrewers,
  options: Partial<AttemptPlansOptions> = { files: fakeFiles },
) =>
  createAttemptPlans({
    state: () => fold([...events]),
    brewers,
    models: claudeModels({
      light: 'claude-haiku-5-5',
      standard: 'claude-sonnet-5-5',
      strong: 'claude-opus-5-5',
    }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    repositories: [
      { repo: APP, base: 'origin/main' },
      { repo: SITE, base: 'origin/main' },
    ],
    git: async () => ({ code: 0, stdout: `${HEAD}\n`, stderr: '' }),
    ...options,
  });

/** Plans attempt `attempt` of the step `stepId` of the batch `batchId`. */
export const planned = (
  plans: ReturnType<typeof plansOver>,
  stepId: string,
  batchId = 'b1',
  attempt = 1,
) => {
  const ref = { batchId, stepId, attempt };
  return plans.plan({ ref, limits: plans.limits(ref) });
};

/** The attempt `ref` scheduled and started in a worktree of APP at `worktree`. */
export const attemptStarted = (
  stepId: string,
  { batchId = 'b1', worktree = WORKTREE } = {},
): Event[] => [
  eventBuilders['step.scheduled']({ batchId, stepId }),
  eventBuilders['step.started']({
    batchId,
    stepId,
    session: { id: SESSION, agent: 'claude_sub', worktree },
    worktree: { repo: APP, path: worktree, branch: `foedrum/${batchId}/x/1`, commit: HEAD },
  }),
];

/** The batch b1 of an order of APP on `recipe`, its attempt of `stepId` started. */
export const startedOn = (recipe: string, stepId: string, worktree = WORKTREE): Event[] => [
  eventBuilders['batch.ordered']({ order: { issue: 7, repo: APP } }),
  recipeChosenBy.label({ recipe }),
  ...attemptStarted(stepId, { worktree }),
];
