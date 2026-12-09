// The inputs createAttemptPlans gives the retry that follows a guard hand-over: the Gauger's round in
// between, and the refused attempt's reason as the hand-over's. handBackInputOf's and retryInputOf's
// text is covered in hand-back-retry-input.test.ts; this is the planner passing them on.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import {
  failedBrewerAttempt,
  guardRefusedAttempt,
  guardRefusedOutcome,
  retriedAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededWithOutput,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { inOrder } from '../helpers/round-batch.ts';

const deadlineAt = '2026-10-17T13:00:00.000Z';
const START = 'c'.repeat(40);
const GAUGER_TIP = 'a'.repeat(40);
const worktree = (stepId: string, attempt: number) => ({
  repo: 'acme/api',
  path: join('/work', `${stepId}-${attempt}`),
  branch: `foedrum/12-1/${stepId}/${attempt}`,
  commit: START,
});

const begin: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'pale', reason: 'label' }),
];

/** implement#2 started as a retry in a fresh session, after the events of `before`. */
const retryAfter = (before: Event[]): Event[] => [
  ...begin,
  ...before,
  retriedAttempt('implement', 2),
  eventBuilders['step.started']({
    ...roundRef('implement', 2),
    at: '2026-10-15T13:00:00.000Z',
    session: {
      id: '0f8fad5b-d9cb-469f-a165-70867728950e',
      agent: 'claude_sub',
      worktree: worktree('implement', 2).path,
    },
    worktree: worktree('implement', 2),
  }),
];

/** The prompt of implement#2 once `events` happened. */
const promptAfter = async (events: Event[]): Promise<string> => {
  const loaded = loadRecipes({
    ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText(
          'pale',
          [
            brewerStep('gauge', 'gauger'),
            brewerStep('implement', 'cellarman'),
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
      },
    ],
    brewers: ['gauger', 'cellarman'].map((name) => ({
      path: `brewers/${name}.md`,
      text: brewerText(name, {
        output: { doc: 'brew.md', schema: 'outDoc' },
        tools: { allow: ['Read', 'Write'] },
        produces: 'commits',
        access: 'write',
        git: { commit: true },
        guards: name === 'cellarman' ? ['testsUnchanged'] : [],
        inputs: [{ name: 'order', from: 'order' }],
      }),
    })),
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Serve the logs from the checkout.',
    orderComments: async () => [],
    files: {
      read: () => ({ kind: 'text', text: '---\n{ "status": "done" }\n---\nDone.' }),
      makeFolder: () => undefined,
    },
    random: () => Buffer.alloc(32),
  });
  const ref = roundRef('implement', 2);
  return (await plans.plan({ ref, limits: plans.limits(ref) })).prompt;
};

/** The Cellarman's round refused by the guard under a route, then the Gauger's round that committed. */
const refusedThenGauged: Event[] = inOrder([
  scheduledAttempt('implement', 1, { from: 'taste', why: 'findings' }),
  startedAttempt('implement', 1, START),
  guardRefusedAttempt('implement', 1),
  scheduledAttempt('gauge', 1, { from: 'implement', why: 'failed' }),
  startedAttempt('gauge', 1, START),
  succeededWithOutput('gauge', 1, GAUGER_TIP, {
    status: 'done',
    summary: 'Moved two serveReady calls to checkout.path',
  }),
]);

describe('createAttemptPlans: the retry after a guard hand-over (ADR 0552)', () => {
  it("gives it the Gauger's round, its commit and its summary", async () => {
    const prompt = await promptAfter(retryAfter(refusedThenGauged));
    assert.match(prompt, /gauge#1/);
    assert.ok(prompt.includes(GAUGER_TIP), prompt);
    assert.ok(prompt.includes('Moved two serveReady calls to checkout.path'), prompt);
  });

  it("keeps the refusal's reason, no longer as an attempt that failed", async () => {
    const prompt = await promptAfter(retryAfter(refusedThenGauged));
    assert.ok(prompt.includes(guardRefusedOutcome.reason), prompt);
    assert.doesNotMatch(prompt, /The attempt before this one, implement#1, failed: /);
  });

  it('gives a plain retry after a failed attempt the old retry input alone: regression test', async () => {
    const prompt = await promptAfter(
      retryAfter([
        scheduledAttempt('implement', 1),
        startedAttempt('implement', 1, START),
        failedBrewerAttempt('implement', 1),
      ]),
    );
    assert.match(prompt, /The attempt before this one, implement#1, failed: ran out of turns/);
    assert.doesNotMatch(prompt, /now the Gauger's/);
  });
});
