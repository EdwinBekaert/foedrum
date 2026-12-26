// The model a claude step ran on, held to the one its level asked for, and a model the provider
// refused: each stops the step for the engineer. The real runner over a fake stream process.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { initLine, modelLine, resultLine, streamSession } from '../helpers/claude-stream-lines.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { finishedBatch } from '../helpers/finished-batch.ts';
import { claudeModels } from '../helpers/models.ts';
import {
  attempt,
  clean,
  fixture,
  plan,
  runnerOf,
  SESSION,
  sendBack,
} from '../helpers/played-runner.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const asked = { level: 'strong', agent: 'claude_sub' } as const;

/** A plan that asks claude for `model`, the strong level of claude_sub. */
const planFor = (model: string, more: Partial<AttemptPlan> = {}): AttemptPlan => {
  const made = plan(more);
  return { ...made, asked, call: { ...made.call, model } };
};

/** A run whose claude wrote `messages` between its init and its result. */
const run = (...messages: string[]) => ({
  lines: [initLine(['Read']), ...messages, resultLine()],
  result: clean,
});

/** How an attempt of `planned` ends whose claude wrote one message on `model`. */
const endingOn = async (planned: AttemptPlan, model: string): Promise<Ending> => {
  const { runner } = runnerOf(claudeAgent, planned, [run(modelLine('msg_1', model))]);
  return (await runner.start(attempt).ended).ending;
};

/** The permissions of a plan whose agent's settings set `env`. */
const agentEnv = (env: Record<string, string>): AttemptPlan['permissions'] => ({
  allow: ['Read'],
  deny: [],
  sandbox: false,
  agentSettings: { env },
});

const summaryOf = (ending: Ending): string => {
  assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
  assert.equal(ending.blockerKind, 'environment');
  return ending.summary;
};

/** The reason of a run on sonnet of a step that asks for opus. */
const SONNET_RAN = /strong of claude_sub asks for opus, but claude-sonnet-5-5 ran/;

/** The model-not-found stream claude wrote, as an attempt of the plan that asked for it. */
const refused = async (): Promise<Ending> => {
  const made = plan();
  const planned: AttemptPlan = {
    ...made,
    asked,
    call: {
      ...made.call,
      model: 'claude-nope-9-9',
      session: { kind: 'new', id: streamSession(68) },
    },
  };
  const stream = { ...fixture('model-not-found.jsonl'), result: { exitCode: 1, stderr: '' } };
  const { runner } = runnerOf(claudeAgent, planned, [stream]);
  return (await runner.start(attempt).ended).ending;
};

