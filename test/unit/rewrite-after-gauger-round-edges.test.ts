// The edges of what a Cellarman that writes the code again after a Gauger round is given
// (ADR 0500): no Taster round to give, an earlier attempt that never ended, and a brewer that is no
// Cellarman. The main cases are in rewrite-after-gauger-round.test.ts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { askedReview, reviewRoute } from '../helpers/answered-round.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { commitGraphGit, type GraphCommit } from '../helpers/commit-graph-git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { fixPullRequest } from '../helpers/open-pull-request.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';

// Commits are told apart by a letter, built at run time, never written as a literal.
const sha = (letter: string): string => letter.repeat(40);
const short = (letter: string): string => letter.repeat(7);

const BASE = 'd';
const G1 = 'e';
const G2 = 'f';
const I1 = '3';
const F1 = '4';
const I3 = '5';
const H1 = '6';

const graph = new Map<string, GraphCommit>([
  [sha(BASE), { parents: [], subject: 'Start', diff: '' }],
  [sha(G1), { parents: [sha(BASE)], subject: 'Add the tests', diff: '' }],
  [
    sha(I1),
    {
      parents: [sha(G1)],
      subject: 'Wait for a bottle',
      diff: 'diff --git a/src/wait.ts b/src/wait.ts\n--- a/src/wait.ts\n+++ b/src/wait.ts\n@@ -1 +1,2 @@\n+export const wait = 1;\n',
    },
  ],
  [
    sha(F1),
    {
      parents: [sha(I1)],
      subject: 'Simplify the wait',
      diff: 'diff --git a/src/wait.ts b/src/wait.ts\n--- a/src/wait.ts\n+++ b/src/wait.ts\n@@ -1 +1,2 @@\n+export const wait = 2;\n',
    },
  ],
  [sha(G2), { parents: [sha(G1)], subject: 'Add the survivors', diff: '' }],
  [sha(H1), { parents: [sha(I1)], subject: 'Add a test over the first code', diff: '' }],
  [
    sha(I3),
    {
      parents: [sha(G2)],
      subject: 'Write the wait again',
      diff: 'diff --git a/src/wait.ts b/src/wait.ts\n--- a/src/wait.ts\n+++ b/src/wait.ts\n@@ -1 +1,2 @@\n+export const wait = 3;\n',
    },
  ],
]);

const files = {
  ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
  recipes: [
    {
      path: 'recipes/stout.jsonc',
      text: recipeText(
        'stout',
        [
          brewerStep('gauge', 'gauger'),
          checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
          brewerStep('implement', 'cellarman', {
            onBlocked: { findings: { goto: 'gauge', maxRounds: 1 } },
          }),
          brewerStep('taste', 'taster', {
            lens: 'diff/correctness',
            onFindings: { goto: 'implement', maxRounds: 3 },
          }),
          brewerStep('taste-security', 'taster', {
            lens: 'diff/security',
            onFindings: { goto: 'implement', maxRounds: 3 },
          }),
          brewerStep('fine', 'finer-fine'),
          { action: 'openPullRequest' },
        ],
        { testFirst: true },
      ),
    },
    {
      path: 'recipes/porter.jsonc',
      text: recipeText(
        'porter',
        [
          brewerStep('gauge', 'gauger'),
          checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
          brewerStep('implement', 'cellarman', {
            onBlocked: { findings: { goto: 'gauge', maxRounds: 1 } },
          }),
          {
            id: 'taste',
            parallel: [
              brewerStep('correctness', 'taster', { lens: 'diff/correctness' }),
              brewerStep('security', 'taster', { lens: 'diff/security' }),
            ],
            onFindings: { goto: 'implement', maxRounds: 3 },
          },
          // A Taster outside the group, whose findings go to the Gauger, not to the Cellarman.
          brewerStep('taste-late', 'taster', {
            lens: 'diff/design-conformance',
            onFindings: { goto: 'gauge', maxRounds: 1 },
          }),
          { action: 'openPullRequest' },
        ],
        { testFirst: true },
      ),
    },
  ],
};

const BATCH = '12-1';
const NOW = '2026-10-15T12:00:00.000Z';
const at = (stepId: string, attempt: number) => ({ batchId: BATCH, stepId, attempt });
const pathOf = (stepId: string, attempt: number) => join('/work', `${stepId}-${attempt}`);

