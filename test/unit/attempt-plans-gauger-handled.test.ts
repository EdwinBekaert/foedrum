// The route input createAttemptPlans gives the code round a Taster's findings sent back after the
// Gauger answered some of them: a brewer the tests guard binds reads those findings as
// answered, one without the guard as its own. routeOf's text is covered in
// route-input-gauger-handled.test.ts; this is the planner passing the guard on to it.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { roundRef } from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-17T13:00:00.000Z';
const worktree = (stepId: string, attempt: number) => ({
  repo: 'acme/api',
  path: join('/work', `${stepId}-${attempt}`),
  branch: `foedrum/12-1/${stepId}/${attempt}`,
  commit: 'c'.repeat(40),
});

const events: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'pale', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...roundRef('brew', 1), deadlineAt }),
  eventBuilders['step.started']({ at, ...roundRef('brew', 1), worktree: worktree('brew', 1) }),
  eventBuilders['step.finished']({
    at,
    ...roundRef('brew', 1),
    outcome: { kind: 'succeeded', output: null },
  }),
  eventBuilders['step.scheduled']({ ...roundRef('taste', 1), deadlineAt }),
  eventBuilders['step.started']({ at, ...roundRef('taste', 1), worktree: worktree('taste', 1) }),
  eventBuilders['step.finished']({
    at,
    ...roundRef('taste', 1),
    outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): Too bitter' },
    findings: {
      kept: [
        {
          file: 'src/add.mjs',
          line: 7,
          severity: 'major',
          why: 'the hops are not halved',
          introduced: true,
          confidence: 0.9,
        },
        {
          file: 'test/add.test.mjs',
          line: 2,
          severity: 'major',
          why: 'the check cannot fail',
          introduced: true,
          confidence: 0.9,
        },
      ],
      more: 0,
      ofGauger: [1],
    },
  }),
  eventBuilders['step.scheduled']({
    ...roundRef('brew', 2),
    deadlineAt,
    route: { from: 'taste', why: 'findings' },
  }),
  eventBuilders['step.started']({
    at,
    ...roundRef('brew', 2),
    session: { id: '0f8fad5b-d9cb-469f-a165-70867728950e', worktree: worktree('brew', 2).path },
    worktree: worktree('brew', 2),
  }),
];

/** The prompt of brew#2 when `brew` is a brewer with `guards`. */
const promptWith = async (guards: readonly string[]): Promise<string> => {
  const loaded = loadRecipes({
    ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText(
          'pale',
          [
            brewerStep('brew', 'kettle'),
            brewerStep('taste', 'brewmaster', {
              onBlocked: { findings: { goto: 'brew', maxRounds: 1 } },
            }),
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
      },
    ],
    brewers: [
      {
        path: 'brewers/kettle.md',
        text: brewerText('kettle', {
          output: { doc: 'brew.md', schema: 'outDoc' },
          tools: { allow: ['Read', 'Write'] },
          produces: 'commits',
          access: 'write',
          git: { commit: true },
          guards,
          inputs: [{ name: 'order', from: 'order' }],
        }),
      },
      {
        path: 'brewers/brewmaster.md',
        text: brewerText('brewmaster', {
          output: { doc: 'brew.md', schema: 'outDoc' },
          inputs: [{ name: 'order', from: 'order' }],
        }),
      },
    ],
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
    orderText: async () => 'Halve the hops.',
    orderComments: async () => [],
    files: {
      read: () => ({ kind: 'text', text: '---\n{ "status": "blocked" }\n---\nToo bitter.' }),
      makeFolder: () => undefined,
    },
    random: () => Buffer.alloc(32),
  });
  const ref = roundRef('brew', 2);
  return (await plans.plan({ ref, limits: plans.limits(ref) })).prompt;
};

describe('createAttemptPlans: the code round after the Gauger answered findings (ADR 0528)', () => {
  it('tells a brewer the tests guard binds that the Gauger has answered the findings on kept tests', async () => {
    const prompt = await promptWith(['testsUnchanged']);
    assert.match(prompt, /which the Gauger has answered, so leave them as they are:/);
    assert.match(prompt, /- major in test\/add\.test\.mjs:2: the check cannot fail/);
  });

  it('leaves that out for a brewer without the guard: regression test', async () => {
    const prompt = await promptWith([]);
    assert.doesNotMatch(prompt, /the Gauger has answered/);
    assert.match(prompt, /so they are yours/);
  });
});