describe('the model a claude step ran on (ADR 1600b)', () => {
  it('a step whose model differs from the one asked for stops and asks', async () => {
    const { runner, delivered } = runnerOf(claudeAgent, planFor('opus'), [
      run(
        modelLine('msg_1', 'claude-opus-5-5'),
        modelLine('msg_2', 'claude-sonnet-5-5'),
        modelLine('msg_3', 'claude-sonnet-5-5'),
      ),
    ]);
    const { ending } = await runner.start(attempt).ended;
    summaryOf(ending);
    // The init, the first message and the first from another model, and nothing after it.
    assert.deepEqual(delivered, [3]);
  });

  it('names the model asked for, the model that ran, the level and the agent of a switched model', async () => {
    const ending = await endingOn(planFor('opus'), 'claude-sonnet-5-5');
    assert.match(summaryOf(ending), SONNET_RAN);
  });

  it('a refused model stops the step and names the level and the agent', async () => {
    const ending = await refused();
    assert.match(summaryOf(ending), /strong of claude_sub/);
  });

  it('leaves the batch Stuck on its environment with the usual options after a switched or a refused model, and asks no question', async () => {
    const endings = [await endingOn(planFor('opus'), 'claude-sonnet-5-5'), await refused()];
    for (const ending of endings) {
      const { events, batch } = finishedBatch(ending);
      assert.equal(batch.lane.kind, 'stuck', JSON.stringify(ending));
      const stuck = events.flatMap((event) => (event.type === 'batch.stuck' ? [event] : []));
      assert.deepEqual(
        stuck.map(({ reason, options }) => [
          reason.kind,
          reason.kind === 'blocked' ? reason.blockerKind : undefined,
          options,
        ]),
        [['blocked', 'environment', ['retry', 'skip', 'recipe', 'rewind', 'cancel']]],
      );
    }
  });

  it('matches an alias such as opus or sonnet[1m] with any model of its family', async () => {
    const families = [
      ['opus', ['claude-opus-5-5', 'claude-opus-4-1-20250805', 'claude-opus-5-5[1m]']],
      ['sonnet[1m]', ['claude-sonnet-5-5', 'claude-3-7-sonnet-20250219', 'claude-sonnet-5-5[1m]']],
      ['haiku', ['claude-haiku-5-5']],
      ['fable', ['claude-fable-5-2']],
    ] as const;
    for (const [alias, models] of families) {
      for (const model of models) {
        const ending = await endingOn(planFor(alias), model);
        assert.equal(ending.kind, 'succeeded', `${alias} on ${model}`);
      }
    }
  });

  it('stops a run of an alias with [1m] on a model of another family with [1m]', async () => {
    const ending = await endingOn(planFor('sonnet[1m]'), 'claude-opus-5-5[1m]');
    assert.match(summaryOf(ending), /sonnet\[1m\].*claude-opus-5-5\[1m\] ran/);
  });

  it('matches a full id with itself with or without [1m] or a date suffix', async () => {
    const same = [
      ['claude-opus-5-5', 'claude-opus-5-5'],
      ['claude-opus-5-5', 'claude-opus-5-5-20261101'],
      ['claude-opus-5-5', 'claude-opus-5-5[1m]'],
      ['claude-opus-5-5[1m]', 'claude-opus-5-5'],
      ['claude-opus-5-5-20261101', 'claude-opus-5-5'],
    ] as const;
    for (const [id, model] of same) {
      const ending = await endingOn(planFor(id), model);
      assert.equal(ending.kind, 'succeeded', `${id} on ${model}`);
    }
  });

  it('stops a run of a full id on another version of its family', async () => {
    const others = [
      ['claude-opus-5-5', 'claude-opus-5-6'],
      ['claude-opus-5-5', 'claude-opus-5'],
      ['claude-opus-5', 'claude-opus-5-5'],
    ] as const;
    for (const [id, model] of others) {
      const ending = await endingOn(planFor(id), model);
      assert.equal(ending.kind, 'blocked', `${id} on ${model}`);
    }
  });

  it('expects the model ANTHROPIC_DEFAULT_OPUS_MODEL or its like names for an alias, set in the env of the agent’s settings', async () => {
    const defaults = [
      ['opus', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'claude-opus-4-1', 'claude-opus-5-5'],
      ['sonnet', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'claude-sonnet-4-5', 'claude-sonnet-5-5'],
    ] as const;
    for (const [alias, name, named, other] of defaults) {
      const planned = planFor(alias, { permissions: agentEnv({ [name]: named }) });
      assert.equal((await endingOn(planned, `${named}-20250805`)).kind, 'succeeded', name);
      assert.equal((await endingOn(planned, other)).kind, 'blocked', name);
    }
  });

  it('expects the model ANTHROPIC_DEFAULT_OPUS_MODEL names for opus, set in the environment of the run', async () => {
    const env = { PATH: '/usr/bin', ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-1' };
    const planned = planFor('opus', { env });
    assert.equal((await endingOn(planned, 'claude-opus-4-1')).kind, 'succeeded');
    assert.equal((await endingOn(planned, 'claude-opus-5-5')).kind, 'blocked');
  });

  it('expects the model the agent’s settings name for an alias over the one the environment of the run names', async () => {
    const planned = planFor('opus', {
      env: { PATH: '/usr/bin', ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-1' },
      permissions: agentEnv({ ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-5' }),
    });
    assert.equal((await endingOn(planned, 'claude-opus-4-5')).kind, 'succeeded');
    assert.equal((await endingOn(planned, 'claude-opus-4-1')).kind, 'blocked');
  });

  it('expects any model of its family for sonnet where only the default opus model is set', async () => {
    const env = { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-1' };
    const planned = planFor('sonnet', { permissions: agentEnv(env) });
    assert.equal((await endingOn(planned, 'claude-sonnet-5-5')).kind, 'succeeded');
  });

  it("goes on past a helper agent's message on another model", async () => {
    const { runner, delivered } = runnerOf(claudeAgent, planFor('opus'), [
      run(
        modelLine('msg_1', 'claude-opus-5-5'),
        modelLine('msg_sub', 'claude-haiku-5-5', { parent_tool_use_id: 't1' }),
        modelLine('msg_2', 'claude-opus-5-5'),
      ),
    ]);
    const { ending } = await runner.start(attempt).ended;
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    assert.deepEqual(delivered, [5]);
  });

  it('goes on past a message from <synthetic>', async () => {
    const ending = await endingOn(planFor('opus'), '<synthetic>');
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('compares the model of a resumed run too', async () => {
    const made = planFor('opus');
    const resumed: AttemptPlan = {
      ...made,
      call: { ...made.call, session: { kind: 'resume', id: SESSION } },
    };
    assert.match(summaryOf(await endingOn(resumed, 'claude-sonnet-5-5')), SONNET_RAN);
  });

  it('compares the model of a send-back too', async () => {
    const planned = planFor('opus', { sendBack: sendBack('biome lint', 'lint') });
    const { runner, starts } = runnerOf(
      claudeAgent,
      planned,
      [run(modelLine('msg_1', 'claude-opus-5-5')), run(modelLine('msg_2', 'claude-sonnet-5-5'))],
      { failingCheck: true },
    );
    const { ending } = await runner.start(attempt).ended;
    assert.equal(starts.length, 2);
    assert.match(summaryOf(ending), SONNET_RAN);
  });

  it("has a model's name cut at 200 characters and kept on one line in the reason", async () => {
    const model = `claude-other\n## forged\u2028${'z'.repeat(400)}`;
    const summary = summaryOf(await endingOn(planFor('opus'), model));
    assert.match(summary, /^[^\r\n\u2028\u2029]*$/);
    assert.ok(summary.includes('z'.repeat(170)), summary);
    assert.ok(!summary.includes('z'.repeat(200)), summary);
  });
});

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

describe('what a plan holds of the model it asks for (ADR 1600b)', () => {
  it('names the level of its brewer step and the agent of its session', async () => {
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const ref = { batchId: '12-1', stepId: 'brew', attempt: 1 };
    const at = '2026-10-15T12:00:00.000Z';
    const routeBy = '2026-10-17T13:00:00.000Z';
    const worktree = join('/work', 'brew-1');
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: routeBy }),
      eventBuilders['step.started']({
        ...ref,
        at,
        session: { id: SESSION, agent: 'claude_api', worktree },
        worktree: {
          repo: 'acme/api',
          path: worktree,
          branch: 'foedrum/12-1/brew/1',
          commit: 'c'.repeat(40),
        },
      }),
    ];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: loaded.brewers,
      models: claudeModels({ standard: 'sonnet', strong: 'opus' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Add a --json flag.',
      orderComments: async () => [],
      files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
      random: () => Buffer.from('ab'.repeat(16), 'hex'),
      git: async (_cwd, args) => {
        throw new Error(`git ${args.join(' ')} was not expected`);
      },
    });
    const planned = await plans.plan({
      ref,
      limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
    });
    assert.equal(planned.call.model, 'opus');
    assert.deepEqual(planned.asked, { level: 'strong', agent: 'claude_api' });
  });
});
