// A Cellarman a person rewinds to is given the findings of the last taste round that ended with
// findings, as the route input a findings route gives, each with what was done with it so far (#1935).
// Read through the attempt plan: the prompt of the attempt the rewind schedules.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { MAX_ROUTE_INPUT_BYTES } from '../../src/brewers/input-text.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Disposition, TastingFinding } from '../../src/schemas/out-doc.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { commitGraphGit, type GraphCommit } from '../helpers/commit-graph-git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';

const deadline: TastingFinding = {
  file: 'src/wait.ts',
  line: 12,
  severity: 'major',
  why: 'The poll has no deadline',
  introduced: true,
  confidence: 0.9,
};
const cap: TastingFinding = {
  file: 'src/retry.ts',
  severity: 'minor',
  why: 'Five tries\nis too few',
  introduced: true,
  confidence: 0.9,
};
const audit: TastingFinding = {
  file: 'src/audit.ts',
  line: 7,
  severity: 'major',
  why: 'The audit trail drops the actor',
  introduced: true,
  confidence: 0.9,
};
const drift: TastingFinding = {
  file: 'src/cache.ts',
  line: 40,
  severity: 'major',
  why: 'The cache never expires',
  introduced: true,
  confidence: 0.9,
};
const log: TastingFinding = {
  severity: 'blocker',
  why: 'The order asks for a log line',
  introduced: true,
  confidence: 0.9,
};

const fixedDeadline: Disposition = { file: 'src/wait.ts', line: 12, disposition: 'fixed' };
const dismissedCap: Disposition = {
  file: 'src/retry.ts',
  disposition: 'dismissed',
  why: 'The order\nsets the cap',
};

// Commits are told apart by a letter. Built at run time, never written as a literal.
const sha = (letter: string): string => letter.repeat(40);
const BASE = 'd';
const G1 = 'e';
const I1 = '3';
const I2 = '4';
const I3 = '5';

const graph: ReadonlyMap<string, GraphCommit> = new Map<string, GraphCommit>([
  [sha(BASE), { parents: [], subject: 'Start', diff: '' }],
  [sha(G1), { parents: [sha(BASE)], subject: 'Add the tests', diff: '' }],
  [sha(I1), { parents: [sha(G1)], subject: 'Wait for a bottle', diff: '' }],
  [sha(I2), { parents: [sha(I1)], subject: 'Back off the poll', diff: '' }],
  [sha(I3), { parents: [sha(I2)], subject: 'Log the wait', diff: '' }],
]);

const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
const files = {
  ...noFiles,
  recipes: [
    {
      path: 'recipes/stout.jsonc',
      text: recipeText(
        'stout',
        [
          brewerStep('gauge', 'gauger'),
          checkStep('red', 'test', {
            expect: 'fail',
            of: 'gauge',
            onFail: { goto: 'gauge', maxRounds: 1 },
          }),
          brewerStep('implement', 'cellarman', {
            onBlocked: { findings: { goto: 'gauge', maxRounds: 1 } },
          }),
          // Its findings go to the Gauger, as the tests of the change are what they ask for.
          brewerStep('taste', 'taster', {
            lens: 'diff/correctness',
            onFindings: { goto: 'gauge', maxRounds: 3 },
          }),
          { action: 'openPullRequest' },
        ],
        { testFirst: true },
      ),
    },
  ],
};

const DEADLINE = '2026-10-25T13:00:00.000Z';
const NOW = '2026-10-15T12:00:00.000Z';
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const BATCH = '12-1';

