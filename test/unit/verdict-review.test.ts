// What the review of the verdict stop (ADR 1730) asked for: a close is refused while a pull request
// is open against the report, a brew takes a note only when a brewer is the step after, and an
// evidence line that names a full commit hash reads on the report as its short one. Pure: no
// process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { claimEffectsDue } from '../../src/engine/issue-claims.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const at = '2026-10-15T12:00:00.000Z';
const evidence = ['order 212 built the fix', 'decide.ts line 1919 refuses the input'];
const asked: Question = {
  q: 'Close the report as fixed on main, or brew it anyway?',
  options: ['close', 'brew'],
  recommended: 'close',
  whyBlocking: 'Closing comments on the report in public, so a person decides',
  verdict: 'fixed_on_main',
  evidence,
};
const note = 'The report names a second endpoint, which main still lacks';
const batchId = 'api-100';
const recipes = fakeRecipes({
  report: fakeRecipe({ steps: ['check', 'act'], verdicts: ['check'] }),
  verified: fakeRecipe({ steps: ['check', 'verify'], verdicts: ['check'], checks: ['verify'] }),
  opening: fakeRecipe({
    steps: ['check', 'open'],
    verdicts: ['check'],
    actions: { open: 'openPullRequest' },
  }),
  last: fakeRecipe({ steps: ['check'], verdicts: ['check'] }),
});
const context: Context = { now: new Date(at), reminderMs: 48 * hour, routingMs: hour, recipes };

/** The events of a claimed batch of acme/api#100 Stuck at its verdict step, `more` before the stop. */
const stoppedAt = (recipe: string, more: Event[] = []): Event[] => [
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue: 100, repo: 'acme/api' },
    routeBy: at,
  }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
  ...more,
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
const answer = (text: string, given: { note?: string } = {}): Command => ({
  kind: 'answer',
  batchId,
  by: 'octocat',
  via: 'comment',
  answers: [{ q: asked.q, answer: text }],
  ...given,
});
const decision = (events: readonly Event[], command: Command) =>
  decide(fold([...events]), command, context);

describe('decide answer: close while a pull request is open against the report (ADR 1730)', () => {
  const url = 'https://github.com/acme/api/pull/31';
  const opened = eventBuilders['effect.applied']({
    key: effectKey.encode(pullRequestKey(batchId)),
    result: url,
  });

  it('is refused, naming the pull request and the lines to type instead', () => {
    const result = decision(stoppedAt('report', [opened]), answer('close'));
    assert.ok(result.kind === 'refused', JSON.stringify(result));
    assert.ok(result.reason.includes(url), result.reason);
    assert.match(result.reason, /foedrum answer api#100 brew\b/);
    assert.match(result.reason, /foedrum cancel api#100\b/);
  });

  it('goes on with brew, and closes when no pull request was opened', () => {
    assert.equal(decision(stoppedAt('report', [opened]), answer('brew')).kind, 'accepted');
    assert.equal(decision(stoppedAt('report'), answer('close')).kind, 'accepted');
  });
});

describe('decide answer: brew --note at a verdict whose next step has no brewer (ADR 0470)', () => {
  for (const [recipe, after] of [
    ['verified', 'a check step'],
    ['opening', 'an action'],
    ['last', 'no step'],
  ] as const) {
    it(`refuses a note when ${after} follows, and takes brew without one`, () => {
      const refused = decision(stoppedAt(recipe), answer('brew', { note }));
      assert.ok(refused.kind === 'refused', JSON.stringify(refused));
      assert.match(refused.reason, /no --note with brew/);
      assert.match(refused.reason, /foedrum answer api#100 brew\b/);
      assert.equal(decision(stoppedAt(recipe), answer('brew')).kind, 'accepted');
    });
  }

  it('takes a note when a brewer follows: regression test', () => {
    assert.equal(decision(stoppedAt('report'), answer('brew', { note })).kind, 'accepted');
  });
});

describe('the release of a report closed with a full commit hash in its evidence (ADR 1730)', () => {
  const sha = 'abcdef0123'.repeat(4);
  const bodyOf = (lines: string[]) =>
    claimEffectsDue(
      {
        batchId,
        repo: 'acme/api',
        issue: 100,
        lane: { kind: 'on_tap', pullRequests: [] },
        intakeLabel: 'foedrum:brew',
        closed: { verdict: 'fixed_on_main', evidence: lines },
      },
      { brewery: 'acme/brewery', login: 'brewer' },
      () => 'open',
    )
      .flatMap(({ effect }) => (effect.kind === 'comment' ? [effect.body] : []))
      .join('\n');

  it('shows the commit by its first twelve characters', () => {
    const body = bodyOf([`main fixed it in ${sha} and tests pin it`]);
    assert.ok(body.includes('- main fixed it in abcdef0123ab and tests pin it'), body);
    assert.ok(!body.includes(sha), body);
  });

  it('still leaves out a hexadecimal run that is longer or shorter than a commit hash', () => {
    for (const run of [`${sha}a`, 'ab01'.repeat(16)]) {
      const body = bodyOf([`the log holds ${run}`]);
      assert.ok(body.includes('\\[left out: a text that looks like a secret\\]'), body);
    }
  });
});