/** The fields of `stepId`#`attempt` as it is scheduled, with `more`. */
const toRun = (stepId: string, attempt: number, more: object = {}) => ({
  ...at(stepId, attempt),
  deadlineAt: '2026-10-25T13:00:00.000Z',
  ...more,
});

/** The fields of `stepId`#`attempt` as it starts in its worktree at the commit of `letter`. */
const inTree = (stepId: string, attempt: number, letter: string) => ({
  at: NOW,
  ...at(stepId, attempt),
  session: {
    id: '0f8fad5b-d9cb-469f-a165-70867728950e',
    agent: 'claude_sub',
    worktree: pathOf(stepId, attempt),
  },
  worktree: {
    repo: 'acme/api',
    path: pathOf(stepId, attempt),
    branch: `foedrum/${BATCH}/${stepId}-${attempt}`,
    commit: sha(letter),
  },
});

/** The fields of `stepId`#`attempt` as it succeeds at the tip of `tip`, its out doc with `output`. */
const doneAt = (stepId: string, attempt: number, tip: string, output: object = {}) => ({
  at: NOW,
  ...at(stepId, attempt),
  outcome: {
    kind: 'succeeded' as const,
    output: { status: 'done', summary: 'Done', assumptions: [], ...output },
  },
  tip: sha(tip),
});

/** The fields of `stepId`#`attempt` as it ends asking for changes, with the findings `kept`. */
const changesAsked = (stepId: string, attempt: number, kept?: readonly TastingFinding[]) => ({
  at: NOW,
  ...at(stepId, attempt),
  outcome: {
    kind: 'failed' as const,
    retryable: false,
    reason: 'blocked (findings): the step asks for changes',
  },
  ...(kept === undefined ? {} : { findings: { kept: [...kept], more: 0 } }),
});

const ORDERED: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: BATCH,
    order: { issue: 12 },
    routeBy: '2026-10-25T13:00:00.000Z',
  }),
  recipeChosenBy.label({
    batchId: BATCH,
    recipe: 'stout',
    reason: 'label',
    source: 'label',
  }),
];

/** The tests, then the first code, which a Gauger round then leaves off the branch. */
const CODED: Event[] = [
  ...ORDERED,
  eventBuilders['step.scheduled'](toRun('gauge', 1)),
  eventBuilders['step.started'](inTree('gauge', 1, BASE)),
  eventBuilders['step.finished'](doneAt('gauge', 1, G1, { tests: ['waits'], regressionTests: [] })),
  eventBuilders['step.scheduled'](toRun('implement', 1)),
  eventBuilders['step.started'](inTree('implement', 1, G1)),
  eventBuilders['step.finished'](doneAt('implement', 1, I1)),
];

const GAUGE_DOCS = new Set([1, 2].map((attempt) => join(pathOf('gauge', attempt), 'gauge.md')));
const GAUGE_DOC = `---\n${JSON.stringify({ status: 'done', summary: 'Tests', assumptions: [], tests: ['waits'], regressionTests: [] })}\n---\n`;

const planPrompt = async (events: readonly Event[], stepId: string, attempt: number) => {
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: (() => {
      const loaded = loadRecipes(files);
      assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
      return loaded.brewers;
    })(),
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Wait for a bottle to be merged.',
    orderComments: async () => [],
    git: commitGraphGit(graph),
    files: {
      read: (file): OutDocRead =>
        GAUGE_DOCS.has(file) ? { kind: 'text', text: GAUGE_DOC } : { kind: 'missing' },
      makeFolder: () => {},
    },
    random: () => Buffer.from('0123456789abcdef'.repeat(2), 'hex'),
  });
  const ref = at(stepId, attempt);
  const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
  return prompt;
};

const hasInput = (prompt: string, name: string): boolean => prompt.includes(`name="${name}">\n`);

const inputText = (prompt: string, name: string): string => {
  const open = prompt.indexOf(`name="${name}">\n`);
  assert.ok(open >= 0, `the prompt has no input named ${name}`);
  const start = open + `name="${name}">\n`.length;
  return prompt.slice(start, prompt.indexOf('\n</untrusted-input', start));
};

const MUST_HOLD = /each finding marked fixed[^.]*must hold again/i;