const at = (stepId: string, attempt: number) => ({ batchId: BATCH, stepId, attempt });
const pathOf = (stepId: string, attempt: number) => join('/work', `${stepId}-${attempt}`);
const toRun = (stepId: string, attempt: number, more: object = {}) => ({
  ...at(stepId, attempt),
  deadlineAt: DEADLINE,
  ...more,
});
const inTree = (stepId: string, attempt: number, letter: string) => ({
  at: NOW,
  ...at(stepId, attempt),
  session: { id: SESSION, agent: 'claude_sub', worktree: pathOf(stepId, attempt) },
  worktree: {
    repo: 'acme/api',
    path: pathOf(stepId, attempt),
    branch: `foedrum/${BATCH}/${stepId}-${attempt}`,
    commit: sha(letter),
  },
});
const doneAt = (stepId: string, attempt: number, tip?: string, output: object = {}) => ({
  at: NOW,
  ...at(stepId, attempt),
  outcome: {
    kind: 'succeeded' as const,
    output: { status: 'done', summary: 'Done', assumptions: [], ...output },
  },
  ...(tip === undefined ? {} : { tip: sha(tip) }),
});
const changesAsked = (
  stepId: string,
  attempt: number,
  kept: readonly TastingFinding[],
  more = 0,
) => ({
  at: NOW,
  ...at(stepId, attempt),
  outcome: {
    kind: 'failed' as const,
    retryable: false,
    reason: 'blocked (findings): the Taster asks for changes',
  },
  findings: { kept: [...kept], more },
});
const approved = (stepId: string, attempt: number) =>
  doneAt(stepId, attempt, undefined, { verdict: 'approve', findings: [] });
const stopped = (stepId: string, attempt: number) => ({
  at: NOW,
  ...at(stepId, attempt),
  outcome: {
    kind: 'failed' as const,
    retryable: false,
    reason:
      'blocked (divergence): the out doc says done, but the brewer made no commit since 5da06d7: nothing changed',
  },
});
const routedBy = (from: string) => ({ route: { from, why: 'findings' } });

const ORDERED: Event[] = [
  eventBuilders['batch.ordered']({ batchId: BATCH, order: { issue: 12 }, routeBy: DEADLINE }),
  recipeChosenBy.label({ batchId: BATCH, recipe: 'stout', reason: 'label', source: 'label' }),
];

/** The tests, and the first code. */
const FIRST_CODE: Event[] = [
  ...ORDERED,
  eventBuilders['step.scheduled'](toRun('gauge', 1)),
  eventBuilders['step.started'](inTree('gauge', 1, BASE)),
  eventBuilders['step.finished'](doneAt('gauge', 1, G1, { tests: ['waits'] })),
  eventBuilders['step.scheduled'](toRun('implement', 1)),
  eventBuilders['step.started'](inTree('implement', 1, G1)),
  eventBuilders['step.finished'](doneAt('implement', 1, I1)),
];

/** The taste round that asked for changes: its Cellarman round answered it. */
const TASTE_ANSWERED: Event[] = [
  eventBuilders['step.scheduled'](toRun('taste', 1)),
  eventBuilders['step.started'](inTree('taste', 1, I1)),
  eventBuilders['step.finished'](changesAsked('taste', 1, [deadline, cap])),
  eventBuilders['step.scheduled'](toRun('implement', 2, routedBy('taste'))),
  eventBuilders['step.started'](inTree('implement', 2, I1)),
  eventBuilders['step.finished'](
    doneAt('implement', 2, I2, { dispositions: [fixedDeadline, dismissedCap] }),
  ),
];

/**
 * Batch 352's stop: the final taste asked for changes, its route went to the Gauger, whose round
 * ended with no commit. The batch is Stuck, and a person rewinds it to the Cellarman.
 */
const STUCK_AFTER_TASTE: Event[] = [
  ...FIRST_CODE,
  ...TASTE_ANSWERED,
  eventBuilders['step.scheduled'](toRun('taste', 2)),
  eventBuilders['step.started'](inTree('taste', 2, I2)),
  eventBuilders['step.finished'](changesAsked('taste', 2, [audit, log])),
  eventBuilders['step.scheduled'](toRun('gauge', 2, routedBy('taste'))),
  eventBuilders['step.started'](inTree('gauge', 2, I2)),
  eventBuilders['step.finished'](stopped('gauge', 2)),
];

