// The paths of a step that chooses a verdict (ADR 1730) that no other test of it reaches: a
// verdict recipe is still one a person may choose, a stop with no verdict to read, a close without
// one, and what the release of a closed report says and owes when its text is a model's. Pure: no
// process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { type ClaimedBatch, claimEffectsDue } from '../../src/engine/issue-claims.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { verdictAt, verdictOf } from '../../src/engine/stuck-text.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const evidence = ['order 212 built the fix', 'decide.ts line 1919 refuses the input'];
const asked: Question = {
  q: 'Close the report as fixed on main, or brew it anyway?',
  options: ['close', 'brew'],
  recommended: 'close',
  whyBlocking: 'Closing comments on the report in public, so a person decides',
};

describe('a recipe with a step that chooses a verdict (ADR 1730)', () => {
  const file = (path: string, text: string) => ({ path, text });
  const recipe = (name: string, steps: readonly unknown[]) =>
    file(`recipes/${name}.jsonc`, recipeText(name, steps));
  const brewer = (name: string, fields: Record<string, unknown> = {}) =>
    file(`brewers/${name}.md`, brewerText(name, fields));
  const loaded = loadRecipes({
    recipes: [
      recipe('pale', [brewerStep(undefined, 'maltster')]),
      recipe('report', [{ id: 'check', brewer: 'inspector', chooses: 'verdict' }]),
      recipe('mash-in', [brewerStep('innkeep', 'innkeeper', { chooses: 'recipe' })]),
    ],
    brewers: [
      brewer('maltster'),
      brewer('inspector', { output: { doc: 'verdict.md', schema: 'infectionVerdict' } }),
      brewer('innkeeper', {
        inputs: [{ name: 'recipes', from: 'recipes' }],
        output: { doc: 'mash-in.md', schema: 'recipeChoice' },
      }),
    ],
  });

  it('is offered as a recipe a person may choose, and its step has no recipe to offer', () => {
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const offered = loaded.brewers.find('mash-in', 'innkeep')?.choices?.map(({ name }) => name);
    assert.deepEqual(offered, ['pale', 'report']);
    assert.equal(loaded.brewers.find('report', 'check')?.choices, undefined);
  });
});

describe('the verdict a stop holds (ADR 1730)', () => {
  const shown = { ...asked, verdict: 'duplicate', evidence } as const;

  it('reads the first question that holds a verdict with its evidence', () => {
    assert.deepEqual(verdictOf([asked, shown]), { verdict: 'duplicate', evidence });
  });

  it('reads none from a question with a verdict and no evidence', () => {
    assert.equal(verdictOf([{ ...asked, verdict: 'duplicate' }]), undefined);
  });

  it('reads none from a question with evidence and no verdict', () => {
    assert.equal(verdictOf([{ ...asked, evidence }]), undefined);
  });

  it('reads one at a stop that chooses a verdict, and none at a stop that does not', () => {
    const stop = (more: Partial<Extract<StuckReason, { kind: 'needs_input' }>>): StuckReason => ({
      kind: 'needs_input',
      stepId: 'check',
      questions: [shown],
      ...more,
    });
    assert.deepEqual(verdictAt(stop({ choosesVerdict: true })), {
      verdict: 'duplicate',
      evidence,
    });
    assert.equal(verdictAt(stop({})), undefined);
    assert.equal(
      verdictAt({ kind: 'blocked', stepId: 'check', blockerKind: 'findings', summary: 'x' }),
      undefined,
    );
  });
});

describe('decide answer: close at a stop whose question holds no verdict (ADR 1730)', () => {
  const at = '2026-10-15T12:00:00.000Z';
  const recipes = fakeRecipes({
    report: fakeRecipe({ steps: ['check', 'act'], verdicts: ['check'] }),
  });
  const batchId = 'api-100';
  const stopped = [
    eventBuilders['batch.ordered']({
      batchId,
      order: { issue: 100, repo: 'acme/api' },
      routeBy: at,
    }),
    recipeChosenBy.label({ batchId, recipe: 'report', reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId, stepId: 'check', attempt: 1, deadlineAt: at }),
    eventBuilders['step.started']({ batchId, stepId: 'check', attempt: 1, at }),
    eventBuilders['batch.stuck']({
      batchId,
      reason: { kind: 'needs_input', stepId: 'check', questions: [asked], choosesVerdict: true },
      options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt: '2026-10-17T12:00:00.000Z',
      at,
    }),
  ];
  const answer = (text: string) =>
    decide(
      fold(stopped),
      {
        kind: 'answer',
        batchId,
        by: 'octocat',
        via: 'comment',
        answers: [{ q: asked.q, answer: text }],
      },
      { now: new Date(at), reminderMs: 48 * hour, routingMs: hour, recipes },
    );

  it('is refused, saying it has no verdict to close with', () => {
    const decision = answer('close');
    assert.ok(decision.kind === 'refused', JSON.stringify(decision));
    assert.match(decision.reason, /no verdict at check to close with/);
  });

  it('still goes on with brew, which needs no verdict', () => {
    assert.equal(answer('brew').kind, 'accepted');
  });
});

describe('the release of a report closed by its verdict (ADR 1730)', () => {
  const claimant = { brewery: 'acme/brewery', login: 'brewer' };
  const due = (fields: Partial<ClaimedBatch>) =>
    claimEffectsDue(
      {
        batchId: 'api-100',
        repo: 'acme/api',
        issue: 100,
        lane: { kind: 'on_tap', pullRequests: [] },
        intakeLabel: 'foedrum:brew',
        closed: { verdict: 'not_a_bug', evidence },
        ...fields,
      },
      claimant,
      () => 'open',
    );
  const onReport = (effect: { repo?: string; issue?: number }) =>
    effect.repo === 'acme/api' && effect.issue === 100;
  const bodyOf = (fields: Partial<ClaimedBatch> = {}) =>
    due(fields)
      .flatMap(({ effect }) => (effect.kind === 'comment' && onReport(effect) ? [effect.body] : []))
      .join('\n');
  const closesOf = (fields: Partial<ClaimedBatch> = {}) =>
    due(fields).flatMap(({ effect }) =>
      effect.kind === 'issue_state' && effect.state === 'closed'
        ? [`${effect.repo}#${effect.issue}`]
        : [],
    );

  it('closes the report and its Brewery issue, one effect each', () => {
    assert.deepEqual(closesOf({ order: { issue: 212 } }), ['acme/brewery#212', 'acme/api#100']);
  });

  it('closes no Brewery issue when none was opened', () => {
    assert.deepEqual(closesOf(), ['acme/api#100']);
  });

  it('closes no report whose claim ref is released already', () => {
    assert.deepEqual(closesOf({ refReleased: true }), []);
  });

  it('shows the verdict in code and each line of the evidence as text, secrets left out', () => {
    const leaked = ['ghp', 'a1B2'.repeat(9)].join('_');
    const body = bodyOf({
      closed: {
        verdict: 'not_a_bug',
        evidence: ['see **#212** and <b>@octocat</b>', `the log holds ${leaked}`],
      },
    });
    assert.match(body, /`not_a_bug`/);
    assert.ok(body.includes('- see \\*\\*\\#212\\*\\* and &lt;b&gt;&#64;octocat&lt;/b&gt;'), body);
    assert.doesNotMatch(body, /ghp_/);
    assert.ok(body.includes('- \\[left out: a text that looks like a secret\\]'), body);
  });
});
