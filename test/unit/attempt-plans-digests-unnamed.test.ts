// A plan records a digest of each engine input that has a name, such as a retry's reason, and none
// of one that has not, such as the scan retry (ADR 1192a). No process runs.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { digestOf } from '../helpers/digest.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

// Built at run time: a prompt's nonce is hexadecimal, and a literal of that length reads as a key.
const nonce = 'ab'.repeat(16);
const worktree = join('/work', 'brew-1');
const deadlineAt = '2026-10-17T13:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const sessionId = ['00000000', '0000', '4000', '8000', '000000000002'].join('-');
const body = 'Add a --json flag.';

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pale.jsonc',
      text: recipeText('pale', [brewerStep('brew', 'brewmaster', { model: 'strong' })]),
    },
  ],
  brewers: [
    {
      path: 'brewers/brewmaster.md',
      text: brewerText('brewmaster', {
        output: { doc: 'brew.md', schema: 'outDoc' },
        tools: { allow: ['Read', 'Write'] },
        inputs: [{ name: 'order', from: 'order' }],
      }),
    },
  ],
});

const attempt = (n: number) => ({ batchId: '12-1', stepId: 'brew', attempt: n });

const scanReason =
  "the attempt's commits hold what looks like a key (ADR 0187): commit 0123456789ab";

/** The events of a first attempt that failed with `reason` and of its fresh retry, started. */
const retriedAfter = (reason: string, secrets: boolean): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...attempt(1), deadlineAt }),
  eventBuilders['step.started']({ ...attempt(1), at, session: session(), worktree: tree(1) }),
  eventBuilders['step.finished']({
    ...attempt(1),
    outcome: { kind: 'failed', retryable: true, reason, ...(secrets ? { secrets } : {}) },
  }),
  eventBuilders['step.scheduled']({ ...attempt(2), deadlineAt, retry: true }),
  eventBuilders['step.started']({ ...attempt(2), at, session: session(), worktree: tree(2) }),
];

function session() {
  return { id: sessionId, agent: 'claude_sub', worktree };
}

function tree(n: number) {
  return {
    repo: 'acme/api',
    path: worktree,
    branch: `foedrum/12-1/brew/${n}`,
    commit: 'c'.repeat(40),
  };
}

/** The plan of the second attempt of the events. */
async function secondPlan(events: Event[]) {
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5', strong: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => body,
    orderComments: async () => [],
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.from(nonce, 'hex'),
    git: async (_cwd, args) => {
      throw new Error(`git ${args.join(' ')} was not expected`);
    },
  });
  return plans.plan({
    ref: attempt(2),
    limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
  });
}

describe('the engine inputs a plan records the digests of (ADR 1192a)', () => {
  it("records no digest of an engine input without a name, such as the retry after the secret scan's failure", async () => {
    const plan = await secondPlan(retriedAfter(scanReason, true));
    // The retry's input reached the prompt, and has no digest of its own.
    assert.match(plan.prompt, /The secret scan failed the attempt before this one, brew#1/);
    assert.deepEqual(plan.read?.inputs, [{ name: 'order', digest: digestOf(body) }]);
  });

  it('records a digest of the retry input, which has a name, after the order, by that name', async () => {
    const reason = 'the tests failed';
    const plan = await secondPlan(retriedAfter(reason, false));
    assert.match(plan.prompt, /The attempt before this one, brew#1, failed: the tests failed/);
    assert.deepEqual(plan.read?.inputs, [
      { name: 'order', digest: digestOf(body) },
      {
        name: 'retry',
        digest: digestOf(`The attempt before this one, brew#1, failed: ${reason}`),
      },
    ]);
  });
});