/** A person's rewind of the batch to `stepId`, which put the batch at commit `letter`. */
const rewoundTo = (stepId: string, letter: string, note?: string): Event =>
  eventBuilders['batch.rewound']({
    batchId: BATCH,
    toStepId: stepId,
    by: 'octocat',
    via: 'terminal',
    shas: { 'acme/api': sha(letter) },
    ...(note === undefined ? {} : { note }),
  });

/** The attempt a rewind scheduled, started in its own worktree at commit `letter`. */
const running = (stepId: string, attempt: number, letter: string): Event[] => [
  eventBuilders['step.scheduled'](toRun(stepId, attempt)),
  eventBuilders['step.started'](inTree(stepId, attempt, letter)),
];

const GAUGE_DOCS: Record<string, string> = Object.fromEntries(
  [1, 2].map((attempt) => [
    join(pathOf('gauge', attempt), 'gauge.md'),
    `---\n${JSON.stringify({ status: 'done', summary: 'Tests', assumptions: [], tests: ['waits'], regressionTests: [] })}\n---\n`,
  ]),
);

/** The prompt of attempt `attempt` of `stepId` after `events`. */
const planRound = async (events: readonly Event[], stepId: string, attempt: number) => {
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
      read: (file): OutDocRead => {
        const text = GAUGE_DOCS[file];
        return text === undefined ? { kind: 'missing' } : { kind: 'text', text };
      },
      makeFolder: () => {},
    },
    random: () => Buffer.from('0123456789abcdef'.repeat(2), 'hex'),
  });
  const ref = at(stepId, attempt);
  const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
  return prompt;
};

/** Whether `prompt` has an input named `name`. */
const hasInput = (prompt: string, name: string): boolean => prompt.includes(`name="${name}">\n`);

/** The text of the input `name` in `prompt`. */
const inputText = (prompt: string, name: string): string => {
  const open = prompt.indexOf(`name="${name}">\n`);
  assert.ok(open >= 0, `the prompt has no input named ${name}`);
  const start = open + `name="${name}">\n`.length;
  return prompt.slice(start, prompt.indexOf('\n</untrusted-input', start));
};

/**
 * What the input says of the finding whose text is `why`: its line and the lines under it, up to the
 * next finding, so a disposition on a line of its own is read with it.
 */
const aboutFinding = (text: string, why: string): string => {
  const lines = text.split('\n');
  const first = lines.findIndex((line) => line.includes(why));
  assert.ok(first >= 0, `the input does not name the finding "${why}":\n${text}`);
  const next = lines.findIndex((line, at) => at > first && /^(- |\S.*:$|$)/.test(line));
  return lines.slice(first, next < 0 ? undefined : next).join('\n');
};

const NOTE = 'Answer the final taste findings on this rename, except the one on retry.ts';

