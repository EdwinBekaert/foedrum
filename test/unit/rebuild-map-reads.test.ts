// The system map commits a plan records in `attempt.read` and the entries a rebuild finds by them
// (ADR 1797a): a plan names the commit of each entry its repositories input held, none for a brewer
// that reads no repositories, and a rebuild never takes another entry for one the log does not hold.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { attemptReadEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { mapEntryOf } from '../helpers/system-map.ts';

const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const ref = { batchId: '12-1', stepId: 'brew', attempt: 1 };
const path = join('/work', 'brew-1');
const mappedAt = 'a'.repeat(40);

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pale.jsonc',
      text: recipeText('pale', [brewerStep('brew', 'planner'), brewerStep('look', 'reader')], {
        testFirst: false,
      }),
    },
  ],
  brewers: [
    {
      path: 'brewers/planner.md',
      text: brewerText('planner', { inputs: [{ name: 'repositories', from: 'repositories' }] }),
    },
    {
      path: 'brewers/reader.md',
      text: brewerText('reader', { inputs: [{ name: 'order', from: 'order' }] }),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const started = (stepId: string): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
  eventBuilders['system.mapped']({
    repo: 'acme/api',
    commit: mappedAt,
    entry: mapEntryOf('api-now'),
  }),
  eventBuilders['step.scheduled']({ ...ref, stepId, deadlineAt }),
  eventBuilders['step.started']({
    ...ref,
    stepId,
    at: '2026-10-15T10:00:00.000Z',
    session: { id: sessionId, agent: 'claude_sub', worktree: path },
    worktree: { repo: 'acme/api', path, branch: 'foedrum/12-1/brew/1', commit: 'c'.repeat(40) },
  }),
];

const plansOf = (events: Event[]) =>
  createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    repositories: [
      { repo: 'acme/api', base: 'origin/main' },
      { repo: 'acme/web', base: 'origin/main' },
    ],
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.alloc(16, 1),
  });

describe('a plan records the system map commits its prompt held', () => {
  it('names the commit of each mapped repository of its repositories input, and none for a repository with no entry', async () => {
    const events = started('brew');
    const plans = plansOf(events);
    const { read } = await plans.plan({ ref, limits: plans.limits(ref) });
    assert.deepEqual(read?.maps, [{ repo: 'acme/api', commit: mappedAt }]);
  });

  it('names none for a brewer that reads no repositories, though the map holds an entry', async () => {
    const events = started('look');
    const plans = plansOf(events);
    const stepRef = { ...ref, stepId: 'look' };
    const { read } = await plans.plan({ ref: stepRef, limits: plans.limits(stepRef) });
    assert.ok(read !== undefined);
    assert.ok(!('maps' in read), JSON.stringify(read));
  });
});

describe('a rebuild holds the map entries the original named', () => {
  /** brew#1 recorded reading the entry of acme/api at `commit`, and finished. */
  const rebuilt = (commit: string) => {
    const events = [
      ...started('brew'),
      attemptReadEvent({
        ...ref,
        at: '2026-10-15T11:00:00.000Z',
        inputs: [{ name: 'repositories', digest: 'd'.repeat(64) }],
        maps: [{ repo: 'acme/api', commit }],
      }),
      eventBuilders['step.finished']({ ...ref, at: '2026-10-15T11:00:00.000Z' }),
    ];
    return plansOf(events).rebuildInputs(ref);
  };

  it('holds the entry recorded at that commit', async () => {
    const [repositories] = await rebuilt(mappedAt);
    assert.match(repositories?.text ?? '', /publishes `api-now` \(npm\)/);
  });

  it('holds no entry for a commit the log never recorded, though another entry stands for the repository', async () => {
    const [repositories] = await rebuilt('f'.repeat(40));
    assert.match(repositories?.text ?? '', /^- acme\/api, base origin\/main: /m);
    assert.doesNotMatch(repositories?.text ?? '', /api-now|publishes/);
  });
});
