// What `rebuildInputs` of createAttemptPlans refuses or leaves out, and the worktree it reads a file
// input in: the cases attempt-plans-rebuild.test.ts leaves out. The files are fakes.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const workRoot = join('/root');
const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const earlierSessionId = ['1a9fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const ref = { batchId: '12-1', stepId: 'implement', attempt: 1 };

/** The recipe `pale` with one brewer step `implement` whose brewer asks for `inputs`. */
const loadedWith = (inputs: { name: string; from: string }[], steps = ['implement']) => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText(
          'pale',
          steps.map((step) => brewerStep(step, 'cellarman')),
          { testFirst: false },
        ),
      },
    ],
    brewers: [{ path: 'brewers/cellarman.md', text: brewerText('cellarman', { inputs }) }],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

const events = (recipe: string, ended: boolean, started: Partial<Event> = {}): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe, reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
  eventBuilders['step.started']({ ...ref, ...started } as never),
  ...(ended ? [eventBuilders['step.finished']({ ...ref })] : []),
];

const plansOf = (
  all: Event[],
  loaded = loadedWith([{ name: 'notes', from: 'file:notes.md' }]),
  files: Record<string, OutDocRead> = {},
) => {
  const reads: string[] = [];
  const plans = createAttemptPlans({
    state: () => fold(all),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot,
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: {
      read: (file) => {
        reads.push(file);
        return files[file] ?? { kind: 'missing' };
      },
      makeFolder: () => {},
    },
  });
  return { plans, reads };
};

const session = { id: sessionId, agent: 'claude_sub' as const, worktree: join('/sessions', 'a') };
const worktree = {
  repo: 'acme/api',
  path: join('/work', 'implement-1'),
  branch: 'foedrum/12-1/implement/1',
  commit: 'c'.repeat(40),
};

describe('createAttemptPlans: rebuildInputs refuses an attempt it cannot rebuild', () => {
  const refusal = /is no finished attempt of a brewer's step that made its own worktree/;

  it('refuses an attempt of a batch the store does not hold', async () => {
    const { plans } = plansOf(events('pale', true, { session, worktree }));
    await assert.rejects(plans.rebuildInputs({ ...ref, batchId: '99-1' }), refusal);
  });

  it('refuses an attempt that has not finished', async () => {
    const { plans } = plansOf(events('pale', false, { session, worktree }));
    await assert.rejects(plans.rebuildInputs(ref), refusal);
  });

  it('refuses an attempt whose recipe has no brewer for its step', async () => {
    const { plans } = plansOf(events('ghost', true, { session, worktree }));
    await assert.rejects(plans.rebuildInputs(ref), refusal);
  });

  it('refuses an attempt that made no worktree of its own', async () => {
    const { plans, reads } = plansOf(events('pale', true, { session }));
    await assert.rejects(plans.rebuildInputs(ref), refusal);
    assert.deepEqual(reads, []);
  });

  it('refuses a resumed attempt, which made a worktree of its own too', async () => {
    const resumed = { ...session, resumes: earlierSessionId };
    const { plans, reads } = plansOf(events('pale', true, { session: resumed, worktree }));
    await assert.rejects(plans.rebuildInputs(ref), refusal);
    assert.deepEqual(reads, []);
  });
});

describe('createAttemptPlans: rebuildInputs refuses an input it cannot make as it was', () => {
  for (const from of [
    'plan',
    'release',
    'checks',
    'earlier-sections',
    'test-line',
    'test-changed',
    'learnings',
  ]) {
    it(`refuses a brewer that asks for an input from ${from}, naming it`, async () => {
      const loaded = loadedWith([
        { name: 'order', from: 'order' },
        { name: 'asked', from },
      ]);
      const { plans } = plansOf(events('pale', true, { session, worktree }), loaded);
      await assert.rejects(
        plans.rebuildInputs(ref),
        new RegExp(`^Error: the input "asked" is from ${from}, which a rebuild cannot make`),
      );
    });
  }
});

describe('createAttemptPlans: rebuildInputs, the steps of the recipe', () => {
  const inputs = [
    { name: 'order', from: 'order' },
    { name: 'polish', from: 'step:polish' },
  ];

  it('leaves out an input of a step the recipe does not have, as a fresh attempt does', async () => {
    const { plans } = plansOf(events('pale', true, { session, worktree }), loadedWith(inputs));
    const rebuilt = await plans.rebuildInputs(ref);
    assert.deepEqual(
      rebuilt.map(({ name }) => name),
      ['order'],
    );
  });

  it('fails an input of a step of the recipe that had no attempt succeeded when it started', async () => {
    const loaded = loadedWith(inputs, ['implement', 'polish']);
    const { plans, reads } = plansOf(events('pale', true, { session, worktree }), loaded);
    await assert.rejects(plans.rebuildInputs(ref), /needs the out doc of step polish/);
    assert.deepEqual(reads, []);
  });
});

describe('createAttemptPlans: rebuildInputs reads a file input in the worktree of the attempt', () => {
  it("reads it in the attempt's own worktree, not its session's", async () => {
    const files = {
      [join(worktree.path, 'notes.md')]: { kind: 'text', text: 'Notes of the worktree.' } as const,
      [join(session.worktree, 'notes.md')]: {
        kind: 'text',
        text: 'Notes of the session.',
      } as const,
    };
    const { plans } = plansOf(
      events('pale', true, { session, worktree }),
      loadedWith([{ name: 'notes', from: 'file:notes.md' }]),
      files,
    );
    const rebuilt = await plans.rebuildInputs(ref);
    assert.deepEqual(
      rebuilt.map(({ text }) => text),
      ['Notes of the worktree.'],
    );
  });
});