describe('a Cellarman rewound after a taste round with findings gets those findings (#1935)', () => {
  const rewound = [
    ...STUCK_AFTER_TASTE,
    rewoundTo('implement', I2, NOTE),
    ...running('implement', 3, I2),
  ];

  it('a Cellarman rewound after a taste round with findings gets those findings', async () => {
    const prompt = await planRound(rewound, 'implement', 3);
    assert.ok(hasInput(prompt, 'route'), 'the rewound Cellarman has no route input');
    const text = inputText(prompt, 'route');
    assert.ok(text.includes('The audit trail drops the actor'), text);
    assert.ok(text.includes('The order asks for a log line'), text);
  });

  it('shows a finding no round answered as open', async () => {
    const text = inputText(await planRound(rewound, 'implement', 3), 'route');
    assert.match(aboutFinding(text, 'The audit trail drops the actor'), /\bopen\b/);
    assert.match(aboutFinding(text, 'The order asks for a log line'), /\bopen\b/);
  });

  it('gives the findings of the latest taste round only, not those of the round before it', async () => {
    const text = inputText(await planRound(rewound, 'implement', 3), 'route');
    assert.ok(text.includes('The audit trail drops the actor'), text);
    assert.ok(!text.includes('The poll has no deadline'), text);
    assert.ok(!text.includes('is too few'), text);
  });

  it("gives a finding a later round fixed or dismissed that round's disposition", async () => {
    // The taste round asked for changes, the Cellarman answered it, and the next taste round approved.
    const events = [
      ...FIRST_CODE,
      ...TASTE_ANSWERED,
      eventBuilders['step.scheduled'](toRun('taste', 2)),
      eventBuilders['step.started'](inTree('taste', 2, I2)),
      eventBuilders['step.finished'](approved('taste', 2)),
      rewoundTo('implement', I2),
      ...running('implement', 3, I2),
    ];
    const text = inputText(await planRound(events, 'implement', 3), 'route');
    assert.match(aboutFinding(text, 'The poll has no deadline'), /\bfixed\b/);
    assert.match(aboutFinding(text, 'is too few'), /\bdismissed\b.*The order sets the cap/s);
    assert.doesNotMatch(aboutFinding(text, 'The poll has no deadline'), /\bopen\b/);
  });

  it('gives the findings of the taste round before the latest rewind, not of the rounds before an earlier one', async () => {
    // The first rewind's code was tasted again: asked for changes on another finding, and a second rewind.
    const events = [
      ...rewound,
      eventBuilders['step.finished'](doneAt('implement', 3, I3)),
      eventBuilders['step.scheduled'](toRun('taste', 3)),
      eventBuilders['step.started'](inTree('taste', 3, I3)),
      eventBuilders['step.finished'](changesAsked('taste', 3, [drift])),
      eventBuilders['step.scheduled'](toRun('gauge', 3, routedBy('taste'))),
      eventBuilders['step.started'](inTree('gauge', 3, I3)),
      eventBuilders['step.finished'](stopped('gauge', 3)),
      rewoundTo('implement', I3),
      ...running('implement', 4, I3),
    ];
    const text = inputText(await planRound(events, 'implement', 4), 'route');
    assert.ok(text.includes('The cache never expires'), text);
    assert.ok(!text.includes('The audit trail drops the actor'), text);
    assert.ok(!text.includes('The order asks for a log line'), text);
    assert.ok(!text.includes('The poll has no deadline'), text);
  });

  it('holds the findings of a long round to the most a route input holds, keeping its start', async () => {
    // A hundred findings of a thousand characters each: more than a route input holds.
    const many: TastingFinding[] = Array.from({ length: 100 }, (_, number) => ({
      file: `src/part-${number}.ts`,
      line: number + 1,
      severity: 'minor',
      why: `Finding ${number}: ${'x'.repeat(900)}`,
      introduced: true,
      confidence: 0.9,
    }));
    const events = [
      ...FIRST_CODE,
      eventBuilders['step.scheduled'](toRun('taste', 1)),
      eventBuilders['step.started'](inTree('taste', 1, I1)),
      eventBuilders['step.finished'](changesAsked('taste', 1, many)),
      eventBuilders['step.scheduled'](toRun('gauge', 2, routedBy('taste'))),
      eventBuilders['step.started'](inTree('gauge', 2, I1)),
      eventBuilders['step.finished'](stopped('gauge', 2)),
      rewoundTo('implement', I1),
      ...running('implement', 2, I1),
    ];
    const text = inputText(await planRound(events, 'implement', 2), 'route');
    assert.ok(text.includes('Finding 0: '), 'the start of the list stays');
    assert.ok(Buffer.byteLength(text) <= MAX_ROUTE_INPUT_BYTES, `${Buffer.byteLength(text)} bytes`);
  });
});