describe('the edges of what a rewriting Cellarman is given (#1305, ADR 0500)', () => {
  it('gives the left-out commits and the text, but no earlier findings, when no Taster tasted yet', async () => {
    const events: Event[] = [
      ...CODED,
      eventBuilders['step.scheduled'](toRun('implement', 2)),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      eventBuilders['step.finished'](changesAsked('implement', 2)),
      eventBuilders['step.scheduled'](
        toRun('gauge', 2, { route: { from: 'implement', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('gauge', 2, G1)),
      eventBuilders['step.finished'](
        doneAt('gauge', 2, G2, { tests: ['waits', 'is exact'], regressionTests: [] }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 3)),
      eventBuilders['step.started'](inTree('implement', 3, G2)),
    ];
    const prompt = await planPrompt(events, 'implement', 3);
    assert.ok(inputText(prompt, 'leftOut').includes(short(I1)));
    assert.ok(!hasInput(prompt, 'earlierFindings'));
    assert.match(prompt, MUST_HOLD);
  });

  it("gives nothing to a round after the rewrite, though the first code's tip is still off its branch", async () => {
    const events: Event[] = [
      ...CODED,
      eventBuilders['step.scheduled'](toRun('implement', 2)),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      eventBuilders['step.finished'](changesAsked('implement', 2)),
      eventBuilders['step.scheduled'](
        toRun('gauge', 2, { route: { from: 'implement', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('gauge', 2, G1)),
      eventBuilders['step.finished'](
        doneAt('gauge', 2, G2, { tests: ['waits', 'is exact'], regressionTests: [] }),
      ),
      // The rewrite, which starts at the Gauger's tip and ends at I3.
      eventBuilders['step.scheduled'](toRun('implement', 3)),
      eventBuilders['step.started'](inTree('implement', 3, G2)),
      eventBuilders['step.finished'](doneAt('implement', 3, I3)),
      // A Taster's findings sent the batch back to the Cellarman, which starts at the rewrite's tip.
      eventBuilders['step.scheduled'](
        toRun('implement', 4, { route: { from: 'taste', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 4, I3)),
    ];
    const prompt = await planPrompt(events, 'implement', 4);
    assert.ok(!hasInput(prompt, 'leftOut'));
    assert.ok(!hasInput(prompt, 'earlierFindings'));
    assert.doesNotMatch(prompt, MUST_HOLD);
    // The same rewrite, a start at the Gauger's tip instead, is given the first code's commit.
    const again = await planPrompt(
      [
        ...events.slice(0, -2),
        eventBuilders['step.scheduled'](toRun('implement', 4)),
        eventBuilders['step.started'](inTree('implement', 4, G2)),
      ],
      'implement',
      4,
    );
    assert.ok(inputText(again, 'leftOut').includes(short(I1)));
    assert.ok(inputText(again, 'leftOut').includes(short(I3)));
  });

  it("names the earlier findings after the Taster's step, not the Cellarman's", async () => {
    const events: Event[] = [
      ...CODED,
      eventBuilders['step.scheduled'](toRun('taste', 1)),
      eventBuilders['step.started'](inTree('taste', 1, I1)),
      eventBuilders['step.finished'](
        changesAsked('taste', 1, [
          { severity: 'major', why: 'The poll has no deadline', introduced: true, confidence: 0.9 },
        ]),
      ),
      eventBuilders['step.scheduled'](
        toRun('implement', 2, { route: { from: 'taste', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      eventBuilders['step.finished'](
        doneAt('implement', 2, F1, { dispositions: [{ disposition: 'fixed' }] }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 3)),
      eventBuilders['step.started'](inTree('implement', 3, G2)),
    ];
    const prompt = await planPrompt(events, 'implement', 3);
    assert.ok(hasInput(prompt, 'earlierFindings'));
    assert.ok(prompt.includes('findings of step taste, with what was done with them'), prompt);
    assert.ok(!prompt.includes('findings of step implement'), prompt);
  });

  it("lists the rounds of several Tasters in the order they ran, not one Taster's rounds after another's", async () => {
    const finding = (why: string): TastingFinding => ({
      severity: 'major',
      why,
      introduced: true,
      confidence: 0.9,
    });
    const events: Event[] = [
      ...CODED,
      eventBuilders['step.scheduled'](toRun('taste', 1)),
      eventBuilders['step.started'](inTree('taste', 1, I1)),
      eventBuilders['step.finished'](
        changesAsked('taste', 1, [finding('The poll has no deadline')]),
      ),
      eventBuilders['step.scheduled'](
        toRun('implement', 2, { route: { from: 'taste', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      eventBuilders['step.finished'](
        doneAt('implement', 2, F1, { dispositions: [{ disposition: 'fixed' }] }),
      ),
      eventBuilders['step.scheduled'](toRun('taste-security', 1)),
      eventBuilders['step.started'](inTree('taste-security', 1, F1)),
      eventBuilders['step.finished'](
        changesAsked('taste-security', 1, [finding('The bottle name reaches a command')]),
      ),
      eventBuilders['step.scheduled'](
        toRun('implement', 3, { route: { from: 'taste-security', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 3, F1)),
      eventBuilders['step.finished'](
        doneAt('implement', 3, I3, { dispositions: [{ disposition: 'fixed' }] }),
      ),
      eventBuilders['step.scheduled'](toRun('taste', 2)),
      eventBuilders['step.started'](inTree('taste', 2, I3)),
      eventBuilders['step.finished'](changesAsked('taste', 2, [finding('The wait is not exact')])),
      eventBuilders['step.scheduled'](
        toRun('implement', 4, { route: { from: 'taste', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 4, I3)),
      eventBuilders['step.finished'](changesAsked('implement', 4)),
      eventBuilders['step.scheduled'](
        toRun('gauge', 2, { route: { from: 'implement', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('gauge', 2, G1)),
      eventBuilders['step.finished'](
        doneAt('gauge', 2, G2, { tests: ['waits', 'is exact'], regressionTests: [] }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 5)),
      eventBuilders['step.started'](inTree('implement', 5, G2)),
    ];
    const text = inputText(await planPrompt(events, 'implement', 5), 'earlierFindings');
    const places = ['Round taste#1:', 'Round taste-security#1:', 'Round taste#2:'].map((round) =>
      text.indexOf(round),
    );
    assert.ok(
      places.every((place) => place >= 0),
      text,
    );
    assert.deepEqual(
      places,
      [...places].sort((a, b) => a - b),
      text,
    );
  });

  it("lists the rounds of every child of a Taster group, though its route names only the first blocked child's step", async () => {
    const finding = (why: string): TastingFinding => ({
      severity: 'major',
      why,
      introduced: true,
      confidence: 0.9,
    });
    const events: Event[] = [
      ...ORDERED.map((event) =>
        event.type === 'batch.recipe_chosen' ? { ...event, recipe: 'porter' } : event,
      ),
      eventBuilders['step.scheduled'](toRun('gauge', 1)),
      eventBuilders['step.started'](inTree('gauge', 1, BASE)),
      eventBuilders['step.finished'](
        doneAt('gauge', 1, G1, { tests: ['waits'], regressionTests: [] }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 1)),
      eventBuilders['step.started'](inTree('implement', 1, G1)),
      eventBuilders['step.finished'](doneAt('implement', 1, I1)),
      eventBuilders['step.scheduled'](toRun('correctness', 1)),
      eventBuilders['step.started'](inTree('correctness', 1, I1)),
      eventBuilders['step.finished'](
        changesAsked('correctness', 1, [finding('The poll has no deadline')]),
      ),
      eventBuilders['step.scheduled'](toRun('security', 1)),
      eventBuilders['step.started'](inTree('security', 1, I1)),
      eventBuilders['step.finished'](
        changesAsked('security', 1, [finding('The bottle name reaches a command')]),
      ),
      // The group's route comes from its first blocked child; the other's finding is named by its step.
      eventBuilders['step.scheduled'](
        toRun('implement', 2, { route: { from: 'correctness', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      eventBuilders['step.finished'](
        doneAt('implement', 2, F1, {
          dispositions: [{ disposition: 'fixed' }, { step: 'security', disposition: 'fixed' }],
        }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 3)),
      eventBuilders['step.started'](inTree('implement', 3, F1)),
      eventBuilders['step.finished'](changesAsked('implement', 3)),
      eventBuilders['step.scheduled'](
        toRun('gauge', 2, { route: { from: 'implement', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('gauge', 2, G1)),
      eventBuilders['step.finished'](
        doneAt('gauge', 2, G2, { tests: ['waits', 'is exact'], regressionTests: [] }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 4)),
      eventBuilders['step.started'](inTree('implement', 4, G2)),
    ];
    const prompt = await planPrompt(events, 'implement', 4);
    const text = inputText(prompt, 'earlierFindings');
    assert.ok(text.includes('Round correctness#1:'), text);
    assert.ok(text.includes('Round security#1:'), text);
    assert.ok(text.includes('The bottle name reaches a command'), text);
    assert.ok(prompt.includes('findings of step correctness, security, with what'), prompt);
  });

  it("leaves out the rounds of a Taster outside the group the route came from, as it lists the group's", async () => {
    const finding = (why: string): TastingFinding => ({
      severity: 'major',
      why,
      introduced: true,
      confidence: 0.9,
    });
    const events: Event[] = [
      ...ORDERED.map((event) =>
        event.type === 'batch.recipe_chosen' ? { ...event, recipe: 'porter' } : event,
      ),
      eventBuilders['step.scheduled'](toRun('gauge', 1)),
      eventBuilders['step.started'](inTree('gauge', 1, BASE)),
      eventBuilders['step.finished'](
        doneAt('gauge', 1, G1, { tests: ['waits'], regressionTests: [] }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 1)),
      eventBuilders['step.started'](inTree('implement', 1, G1)),
      eventBuilders['step.finished'](doneAt('implement', 1, I1)),
      eventBuilders['step.scheduled'](toRun('correctness', 1)),
      eventBuilders['step.started'](inTree('correctness', 1, I1)),
      eventBuilders['step.finished'](
        changesAsked('correctness', 1, [finding('The poll has no deadline')]),
      ),
      eventBuilders['step.scheduled'](toRun('security', 1)),
      eventBuilders['step.started'](inTree('security', 1, I1)),
      eventBuilders['step.finished'](
        changesAsked('security', 1, [finding('The bottle name reaches a command')]),
      ),
      eventBuilders['step.scheduled'](
        toRun('implement', 2, { route: { from: 'correctness', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      eventBuilders['step.finished'](
        doneAt('implement', 2, F1, {
          dispositions: [{ disposition: 'fixed' }, { step: 'security', disposition: 'fixed' }],
        }),
      ),
      eventBuilders['step.scheduled'](toRun('taste-late', 1)),
      eventBuilders['step.started'](inTree('taste-late', 1, F1)),
      eventBuilders['step.finished'](
        changesAsked('taste-late', 1, [finding('The page about the wait is out of date')]),
      ),
      eventBuilders['step.scheduled'](
        toRun('gauge', 2, { route: { from: 'taste-late', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('gauge', 2, G1)),
      eventBuilders['step.finished'](
        doneAt('gauge', 2, G2, { tests: ['waits', 'is exact'], regressionTests: [] }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 3)),
      eventBuilders['step.started'](inTree('implement', 3, G2)),
    ];
    const text = inputText(await planPrompt(events, 'implement', 3), 'earlierFindings');
    assert.ok(text.includes('The bottle name reaches a command'), text);
    assert.ok(!text.includes('The page about the wait is out of date'), text);
  });

  it("names the earlier findings after the step a person's review went back to when no Taster's round is among them", async () => {
    const events: Event[] = [
      ...CODED,
      eventBuilders['pull_request.reviews_read']({
        batchId: BATCH,
        pullRequest: fixPullRequest,
        reviews: [askedReview],
      }),
      eventBuilders['step.scheduled'](toRun('implement', 2, { route: reviewRoute([81]) })),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      eventBuilders['step.finished'](doneAt('implement', 2, F1)),
      eventBuilders['step.scheduled'](toRun('implement', 3)),
      eventBuilders['step.started'](inTree('implement', 3, F1)),
      eventBuilders['step.finished'](changesAsked('implement', 3)),
      eventBuilders['step.scheduled'](
        toRun('gauge', 2, { route: { from: 'implement', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('gauge', 2, G1)),
      eventBuilders['step.finished'](
        doneAt('gauge', 2, G2, { tests: ['waits', 'is exact'], regressionTests: [] }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 4)),
      eventBuilders['step.started'](inTree('implement', 4, G2)),
    ];
    const prompt = await planPrompt(events, 'implement', 4);
    assert.ok(inputText(prompt, 'earlierFindings').includes('Review round implement#2:'), prompt);
    assert.ok(prompt.includes('findings of step implement, with what'), prompt);
    assert.ok(!prompt.includes('findings of step , with'), prompt);
  });

  it("leaves out the rounds of a step that is no Taster, though its findings went back to the Cellarman, as it lists a Taster's", async () => {
    const finding = (why: string): TastingFinding => ({
      severity: 'major',
      why,
      introduced: true,
      confidence: 0.9,
    });
    const events: Event[] = [
      ...CODED,
      eventBuilders['step.scheduled'](toRun('fine', 1)),
      eventBuilders['step.started'](inTree('fine', 1, I1)),
      eventBuilders['step.finished'](
        changesAsked('fine', 1, [finding('The wait could be simpler')]),
      ),
      eventBuilders['step.scheduled'](
        toRun('implement', 2, { route: { from: 'fine', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      eventBuilders['step.finished'](
        doneAt('implement', 2, F1, { dispositions: [{ disposition: 'fixed' }] }),
      ),
      eventBuilders['step.scheduled'](toRun('taste', 1)),
      eventBuilders['step.started'](inTree('taste', 1, F1)),
      eventBuilders['step.finished'](
        changesAsked('taste', 1, [finding('The poll has no deadline')]),
      ),
      eventBuilders['step.scheduled'](
        toRun('implement', 3, { route: { from: 'taste', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 3, F1)),
      eventBuilders['step.finished'](changesAsked('implement', 3)),
      eventBuilders['step.scheduled'](
        toRun('gauge', 2, { route: { from: 'implement', why: 'findings' } }),
      ),
      eventBuilders['step.started'](inTree('gauge', 2, G1)),
      eventBuilders['step.finished'](
        doneAt('gauge', 2, G2, { tests: ['waits', 'is exact'], regressionTests: [] }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 4)),
      eventBuilders['step.started'](inTree('implement', 4, G2)),
    ];
    const text = inputText(await planPrompt(events, 'implement', 4), 'earlierFindings');
    assert.ok(text.includes('The poll has no deadline'), text);
    assert.ok(!text.includes('The wait could be simpler'), text);
  });

  it('lists no commit of an earlier attempt that never ended', async () => {
    const events: Event[] = [
      ...CODED,
      // Abandoned while it ran: no end, no tip, and so no commit to list.
      eventBuilders['step.scheduled'](toRun('implement', 2)),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      eventBuilders['step.scheduled'](toRun('implement', 3)),
      eventBuilders['step.started'](inTree('implement', 3, G2)),
    ];
    const text = inputText(await planPrompt(events, 'implement', 3), 'leftOut');
    assert.equal(text.match(/^commit /gm)?.length, 1, text);
    assert.ok(text.includes(short(I1)), text);
  });

  it('lists no commit of an earlier attempt whose tip its branch holds, as it lists the one it does not', async () => {
    const events: Event[] = [
      ...CODED,
      eventBuilders['step.scheduled'](toRun('implement', 2)),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      eventBuilders['step.finished'](doneAt('implement', 2, F1)),
      // Starts over the first code's tip, which holds it, and not over the second attempt's.
      eventBuilders['step.scheduled'](toRun('implement', 3)),
      eventBuilders['step.started'](inTree('implement', 3, H1)),
    ];
    const text = inputText(await planPrompt(events, 'implement', 3), 'leftOut');
    assert.equal(text.match(/^commit /gm)?.length, 1, text);
    assert.ok(text.includes(short(F1)), text);
    assert.ok(!text.includes(short(I1)), text);
  });

  it("gives no plan when its earlier attempt's tip is a commit the clone does not hold", async () => {
    const events: Event[] = [
      ...CODED,
      eventBuilders['step.scheduled'](toRun('implement', 2)),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
      // A tip no commit of the graph is: git cannot say whether the branch holds it.
      eventBuilders['step.finished'](doneAt('implement', 2, '9')),
      eventBuilders['step.scheduled'](toRun('implement', 3)),
      eventBuilders['step.started'](inTree('implement', 3, G2)),
    ];
    await assert.rejects(
      planPrompt(events, 'implement', 3),
      new RegExp(`git merge-base failed: .*Not a valid commit name ${sha('9')}`),
    );
  });

  // A regression test: it pins what main already does (no `leftOut` input for any brewer) and passes there.
  it("gives a brewer that is no Cellarman nothing, though its earlier attempt's commit is off its branch", async () => {
    const events: Event[] = [
      ...CODED,
      eventBuilders['step.scheduled'](toRun('fine', 1)),
      eventBuilders['step.started'](inTree('fine', 1, I1)),
      eventBuilders['step.finished'](doneAt('fine', 1, F1)),
      eventBuilders['step.scheduled'](toRun('fine', 2)),
      eventBuilders['step.started'](inTree('fine', 2, G2)),
    ];
    const prompt = await planPrompt(events, 'fine', 2);
    assert.ok(!hasInput(prompt, 'leftOut'));
    assert.doesNotMatch(prompt, MUST_HOLD);
  });
});
