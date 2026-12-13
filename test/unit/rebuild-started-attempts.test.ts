// The batch a rebuild reads as it stood when the original started (ADR 1797a): an attempt that had
// started and not finished is a started attempt there, whatever became of it since, and one that
// was only scheduled, or started later, is not there. The checks input shows which: it holds the
// latest attempt of each step that finished on the commit the original started at.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { digestOf } from '../helpers/digest.ts';
import { attemptReadEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const head = 'c'.repeat(40);
const hour = (h: number) => `2026-10-15T${String(h).padStart(2, '0')}:00:00.000Z`;
const ref = { batchId: '12-1', stepId: 'brew', attempt: 1 };

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pale.jsonc',
      text: recipeText('pale', [brewerStep('green', 'sampler'), brewerStep('brew', 'sampler')], {
        testFirst: false,
      }),
    },
  ],
  brewers: [
    {
      path: 'brewers/sampler.md',
      text: brewerText('sampler', {
        inputs: [
          { name: 'order', from: 'order' },
          { name: 'checks', from: 'checks' },
        ],
      }),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const green = (attempt: number) => ({ batchId: '12-1', stepId: 'green', attempt });

/** green#`attempt` started at hour `from` on `head` and, with `to`, finished with a passing check. */
const check = (attempt: number, from: number, to?: number): Event[] => [
  eventBuilders['step.scheduled']({ ...green(attempt), deadlineAt }),
  eventBuilders['step.started']({
    ...green(attempt),
    at: hour(from),
    worktree: {
      repo: 'acme/api',
      path: join('/work', `green-${attempt}`),
      branch: `foedrum/12-1/green/${attempt}`,
      commit: head,
    },
  }),
  ...(to === undefined
    ? []
    : [
        eventBuilders['step.finished']({
          ...green(attempt),
          at: hour(to),
          readings: [
            {
              result: 'exited',
              durationMs: 0,
              check: 'test',
              command: 'npm test',
              exitCode: 0,
              tail: '',
            },
          ],
        }),
      ]),
];

const ordered = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
];

/**
 * brew#1 starts at hour 10 on the batch `before`; `after` happens once it finished. The inputs the
 * fresh attempt read, and those its rebuild makes.
 */
const replay = async (before: Event[], after: Event[]) => {
  const events = [
    ...ordered(),
    ...before,
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({
      ...ref,
      at: hour(10),
      session: { id: sessionId, agent: 'claude_sub', worktree: join('/work', 'brew-1') },
      worktree: {
        repo: 'acme/api',
        path: join('/work', 'brew-1'),
        branch: 'foedrum/12-1/brew/1',
        commit: head,
      },
    }),
  ];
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
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.alloc(16, 1),
  });
  const fresh = await plans.plan({ ref, limits: plans.limits(ref) });
  events.push(
    attemptReadEvent({ ...ref, at: hour(11), ...fresh.read }),
    eventBuilders['step.finished']({ ...ref, at: hour(11) }),
    ...after,
  );
  return { fresh, rebuilt: await plans.rebuildInputs(ref) };
};

const digestsOf = (inputs: readonly { name?: string; text: string }[]) =>
  inputs.flatMap(({ name, text }) =>
    name === undefined ? [] : [{ name, digest: digestOf(text) }],
  );

describe('rebuildInputs reads the attempts of the batch that had started when the original did', () => {
  it('reads the check of a step whose latest attempt started after the original did', async () => {
    const { fresh, rebuilt } = await replay(check(1, 6, 7), check(2, 14, 15));
    assert.deepEqual(digestsOf(rebuilt), fresh.read?.inputs);
    assert.match(rebuilt.find(({ name }) => name === 'checks')?.text ?? '', /passed/);
  });

  it('reads no check of a step whose latest attempt had started and finished only since', async () => {
    const { fresh, rebuilt } = await replay(
      [...check(1, 6, 7), ...check(2, 8)],
      check(2, 8, 12).slice(2),
    );
    assert.deepEqual(
      fresh.read?.inputs.map(({ name }) => name),
      ['order'],
    );
    assert.deepEqual(digestsOf(rebuilt), fresh.read?.inputs);
  });

  it('reads no check of a step whose latest attempt is still running', async () => {
    const { fresh, rebuilt } = await replay([...check(1, 6, 7), ...check(2, 8)], []);
    assert.deepEqual(digestsOf(rebuilt), fresh.read?.inputs);
    assert.equal(
      rebuilt.find(({ name }) => name === 'checks'),
      undefined,
    );
  });

  it('reads the check of the attempt before one that was only scheduled when it started', async () => {
    const { fresh, rebuilt } = await replay(check(1, 6, 7), [
      eventBuilders['step.scheduled']({ ...green(2), deadlineAt }),
    ]);
    assert.deepEqual(digestsOf(rebuilt), fresh.read?.inputs);
    assert.match(rebuilt.find(({ name }) => name === 'checks')?.text ?? '', /passed/);
  });
});