describe('a rewound attempt that gets no findings stays as it is (#1935)', () => {
  it('a Cellarman rewound with no taste findings before it gets no findings input', async () => {
    // The only taste round approved: nothing was found, so the rewound Cellarman has none to answer.
    const events = [
      ...FIRST_CODE,
      eventBuilders['step.scheduled'](toRun('taste', 1)),
      eventBuilders['step.started'](inTree('taste', 1, I1)),
      eventBuilders['step.finished'](approved('taste', 1)),
      rewoundTo('implement', I1, NOTE),
      ...running('implement', 2, I1),
    ];
    const prompt = await planRound(events, 'implement', 2);
    assert.ok(!hasInput(prompt, 'route'));
    assert.ok(!hasInput(prompt, 'earlierFindings'));
    assert.ok(hasInput(prompt, 'rewind'), 'the rewound Cellarman still has the note of its rewind');
  });

  it('gives a Cellarman rewound before any taste round no findings input: regression test', async () => {
    const events = [...FIRST_CODE, rewoundTo('implement', G1), ...running('implement', 2, G1)];
    assert.ok(!hasInput(await planRound(events, 'implement', 2), 'route'));
  });

  it('gives a Taster rewound after a taste round with findings no route input: regression test', async () => {
    const events = [...STUCK_AFTER_TASTE, rewoundTo('taste', I2), ...running('taste', 3, I2)];
    assert.ok(!hasInput(await planRound(events, 'taste', 3), 'route'));
  });

  it('still gives the rewound Cellarman the note of its rewind beside its findings: regression test', async () => {
    const events = [
      ...STUCK_AFTER_TASTE,
      rewoundTo('implement', I2, NOTE),
      ...running('implement', 3, I2),
    ];
    const prompt = await planRound(events, 'implement', 3);
    assert.ok(inputText(prompt, 'rewind').includes(NOTE));
  });
});

describe('a rewound Cellarman answers the taste findings, and a later rewind shows how (#1935)', () => {
  const answered: Disposition[] = [
    { file: 'src/audit.ts', line: 7, disposition: 'fixed' },
    { disposition: 'dismissed', why: 'The order\nasks for no log line' },
  ];
  // The rewound Cellarman fixed the audit finding and dismissed the log one, and a second rewind
  // went to it again.
  const rewoundTwice = [
    ...STUCK_AFTER_TASTE,
    rewoundTo('implement', I2, NOTE),
    ...running('implement', 3, I2),
    eventBuilders['step.finished'](doneAt('implement', 3, I3, { dispositions: answered })),
    rewoundTo('implement', I3),
    ...running('implement', 4, I3),
  ];

  it("credits the dispositions of the Cellarman's rewound round to the round it answered", async () => {
    const text = inputText(await planRound(rewoundTwice, 'implement', 4), 'route');
    assert.match(aboutFinding(text, 'The audit trail drops the actor'), /\bfixed\b/);
    assert.match(
      aboutFinding(text, 'The order asks for a log line'),
      /\bdismissed\b.*asks for no log/s,
    );
    assert.doesNotMatch(aboutFinding(text, 'The audit trail drops the actor'), /\bopen\b/);
  });

  it('leaves a finding open that the rewound Cellarman gave no disposition', async () => {
    const events = [
      ...STUCK_AFTER_TASTE,
      rewoundTo('implement', I2),
      ...running('implement', 3, I2),
      eventBuilders['step.finished'](doneAt('implement', 3, I3, { dispositions: [answered[0]] })),
      rewoundTo('implement', I3),
      ...running('implement', 4, I3),
    ];
    const text = inputText(await planRound(events, 'implement', 4), 'route');
    assert.match(aboutFinding(text, 'The audit trail drops the actor'), /\bfixed\b/);
    assert.match(aboutFinding(text, 'The order asks for a log line'), /\bopen\b/);
  });
});

describe('a Cellarman gets the findings of a taste round only in the round a rewind scheduled (#1935)', () => {
  it('gives the Cellarman round after a rewind to the Gauger no findings input', async () => {
    // The rewind went to the Gauger: the Cellarman that runs after it is no rewound round.
    const events = [
      ...STUCK_AFTER_TASTE,
      rewoundTo('gauge', I2),
      ...running('gauge', 3, I2),
      eventBuilders['step.finished'](doneAt('gauge', 3, G1, { tests: ['waits'] })),
      ...running('implement', 3, G1),
    ];
    assert.ok(!hasInput(await planRoundIn(files, events, 'implement', 3), 'route'));
  });
});

