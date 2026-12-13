// Which prompts hold a person's decisions (ADR 1832): the note of an answer and of a rewind is kept
// on the batch, and every later attempt of every step reads them all, in the order given, as one
// input tagged as data. Brewery #322's shape: a fix answer's note reached its fix round alone, and
// the next implement round and the taste rounds after it never saw it.
// The attempt plans plan each attempt from the events folded; the files, the order's text and the
// random bytes are fakes, and no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { findingsStopEvents, findingsStopReason, openFindings } from '../helpers/findings-stop.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { stored } from '../helpers/stored-finding.ts';

const fixNote = 'Cut the rewind at the git ancestry of the base, never at a date';
const rewindNote = 'Keep the old status line as it is';
const at = '2026-10-15T12:00:00.000Z';
const sessionId = '0f8fad5b-d9cb-469f-a165-70867728950e';

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/stout.jsonc',
      text: recipeText('stout', [
        brewerStep('implement', 'brewmaster'),
        brewerStep('taste', 'brewmaster'),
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
/** Attempt `attempt` of `stepId` scheduled, under `route` when it has one, and started in a session. */
const runs = (stepId: string, attempt: number, route?: ScheduleRoute): Event[] => {
  const path = join('/work', `${stepId}-${attempt}`);
  return [
    eventBuilders['step.scheduled']({
      ...refOf(stepId, attempt),
      deadlineAt: at,
      ...(route === undefined ? {} : { route }),
    }),
    eventBuilders['step.started']({
      ...refOf(stepId, attempt),
      at,
      session: { id: sessionId, agent: 'claude_sub', worktree: path },
      worktree: {
        repo: 'acme/api',
        path,
        branch: `foedrum/12-1/${stepId}/${attempt}`,
        commit: 'c'.repeat(40),
      },
    }),
  ];
};
const implemented = (attempt: number): Event =>
  eventBuilders['step.finished']({
    ...refOf('implement', attempt),
    at,
    outcome: { kind: 'succeeded', output: null },
  });
const tastedBlocked = (attempt: number): Event =>
  eventBuilders['step.finished']({
    ...refOf('taste', attempt),
    at,
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (findings): the Taster asks for changes',
    },
    findings: { kept: openFindings.map(stored), more: 0 },
  });
const viaFindings = { from: 'taste', why: 'findings' } as const;

/**
 * Two rounds of implement and taste ran and the batch is Stuck on taste's findings; a person's
 * answer marks finding 1 fix and finding 2 ignore, with `note` when given, and implement#3, the fix
 * round, runs.
 */
const fixRound = (note?: string): Event[] => [
  ...findingsStopEvents({ batchId: '12-1', recipe: 'stout', at }),
  eventBuilders['batch.resumed']({
    batchId: '12-1',
    action: 'answer',
    findings: { fix: [1], ignore: [2] },
    ...(note === undefined ? {} : { note }),
  }),
  ...runs('implement', 3, viaFindings),
];
/** The fix round ended, and taste#3 reviews it. */
const tasteAfter = (note?: string): Event[] => [
  ...fixRound(note),
  implemented(3),
  ...runs('taste', 3),
];
/** taste#3 found more, and its route scheduled implement#4, a round no person's answer scheduled. */
const implementAgain = (note?: string): Event[] => [
  ...tasteAfter(note),
  tastedBlocked(3),
  ...runs('implement', 4, viaFindings),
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

/** The text of the prompt's input named `decisions`; none when it has none. */
const decisionsIn = (prompt: string): string | undefined =>
  /<untrusted-input-[0-9a-f]+ [^>]*name="decisions">\n([\s\S]*?)\n<\/untrusted-input-/.exec(
    prompt,
  )?.[1];

describe("a person's decisions travel with the batch (ADR 1832)", () => {
  it('gives the taste round after a fix round the note of the fix answer as a decision', async () => {
    const prompt = await promptOf(tasteAfter(fixNote), 'taste', 3);
    const decisions = decisionsIn(prompt);
    assert.ok(decisions?.includes(fixNote), prompt);
    assert.match(prompt, /source="[^"]*settled[^"]*" name="decisions">/);
  });

  it('gives the implement round a later route scheduled the note of the fix answer as a decision', async () => {
    const prompt = await promptOf(implementAgain(fixNote), 'implement', 4);
    assert.ok(decisionsIn(prompt)?.includes(fixNote), prompt);
  });

  it('gives a later round the note of a rewind as a decision too', async () => {
    const events = [
      ...findingsStopEvents({ batchId: '12-1', recipe: 'stout', at }),
      eventBuilders['batch.rewound']({
        batchId: '12-1',
        toStepId: 'implement',
        by: 'octocat',
        via: 'terminal',
        shas: { 'acme/api': 'a'.repeat(40) },
        note: rewindNote,
      }),
      ...runs('implement', 3),
      implemented(3),
      ...runs('taste', 3),
    ];
    const prompt = await promptOf(events, 'taste', 3);
    assert.ok(decisionsIn(prompt)?.includes(rewindNote), prompt);
  });

  it('gives every decision in the order a person gave it', async () => {
    const events = [
      ...findingsStopEvents({ batchId: '12-1', recipe: 'stout', at }),
      eventBuilders['batch.rewound']({
        batchId: '12-1',
        toStepId: 'implement',
        by: 'octocat',
        via: 'terminal',
        shas: { 'acme/api': 'a'.repeat(40) },
        note: rewindNote,
      }),
      ...runs('implement', 3),
      implemented(3),
      ...runs('taste', 3),
      tastedBlocked(3),
      eventBuilders['batch.stuck']({
        at,
        batchId: '12-1',
        reason: findingsStopReason(),
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: at,
      }),
      eventBuilders['batch.resumed']({
        batchId: '12-1',
        action: 'answer',
        findings: { fix: [1], ignore: [2] },
        note: fixNote,
      }),
      ...runs('implement', 4, viaFindings),
      implemented(4),
      ...runs('taste', 4),
    ];
    const decisions = decisionsIn(await promptOf(events, 'taste', 4)) ?? '';
    assert.ok(decisions.indexOf(rewindNote) >= 0, decisions);
    assert.ok(decisions.indexOf(fixNote) > decisions.indexOf(rewindNote), decisions);
  });

  it("gives a fix round after a rewind the rewind's note as a decision, as the answer's note takes its place", async () => {
    const events = [
      ...findingsStopEvents({ batchId: '12-1', recipe: 'stout', at }),
      eventBuilders['batch.rewound']({
        batchId: '12-1',
        toStepId: 'implement',
        by: 'octocat',
        via: 'terminal',
        shas: { 'acme/api': 'a'.repeat(40) },
        note: rewindNote,
      }),
      ...runs('implement', 3),
      implemented(3),
      ...runs('taste', 3),
      tastedBlocked(3),
      eventBuilders['batch.stuck']({
        at,
        batchId: '12-1',
        reason: findingsStopReason(),
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: at,
      }),
      eventBuilders['batch.resumed']({
        batchId: '12-1',
        action: 'answer',
        findings: { fix: [1], ignore: [2] },
        note: fixNote,
      }),
      ...runs('implement', 4, viaFindings),
    ];
    const prompt = await promptOf(events, 'implement', 4);
    assert.ok(decisionsIn(prompt)?.includes(rewindNote), prompt);
    assert.equal(prompt.split(fixNote).length - 1, 1, prompt);
  });

  it('gives a batch with no note no decisions input: regression test', async () => {
    const prompt = await promptOf(implementAgain(), 'implement', 4);
    assert.match(prompt, /name="order">\nAdd a --json flag\.\n/);
    assert.doesNotMatch(prompt, /name="decisions"/);
  });

  it('gives the fix round the note once, as its own input reads it: regression test', async () => {
    const prompt = await promptOf(fixRound(fixNote), 'implement', 3);
    assert.equal(prompt.split(fixNote).length - 1, 1, prompt);
  });
});
