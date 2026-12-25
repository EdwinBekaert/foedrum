// The out doc a restart's retry keeps: the run a serve restart cut off may
// have written its out doc as its last act, and the resumed session finishes the work with it, so the
// plan of the retry names the copy of it the cut-off run's runner kept, as after a limit stop. The
// files, the order's text and the ids are fakes.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const workRoot = join('/root');
const worktree = join('/work', 'brew-1');
const sessionId = '0f8fad5b-d9cb-469f-a165-70867728950e';
const deadlineAt = '2026-10-17T13:00:00.000Z';
const ref = { batchId: '12-1', stepId: 'brew', attempt: 1 };
const second = { ...ref, attempt: 2 };

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pale.jsonc',
      text: recipeText('pale', [brewerStep('brew', 'brewmaster')]),
    },
  ],
  brewers: [
    {
      path: 'brewers/brewmaster.md',
      text: brewerText('brewmaster', {
        output: { doc: 'brew.md', schema: 'outDoc' },
        tools: { allow: ['Read', 'Write'] },
        maxTurns: 30,
        inputs: [{ name: 'order', from: 'order' }],
      }),
    },
  ],
});
assert.ok(loaded.valid);

const ordered: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: deadlineAt,
  }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label', source: 'label' }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
];
const started = eventBuilders['step.started']({
  at: '2026-10-15T12:00:00.000Z',
  ...ref,
  session: { id: sessionId, agent: 'claude_sub', worktree },
  worktree: {
    repo: 'acme/api',
    path: worktree,
    branch: 'foedrum/12-1/brew/1',
    commit: 'c'.repeat(40),
  },
});
const stopped = 'the attempt was lost: the lease of cellar expired at 2026-10-15T12:30:00.000Z';
const lostToStop = eventBuilders['step.finished']({
  at: '2026-10-15T12:00:00.000Z',
  ...ref,
  outcome: { kind: 'failed', retryable: true, reason: stopped },
});
const crashed = eventBuilders['step.finished']({
  at: '2026-10-15T12:00:00.000Z',
  ...ref,
  outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
});
const retried: Event[] = [
  eventBuilders['step.scheduled']({ ...second, deadlineAt, retry: true }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...second,
    session: { id: sessionId, agent: 'claude_sub', resumes: sessionId, worktree },
  }),
];

/** The plan of brew#2 after `events`, with the settings of brew#1 where its runner kept a copy. */
const planAfter = async (events: Event[]) => {
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot,
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'text', text: '# Guide' }), makeFolder: () => {} },
    random: () => Buffer.alloc(32, 1),
  });
  const limits = { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } };
  return plans.plan({ ref: second, limits });
};

describe('the plan of the retry of an attempt lost because its driver stopped (ADR 0529)', () => {
  it('names the copy of the out doc the cut-off run left, which its runner kept', async () => {
    const plan = await planAfter([...ordered, started, lostToStop, ...retried]);
    assert.deepEqual(plan.call.session, { kind: 'resume', id: sessionId });
    assert.equal(plan.outDocFrom, join(workRoot, 'attempt-settings', '12-1', 'brew', '1.out.md'));
  });

  it("names no lost session's folder on a headless step's retry (regression test)", async () => {
    const plan = await planAfter([...ordered, started, lostToStop, ...retried]);
    // The retry continues the lost session, and no person sits with it to be told of its out doc.
    assert.deepEqual(plan.call.session, { kind: 'resume', id: sessionId });
    assert.equal(plan.lostIn, undefined);
  });

  it('names none after a failure of another reason, whose session reads as it does (regression test)', async () => {
    const plan = await planAfter([...ordered, started, crashed, ...retried]);
    assert.equal(plan.outDocFrom, undefined);
  });

  it('tells the resumed session that Foedrum was stopped, and that nothing failed (ADR 1613)', async () => {
    const plan = await planAfter([...ordered, started, lostToStop, ...retried]);
    // The session holds its inputs: the prompt is these words alone, with no retry input after them.
    assert.equal(
      plan.prompt,
      'Foedrum was stopped while this step ran, so your last action may not have finished. Run `git status` to see what the worktree holds, then go on with the step where it stopped and write brew.md as your instructions say.',
    );
  });

  it('tells the session after a failure of another reason that the run ended and the attempt failed: regression test', async () => {
    const plan = await planAfter([...ordered, started, crashed, ...retried]);
    assert.match(
      plan.prompt,
      /^The run before this one ended before the step was done\. Go on with the step where it stopped, then write brew\.md as your instructions say\.[\s\S]*The attempt before this one, brew#1, failed: claude crashed/,
    );
  });
});