/** The recipe of `STUCK_AFTER_TASTE`, with a Taster of the plan before the code. */
const withPlanTaster = {
  ...noFiles,
  recipes: [
    {
      path: 'recipes/stout.jsonc',
      text: recipeText(
        'stout',
        [
          brewerStep('plan', 'brewmaster'),
          brewerStep('taste-plan', 'taster', {
            lens: 'plan/coverage',
            onFindings: { goto: 'plan', maxRounds: 1 },
          }),
          brewerStep('implement', 'cellarman'),
          brewerStep('taste', 'taster', {
            lens: 'diff/correctness',
            onFindings: { goto: 'implement', maxRounds: 1 },
          }),
          { action: 'openPullRequest' },
        ],
        { testFirst: false },
      ),
    },
  ],
};

/** The prompt of attempt `attempt` of `stepId` after `events`, in the recipe of `recipeFiles`. */
const planRoundIn = async (
  recipeFiles: typeof files,
  events: readonly Event[],
  stepId: string,
  attempt: number,
) => {
  const loaded = loadRecipes(recipeFiles);
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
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
      // Every Gauger's attempt wrote the same out doc.
      read: (file): OutDocRead => {
        const text = GAUGE_DOCS[join(pathOf('gauge', 1), 'gauge.md')];
        return file.endsWith('gauge.md') && text !== undefined
          ? { kind: 'text', text }
          : { kind: 'missing' };
      },
      makeFolder: () => {},
    },
    random: () => Buffer.from('0123456789abcdef'.repeat(2), 'hex'),
  });
  const ref = at(stepId, attempt);
  return (await plans.plan({ ref, limits: plans.limits(ref) })).prompt;
};

describe('a rewound Cellarman is given the findings of the change, never those of a plan (#1935)', () => {
  const planFinding: TastingFinding = {
    severity: 'minor',
    why: 'The plan names no owner',
    introduced: true,
    confidence: 0.9,
  };

  it('gives the findings of the diff Taster, though a plan Taster before it also found something', async () => {
    const events = [
      ...ORDERED,
      eventBuilders['step.scheduled'](toRun('taste-plan', 1)),
      eventBuilders['step.started'](inTree('taste-plan', 1, BASE)),
      eventBuilders['step.finished'](
        doneAt('taste-plan', 1, undefined, { verdict: 'approve', findings: [planFinding] }),
      ),
      ...running('implement', 1, BASE),
      eventBuilders['step.finished'](doneAt('implement', 1, I1)),
      eventBuilders['step.scheduled'](toRun('taste', 1)),
      eventBuilders['step.started'](inTree('taste', 1, I1)),
      eventBuilders['step.finished'](changesAsked('taste', 1, [audit])),
      rewoundTo('implement', I1),
      ...running('implement', 2, I1),
    ];
    const text = inputText(await planRoundIn(withPlanTaster, events, 'implement', 2), 'route');
    assert.ok(text.includes('The audit trail drops the actor'), text);
    assert.ok(!text.includes('The plan names no owner'), text);
  });

  it('gives no findings input when only a plan Taster found something', async () => {
    const events = [
      ...ORDERED,
      eventBuilders['step.scheduled'](toRun('taste-plan', 1)),
      eventBuilders['step.started'](inTree('taste-plan', 1, BASE)),
      eventBuilders['step.finished'](
        doneAt('taste-plan', 1, undefined, { verdict: 'approve', findings: [planFinding] }),
      ),
      ...running('implement', 1, BASE),
      eventBuilders['step.finished'](doneAt('implement', 1, I1)),
      rewoundTo('implement', I1),
      ...running('implement', 2, I1),
    ];
    assert.ok(!hasInput(await planRoundIn(withPlanTaster, events, 'implement', 2), 'route'));
  });
});
