// What holds the outside questions of an order beyond the run of a recipe that looks them up:
// which steps may list them, and what a Hop scout and a reader of its answers are given.
// No process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { outsideTexts } from '../../src/engine/outside-questions.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { ruleText } from '../helpers/rule-file.ts';

describe('loadRecipes: a step that sets outsideQuestions', () => {
  it('is refused when its brewer chooses no recipe, naming the step and the field', () => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/stout.jsonc',
          text: recipeText('stout', [brewerStep('brew', 'brewmaster', { outsideQuestions: 2 })]),
        },
      ],
      brewers: [{ path: 'brewers/brewmaster.md', text: brewerText('brewmaster') }],
    });
    assert.equal(loaded.valid, false);
    assert.match(
      loaded.valid ? '' : loaded.problems.join('\n'),
      /step "brew" has "outsideQuestions", but its brewer "brewmaster"/,
    );
  });
});

describe("the inputs of a Hop scout's attempt", () => {
  const at = '2026-10-15T12:00:00.000Z';
  const deadlineAt = '2026-10-17T13:00:00.000Z';
  const sessionId = ['00000000', '0000', '4000', '8000', '000000000001'].join('-');
  const outside = 'Which option of a terminal multiplexer turns that off?';
  const asked = {
    q: 'Which wire format is kept?',
    options: ['the old', 'the new'],
    recommended: 'the old',
    whyBlocking: 'Both readers are written for one of them',
  };
  const rule = 'A redraw names the lines it replaces.';

  const ref = (stepId: string) => ({ batchId: '12-1', stepId, attempt: 1 });
  const running = (stepId: string): Event[] => [
    eventBuilders['step.scheduled']({ ...ref(stepId), deadlineAt }),
    eventBuilders['step.started']({
      ...ref(stepId),
      at,
      session: { id: sessionId, agent: 'claude_sub', worktree: join('/work', stepId) },
      worktree: {
        repo: 'acme/api',
        path: join('/work', stepId),
        branch: `foedrum/12-1/${stepId}/1`,
        commit: 'c'.repeat(40),
      },
    }),
  ];
  /** A batch with an outside question and a person's decision, its scout and another step running. */
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
    ...running('ask'),
    eventBuilders['step.finished']({
      ...ref('ask'),
      at,
      outcome: { kind: 'needs_input', questions: [{ ...asked, outside: [outside] }] },
    }),
    eventBuilders['batch.stuck']({
      batchId: '12-1',
      reason: { kind: 'needs_input', stepId: 'ask', questions: [asked] },
    }),
    eventBuilders['input.received']({
      batchId: '12-1',
      stepId: 'ask',
      by: 'octocat',
      via: 'terminal',
      answers: [{ q: asked.q, answer: 'the old' }],
    }),
    eventBuilders['batch.resumed']({
      batchId: '12-1',
      by: 'octocat',
      via: 'terminal',
      action: 'answer',
    }),
    ...running('scout'),
    ...running('brew'),
  ];

  /** The prompt of the running attempt of `stepId`, whose step asks for every house-yeast rule. */
  const promptOf = async (stepId: string): Promise<string> => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/pale.jsonc',
          text: recipeText('pale', [
            brewerStep('ask', 'brewmaster'),
            brewerStep('scout', 'hop-scout', { houseYeast: 'everywhere' }),
            brewerStep('brew', 'brewmaster', { houseYeast: 'everywhere' }),
          ]),
        },
      ],
      brewers: [
        { path: 'brewers/brewmaster.md', text: brewerText('brewmaster') },
        {
          path: 'brewers/hop-scout.md',
          text: brewerText('hop-scout', {
            inputs: [{ name: 'questions', from: 'outside-questions' }],
            output: { doc: 'hop-scout.md', schema: 'scouting' },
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
      // The clone holds no change since the start, and no rule of its own.
      git: async () => ({ code: 0, stdout: '', stderr: '' }),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Keep the live lines in place.',
      orderComments: async () => [],
      files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
      // Built at run time: a literal of that length reads as a key.
      random: () => Buffer.from('ab'.repeat(16), 'hex'),
      repositories: [{ repo: 'acme/api', base: 'origin/main' }],
      houseYeast: {
        files: [{ path: 'house-yeast/redraw.md', text: ruleText('redraw', rule) }],
        keptIn: () => 'brewery',
      },
    });
    const limits = { outDoc: { file: 'out.md', schema: OutDocFrontmatter } };
    return (await plans.plan({ ref: ref(stepId), limits })).prompt;
  };

  it('are the outside questions, with no decision of a person and no house-yeast rule', async () => {
    const prompt = await promptOf('scout');
    assert.ok(prompt.includes(outside), prompt);
    assert.ok(!prompt.includes(asked.q), prompt);
    assert.ok(!prompt.includes(rule), prompt);
  });

  it("are not held from another step's brewer, which gets the decision and the rule", async () => {
    const prompt = await promptOf('brew');
    assert.ok(prompt.includes(asked.q), prompt);
    assert.ok(prompt.includes(rule), prompt);
  });

  /** What a reader is given of a scout that answered the one question with `answer`, from memory. */
  const answersTold = (answer: string): string | undefined => {
    const answered = eventBuilders['step.finished']({
      ...ref('scout'),
      at,
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Looked up',
          assumptions: [],
          answers: [{ answer, sources: [], read: 'memory' }],
        },
      },
    });
    const batch = fold([...events, answered]).batches.get('12-1') ?? assert.fail('no batch');
    return outsideTexts(batch, 'scout')['outside-answers'];
  };
  const toldAs = (answer: string): string =>
    `Question: ${outside}\nAnswer (from memory, not read at a source): ${answer}`;

  it('give a reader of the answers no empty list of what the scout came across', () => {
    const answer = 'Setting scroll-on-clear off stops it.';
    assert.equal(answersTold(answer), toldAs(answer));
  });

  it('give a reader of the answers no full commit hash, since no commit is known to them', () => {
    // Built at run time: a literal of that length reads as a key.
    const hash = '1a2b'.repeat(10);
    assert.equal(
      answersTold(`Commit ${hash} changed it.`),
      toldAs('[left out: a text of step scout that looks like a secret]'),
    );
  });

  it('give a reader of the answers what the scout came across, none that looks like a secret', () => {
    const answer = 'Setting scroll-on-clear off stops it.';
    const surprise = 'A program on the alternate screen is not copied into history.';
    // Built at run time: a literal of that length reads as a key.
    const hash = '1a2b'.repeat(10);
    const answered = eventBuilders['step.finished']({
      ...ref('scout'),
      at,
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Looked up',
          assumptions: [],
          answers: [{ answer, sources: [], read: 'memory' }],
          surprises: [surprise, `Commit ${hash} changed it.`],
        },
      },
    });
    const batch = fold([...events, answered]).batches.get('12-1') ?? assert.fail('no batch');
    assert.equal(
      outsideTexts(batch, 'scout')['outside-answers'],
      [
        toldAs(answer),
        '',
        'Also came across, which could surprise whoever builds this:',
        `- ${surprise}`,
        '- [left out: a text of step scout that looks like a secret]',
      ].join('\n'),
    );
  });
});
