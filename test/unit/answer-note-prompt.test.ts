// Which prompt holds the note of a proposal choice (ADR 0908a, amended): the attempt of the step
// after the choice, as one input tagged as data, and no later round of that step and no later step.
// The attempt plans plan each attempt from the events folded; the files, the order's text and the
// random bytes are fakes, and no process starts.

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

const note = 'Prefer the poll rule when the cache is shared';
const deadlineAt = '2026-10-17T13:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const sessionId = '0f8fad5b-d9cb-469f-a165-70867728950e';

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/learn.jsonc',
      text: recipeText('learn', [
        brewerStep('crop', 'brewmaster'),
        brewerStep('act', 'brewmaster'),
        brewerStep('wrap', 'brewmaster'),
      ]),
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

const refOf = (stepId: string, attempt: number) => ({ batchId: '12-1', stepId, attempt });
/** Attempt `attempt` of `stepId` as the driver starts it, in a worktree and a session of its own. */
const startedOf = (stepId: string, attempt: number): Event => {
  const path = join('/work', `${stepId}-${attempt}`);
  return eventBuilders['step.started']({
    ...refOf(stepId, attempt),
    at,
    session: { id: sessionId, agent: 'claude_sub', worktree: path },
    worktree: {
      repo: 'acme/api',
      path,
      branch: `foedrum/12-1/${stepId}/${attempt}`,
      commit: 'c'.repeat(40),
    },
  });
};
const scheduled = (stepId: string, attempt: number, route?: { from: string; why: 'failed' }) =>
  eventBuilders['step.scheduled']({
    ...refOf(stepId, attempt),
    deadlineAt,
    ...(route === undefined ? {} : { route }),
  });
const ended = (stepId: string, attempt: number): Event =>
  eventBuilders['step.finished']({
    ...refOf(stepId, attempt),
    at,
    outcome: { kind: 'succeeded', output: null },
  });

const question = {
  q: 'Which of the proposals do you accept?',
  options: ['A poll names its deadline', 'A stub throws not implemented', 'none'],
  recommended: 'none',
  whyBlocking: 'a person chooses what the Brewery learns',
};
/** crop asked, and a person chose the first proposal, with `text` for the step after when given; act#1 runs. */
const chosen = (text?: string): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'learn', reason: 'label' }),
  scheduled('crop', 1),
  startedOf('crop', 1),
  eventBuilders['batch.stuck']({
    batchId: '12-1',
    reason: { kind: 'needs_input', stepId: 'crop', questions: [question] },
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: deadlineAt,
    at,
  }),
  eventBuilders['input.received']({
    batchId: '12-1',
    stepId: 'crop',
    by: 'octocat',
    via: 'terminal',
    answers: [{ q: question.q, answer: '1' }],
  }),
  eventBuilders['batch.resumed']({
    batchId: '12-1',
    by: 'octocat',
    via: 'terminal',
    action: 'answer',
    accepted: [1],
    ...(text === undefined ? {} : { note: text }),
  }),
  scheduled('act', 1),
  startedOf('act', 1),
];
/** act#1 ended, and the step after it, wrap#1, runs. */
const laterStep = (text?: string): Event[] => [
  ...chosen(text),
  ended('act', 1),
  scheduled('wrap', 1),
  startedOf('wrap', 1),
];
/** act#1 ended, a check failed, and its route scheduled act#2, a later round of act. */
const laterRound = (text?: string): Event[] => [
  ...chosen(text),
  ended('act', 1),
  scheduled('green', 1),
  startedOf('green', 1),
  eventBuilders['step.finished']({
    ...refOf('green', 1),
    at,
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'the check "test" (npm test) failed with exit code 1',
    },
    readings: [
      {
        result: 'exited',
        durationMs: 0,
        check: 'test',
        command: 'npm test',
        exitCode: 1,
        tail: 'not ok 2 - prints --json',
      },
    ],
  }),
  scheduled('act', 2, { from: 'green', why: 'failed' }),
  startedOf('act', 2),
];

/** The prompt the attempt plans give attempt `attempt` of `stepId` when the batch is at `events`. */
const promptOf = async (events: Event[], stepId: string, attempt: number): Promise<string> => {
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: { npm_config_ignore_scripts: 'true' } },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: {
      read: () => ({ kind: 'text', text: '# Guide' }),
      makeFolder: () => undefined,
    },
    // The same byte in every nonce: the prompt's tags need no randomness the test reads.
    random: (size) => Buffer.alloc(size, 7),
  });
  const { prompt } = await plans.plan({
    ref: refOf(stepId, attempt),
    limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
  });
  return prompt;
};

/** Whether `prompt` holds `text` between the opening and the closing tag of one input. */
const inAnInput = (prompt: string, text: string): boolean => {
  const found = prompt.indexOf(text);
  if (found < 0) return false;
  return (
    prompt.lastIndexOf('<untrusted-input-', found) > prompt.lastIndexOf('</untrusted-input-', found)
  );
};

describe('createAttemptPlans: the note of a proposal choice (ADR 0908a)', () => {
  it('gives the attempt of the step after the choice the note, as an input tagged as data', async () => {
    const prompt = await promptOf(chosen(note), 'act', 1);
    assert.ok(inAnInput(prompt, note), prompt);
    // In its own input, and among the batch's decisions (ADR 1832).
    assert.match(prompt, /name="answer-note">\nPrefer the poll rule/);
    assert.match(prompt, /name="decisions">\n[^<]*Prefer the poll rule/);
    // The brewer's own inputs come as they always do.
    assert.match(prompt, /name="order">\nAdd a --json flag\.\n/);
  });

  it('gives the attempt of the step after a choice with no note no input for it: regression test', async () => {
    const prompt = await promptOf(chosen(), 'act', 1);
    assert.match(prompt, /name="order">\nAdd a --json flag\.\n/);
    // The order is the only input the brewer reads: a choice with no note adds none.
    assert.equal(prompt.match(/<untrusted-input-[0-9a-f]+ /g)?.length, 1, prompt);
  });

  it('gives a later round of the step after the choice the note among the decisions alone (ADR 1832)', async () => {
    // act#1, which got the note as its own input, has ended and is planned no more.
    const prompt = await promptOf(laterRound(note), 'act', 2);
    assert.match(prompt, /name="route">/);
    assert.doesNotMatch(prompt, /name="answer-note"/);
    assert.equal(prompt.split(note).length - 1, 1, prompt);
    assert.match(prompt, /name="decisions">\n[^<]*Prefer the poll rule/);
  });

  it('gives a step after the step after the choice the note among the decisions alone (ADR 1832)', async () => {
    const prompt = await promptOf(laterStep(note), 'wrap', 1);
    assert.match(prompt, /name="order">\nAdd a --json flag\.\n/);
    assert.doesNotMatch(prompt, /name="answer-note"/);
    assert.equal(prompt.split(note).length - 1, 1, prompt);
    assert.match(prompt, /name="decisions">\n[^<]*Prefer the poll rule/);
  });
});
