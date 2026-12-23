// What `rebuildInputs` of createAttemptPlans refuses or leaves out, and the worktree it reads a file
// input in: the cases attempt-plans-rebuild.test.ts leaves out. The files are fakes.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { orderEffects } from '../../src/engine/issue-claims.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { fakeGit } from '../helpers/attempt-worktrees.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const workRoot = join('/root');
const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const ref = { batchId: '12-1', stepId: 'implement', attempt: 1 };

/**
 * The recipe `pale` with one brewer step `implement` whose brewer asks for `inputs`, `fields` on top
 * of its brewer file.
 */
const loadedWith = (
  inputs: { name: string; from: string }[],
  steps = ['implement'],
  fields: Record<string, unknown> = {},
) => {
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
    brewers: [
      { path: 'brewers/cellarman.md', text: brewerText('cellarman', { inputs, ...fields }) },
    ],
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
  options: Partial<Parameters<typeof createAttemptPlans>[0]> = {},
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
    ...options,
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

  it('rebuilds a resumed attempt from the first attempt of its session, which made the worktree it ran in (ADR 1797c)', async () => {
    const resumedRef = { ...ref, attempt: 2 };
    const all = [
      ...events('pale', true, { session, worktree }),
      eventBuilders['step.scheduled']({ ...resumedRef, deadlineAt, retry: true }),
      eventBuilders['step.started']({
        ...resumedRef,
        session: { ...session, resumes: session.id },
      }),
      eventBuilders['step.finished']({ ...resumedRef }),
    ];
    const { plans } = plansOf(all, loadedWith([{ name: 'order', from: 'order' }]));
    const rebuilt = await plans.rebuildInputs(resumedRef);
    assert.deepEqual(
      rebuilt.map(({ name }) => name),
      ['order'],
    );
  });
});

describe('createAttemptPlans: rebuildInputs makes the inputs a fresh attempt reads from the state', () => {
  for (const from of [
    'plan',
    'release',
    'checks',
    'earlier-sections',
    'test-line',
    'test-changed',
    'older-tests',
  ]) {
    it(`does not refuse a brewer that asks for an input from ${from}, and leaves it out where the batch has none`, async () => {
      const loaded = loadedWith([
        { name: 'order', from: 'order' },
        { name: 'asked', from },
      ]);
      const { plans } = plansOf(events('pale', true, { session, worktree }), loaded);
      const rebuilt = await plans.rebuildInputs(ref);
      assert.deepEqual(
        rebuilt.map(({ name }) => name),
        ['order'],
      );
    });
  }

  it('makes the learnings input of a brewer that asks for it, whatever the original recorded', async () => {
    const loaded = loadedWith([
      { name: 'order', from: 'order' },
      { name: 'asked', from: 'learnings' },
    ]);
    const { plans } = plansOf(events('pale', true, { session, worktree }), loaded);
    const rebuilt = await plans.rebuildInputs(ref);
    assert.deepEqual(
      rebuilt.map(({ name, source }) => [name, source.kind]),
      [
        ['order', 'issue-body'],
        ['asked', 'learnings'],
      ],
    );
    assert.match(rebuilt[1]?.text ?? '', /^What the batches of the store handed over/);
  });
});

describe('createAttemptPlans: rebuildInputs makes the inputs the engine adds to the list of a brewer', () => {
  const asked = [{ name: 'order', from: 'order' }];
  const refusal = /^Error: the brewer "cellarman" gets inputs the engine adds to its list/;
  const rebuild = (fields: Record<string, unknown>) =>
    plansOf(
      events('pale', true, { session, worktree }),
      loadedWith(asked, ['implement'], fields),
      {},
      { git: fakeGit().git },
    ).plans.rebuildInputs(ref);

  it('makes the change of a Taster, the step `implement` here, which reviews through a lens', async () => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/pale.jsonc',
          text: recipeText(
            'pale',
            [
              brewerStep('prior', 'writer'),
              brewerStep('implement', 'cellarman', {
                lens: 'diff/security',
                onFindings: { goto: 'prior', maxRounds: 1 },
              }),
              { action: 'openPullRequest' },
            ],
            { testFirst: false },
          ),
        },
      ],
      brewers: [
        writerFile('writer', { inputs: asked }),
        {
          path: 'brewers/cellarman.md',
          text: brewerText('cellarman', {
            inputs: asked,
            output: { doc: 'taste.md', schema: 'tasting' },
          }),
        },
      ],
      defaults: {
        lenses: [{ path: 'defaults/lenses/diff/security.md', text: 'Look at security.' }],
      },
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const { plans } = plansOf(
      events('pale', true, { session, worktree }),
      loaded,
      {},
      {
        git: fakeGit().git,
      },
    );
    const rebuilt = await plans.rebuildInputs(ref);
    assert.deepEqual(
      rebuilt.map(({ name }) => name),
      ['order', 'lens', 'change'],
    );
  });

  for (const [schema, doc] of [
    ['mutants', 'mutants.md'],
    ['fining', 'fine.md'],
    ['polishing', 'polish.md'],
  ]) {
    it(`makes the change of a brewer whose out doc is of the schema ${schema}`, async () => {
      const rebuilt = await rebuild({ output: { doc, schema } });
      assert.deepEqual(
        rebuilt.map(({ name }) => name),
        ['order', 'change'],
      );
    });
  }

  it("refuses a brewer that reads the Brewery's rules", async () => {
    await assert.rejects(rebuild({ houseYeast: true }), refusal);
  });

  it('rebuilds a brewer with a plain out doc and no rules', async () => {
    const rebuilt = await rebuild({ houseYeast: false });
    assert.deepEqual(
      rebuilt.map(({ name }) => name),
      ['order'],
    );
  });
});

describe("createAttemptPlans: rebuildInputs gives a claimed order's input its Brewery issue", () => {
  const breweryIssue = 19;
  const claimed = [
    eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12, repo: 'acme/web' },
      routeBy: deadlineAt,
    }),
    ...events('pale', true, { session, worktree }).slice(1),
    eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: '12-1', effect: orderEffects.open }),
      result: breweryIssue,
    }),
  ];
  const sourceOf = async (all: Event[]) => {
    const { plans } = plansOf(all, loadedWith([{ name: 'order', from: 'order' }]));
    const [order] = await plans.rebuildInputs(ref);
    return order?.source;
  };

  it('names the Brewery issue the order was claimed on', async () => {
    assert.deepEqual(await sourceOf(claimed), { kind: 'issue-body', issue: 12, breweryIssue });
  });

  it('names none for an order that was not claimed', async () => {
    assert.deepEqual(await sourceOf(events('pale', true, { session, worktree })), {
      kind: 'issue-body',
      issue: 12,
    });
  });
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

  it('leaves out an input of a step of the recipe that had no attempt succeeded when it started', async () => {
    const loaded = loadedWith(inputs, ['implement', 'polish']);
    const { plans, reads } = plansOf(events('pale', true, { session, worktree }), loaded);
    const rebuilt = await plans.rebuildInputs(ref);
    assert.deepEqual(
      rebuilt.map(({ name }) => name),
      ['order'],
    );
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
