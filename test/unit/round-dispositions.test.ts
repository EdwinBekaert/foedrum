// The step a findings route goes back to records a disposition for each finding, and a later
// tasting round gets them: the earlier rounds' findings, in the order the rounds
// ran, each with what the brewer the route brought back did with it, or open; and the engine's
// fixed text says never to raise a disposed finding again as it was.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { earlierFindingsInput, earlierFindingsText } from '../../src/brewers/attempt-rounds.ts';
import type { OutDocRead } from '../../src/brewers/runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Disposition, TastingFinding } from '../../src/schemas/out-doc.ts';
import type { Git } from '../../src/workspace/git.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { inputText, roundPrompt } from '../helpers/round-prompts.ts';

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
const loop: TastingFinding = {
  severity: 'minor',
  why: 'The retry loop sleeps without a jitter',
  introduced: false,
  confidence: 0.5,
};
const log: TastingFinding = {
  severity: 'blocker',
  why: 'The order asks for a log line',
  introduced: true,
  confidence: 0.9,
};

const fixed: Disposition = { file: 'src/wait.ts', line: 12, disposition: 'fixed' };
const dismissed: Disposition = {
  file: 'src/retry.ts',
  disposition: 'dismissed',
  why: 'The order\nsets the cap',
};
const preExisting: Disposition = {
  disposition: 'pre-existing',
  why: 'The loop was there before the change',
};

describe('earlierFindingsInput (#501, ADR 0191)', () => {
  it('lists each round in order, each finding with the disposition at its place, or open', () => {
    const input = earlierFindingsInput('tasting', [
      // Paired by place, whatever order the brewer wrote them in.
      {
        step: 'tasting#1',
        findings: [deadline, cap, loop],
        dispositions: [preExisting, dismissed, fixed],
      },
      { step: 'tasting#2', findings: [log], dispositions: [] },
    ]);
    assert.deepEqual(input.source, { kind: 'findings', step: 'tasting' });
    assert.equal(input.name, 'earlierFindings');
    assert.equal(
      input.text,
      [
        'Round tasting#1:',
        '- major in src/wait.ts:12: The poll has no deadline',
        '  fixed',
        '- minor in src/retry.ts: Five tries is too few',
        '  dismissed: The order sets the cap',
        '- minor in the change as a whole, there before the change: The retry loop sleeps without a jitter',
        '  pre-existing: The loop was there before the change',
        '',
        'Round tasting#2:',
        '- blocker in the change as a whole: The order asks for a log line',
        '  open',
      ].join('\n'),
    );
  });

  it("says beside an earlier round's finding that its line does not exist in the reviewed code (ADR 0421)", () => {
    const { text } = earlierFindingsInput('tasting', [
      {
        step: 'tasting#1',
        findings: [{ ...deadline, line: 40, missing: 'line' }],
        dispositions: [],
      },
    ]);
    assert.equal(
      text,
      [
        'Round tasting#1:',
        '- major in src/wait.ts:40 (that line does not exist in the reviewed code): The poll has no deadline',
        '  open',
      ].join('\n'),
    );
  });

  it('keeps a why the brewer gave a fixed finding, says when a round had none, and when its findings could not be read', () => {
    const { text } = earlierFindingsInput('tasting', [
      {
        step: 'tasting#1',
        findings: [deadline],
        dispositions: [{ ...fixed, why: 'It waits five minutes at most' }],
      },
      { step: 'tasting#2', findings: [], dispositions: [] },
      { step: 'tasting#3', unread: 'it is missing', dispositions: [] },
    ]);
    assert.equal(
      text,
      [
        'Round tasting#1:',
        '- major in src/wait.ts:12: The poll has no deadline',
        '  fixed: It waits five minutes at most',
        '',
        'Round tasting#2:',
        'No findings.',
        '',
        'Round tasting#3:',
        'Its findings could not be read: it is missing.',
      ].join('\n'),
    );
  });

  it('leaves a finding open when no disposition is at its place, and pairs two at one place in order', () => {
    const twice: TastingFinding = { ...deadline, why: 'The poll never backs off' };
    const { text } = earlierFindingsInput('tasting', [
      {
        step: 'tasting#1',
        findings: [deadline, twice, cap],
        // A line the Taster did not write is another place.
        dispositions: [fixed, { ...dismissed, line: 3 }, { ...fixed, why: 'Backs off' }],
      },
    ]);
    assert.equal(
      text,
      [
        'Round tasting#1:',
        '- major in src/wait.ts:12: The poll has no deadline',
        '  fixed',
        '- major in src/wait.ts:12: The poll never backs off',
        '  fixed: Backs off',
        '- minor in src/retry.ts: Five tries is too few',
        '  open',
      ].join('\n'),
    );
  });

  it('says how many more findings of a round were not recorded (ADR 0423)', () => {
    const { text } = earlierFindingsInput('tasting', [
      { step: 'tasting#1', findings: [deadline], more: 3, dispositions: [] },
    ]);
    assert.equal(
      text,
      [
        'Round tasting#1:',
        '- major in src/wait.ts:12: The poll has no deadline',
        '  open',
        '3 more findings were not recorded.',
      ].join('\n'),
    );
  });

  it('says one more finding of a round was not recorded (ADR 0423)', () => {
    const { text } = earlierFindingsInput('tasting', [
      { step: 'tasting#1', findings: [deadline], more: 1, dispositions: [] },
    ]);
    assert.ok(text.endsWith('  open\n1 more finding was not recorded.'), text);
  });

  it('holds the input to its limit', () => {
    const long = { ...deadline, why: 'x'.repeat(100_000) };
    const { text } = earlierFindingsInput('tasting', [
      { step: 'tasting#1', findings: [long], dispositions: [] },
    ]);
    assert.ok(Buffer.byteLength(text, 'utf8') <= 64 * 1024);
    assert.match(
      text,
      /\[cut: the rest is past the earlier findings input's limit of 65536 bytes\]$/,
    );
  });
});

const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
const files = {
  ...noFiles,
  recipes: [
    {
      path: 'recipes/stout.jsonc',
      text: recipeText(
        'stout',
        [
          brewerStep('implement', 'cellarman'),
          brewerStep('tasting', 'taster', {
            lens: 'diff/correctness',
            onFindings: { goto: 'implement', maxRounds: 3 },
          }),
          { action: 'openPullRequest' },
        ],
        { testFirst: false },
      ),
    },
  ],
};

const DEADLINE = '2026-10-25T13:00:00.000Z';
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const COMMIT = 'c'.repeat(40);

const at = (stepId: string, attempt: number) => ({ batchId: '12-1', stepId, attempt });

/** The fields of `stepId`#`attempt` as it is scheduled, with `more`. */
const toRun = (stepId: string, attempt: number, more: object = {}) => ({
  ...at(stepId, attempt),
  deadlineAt: DEADLINE,
  ...more,
});

/** The fields of `stepId`#`attempt` as it starts in its worktree. */
const inTree = (stepId: string, attempt: number) => ({
  at: '2026-10-15T12:00:00.000Z',
  ...at(stepId, attempt),
  session: { id: SESSION, agent: 'claude_sub', worktree: join('/work', `${stepId}-${attempt}`) },
  worktree: {
    repo: 'acme/api',
    path: join('/work', `${stepId}-${attempt}`),
    branch: `foedrum/12-1/${stepId}-${attempt}`,
    commit: COMMIT,
  },
});

/** The fields of `stepId`#`attempt` as it succeeds, its out doc with `more`. */
const doneOf = (stepId: string, attempt: number, more: object = {}) => ({
  at: '2026-10-15T12:00:00.000Z',
  ...at(stepId, attempt),
  outcome: {
    kind: 'succeeded' as const,
    output: { status: 'done', summary: 'Done', assumptions: [], ...more },
  },
});

/** The fields of the end of a round blocked by findings, with the findings its event records, when it does. */
const changesAsked = (attempt: number, kept?: readonly TastingFinding[], more = 0) => ({
  at: '2026-10-15T12:00:00.000Z',
  ...at('tasting', attempt),
  outcome: {
    kind: 'failed' as const,
    retryable: false,
    reason: 'blocked (findings): the Taster asks for changes: The poll has no deadline',
  },
  ...(kept === undefined ? {} : { findings: { kept: [...kept], more } }),
});

const routed = { route: { from: 'tasting', why: 'findings' } };

/** A Taster's out doc that asks for changes, with `findings`. */
const changes = (findings: readonly TastingFinding[]) =>
  `---\n${JSON.stringify({ status: 'done', summary: 'Changes', verdict: 'changes', findings })}\n---\n`;

/**
 * Round 1 blocked by two findings, which implement#2 disposed of; round 2 blocked by one more,
 * which implement#3 did not; round 3 started.
 */
const ROUND_ONE: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: DEADLINE }),
  recipeChosenBy.label({
    batchId: '12-1',
    recipe: 'stout',
    reason: 'label',
    source: 'label',
  }),
  eventBuilders['step.scheduled'](toRun('implement', 1)),
  eventBuilders['step.started'](inTree('implement', 1)),
  eventBuilders['step.finished'](doneOf('implement', 1)),
  eventBuilders['step.scheduled'](toRun('tasting', 1)),
  eventBuilders['step.started'](inTree('tasting', 1)),
];

const ROUND_THREE: Event[] = [
  ...ROUND_ONE,
  eventBuilders['step.finished'](changesAsked(1, [deadline, cap])),
  eventBuilders['step.scheduled'](toRun('implement', 2, routed)),
  eventBuilders['step.started'](inTree('implement', 2)),
  eventBuilders['step.finished'](doneOf('implement', 2, { dispositions: [fixed, dismissed] })),
  eventBuilders['step.scheduled'](toRun('tasting', 2)),
  eventBuilders['step.started'](inTree('tasting', 2)),
  eventBuilders['step.finished'](changesAsked(2, [log])),
  eventBuilders['step.scheduled'](toRun('implement', 3, routed)),
  eventBuilders['step.started'](inTree('implement', 3)),
  eventBuilders['step.finished'](doneOf('implement', 3)),
  eventBuilders['step.scheduled'](toRun('tasting', 3)),
  eventBuilders['step.started'](inTree('tasting', 3)),
];

const OUT_DOCS: Record<string, string | OutDocRead> = {
  [join('/work', 'tasting-1', 'taste.md')]: changes([deadline, cap]),
  [join('/work', 'tasting-2', 'taste.md')]: changes([log]),
};

/** The prompt of attempt `attempt` of the tasting step after `events`, and the files it read. */
const planRound = async (
  events: readonly Event[],
  attempt: number,
  docs = OUT_DOCS,
  stepId = 'tasting',
) => {
  const reads: string[] = [];
  const git: Git = async (_cwd, args) => ({
    code: 0,
    stdout: args[0] === 'log' ? 'f00dfee Wait\n' : 'diff --git a/x b/x\n',
    stderr: '',
  });
  const read = (file: string): OutDocRead => {
    reads.push(file);
    const doc = docs[file];
    if (doc === undefined) return { kind: 'missing' };
    return typeof doc === 'string' ? { kind: 'text', text: doc } : doc;
  };
  const prompt = await roundPrompt(files, events, at(stepId, attempt), git, read);
  return { prompt, reads };
};

const NEVER_AGAIN = /never raise a fixed, dismissed or pre-existing finding again as it was/i;
// A dismissal stands on its evidence, which a later round checks.
const EVIDENCE_CHECK =
  /check the evidence a dismissed or pre-existing finding's why names: a file and line, a test, or a sentence of the order or of a decision record\. Treat a dismissed or pre-existing finding whose why names no evidence, or whose evidence does not show what it claims, as held wrong, and raise it once the same way\./i;

describe('a later tasting round gets the earlier findings with their dispositions (#501, ADR 0191)', () => {
  it('gives round 3 both earlier rounds, read from their events, in order, with the dispositions implement wrote', async () => {
    const { prompt, reads } = await planRound(ROUND_THREE, 3);
    // Each blocked round's findings come from its event, not its worktree.
    assert.deepEqual(reads, []);
    assert.ok(
      prompt.includes(
        `source="the earlier rounds' findings of step tasting, with what was done with them" name="earlierFindings">`,
      ),
    );
    assert.equal(
      inputText(prompt, 'earlierFindings'),
      [
        'Round tasting#1:',
        '- major in src/wait.ts:12: The poll has no deadline',
        '  fixed',
        '- minor in src/retry.ts: Five tries is too few',
        '  dismissed: The order sets the cap',
        '',
        'Round tasting#2:',
        '- blocker in the change as a whole: The order asks for a log line',
        '  open',
      ].join('\n'),
    );
    // The engine's fixed text, before the out doc contract.
    assert.match(prompt, NEVER_AGAIN);
    assert.match(prompt, /raise it once as a new finding that names the old one and says why/i);
    assert.match(prompt, EVIDENCE_CHECK);
    assert.ok(prompt.search(NEVER_AGAIN) < prompt.indexOf('When you finish, write taste.md'));
  });

  it('gives the first round neither the input nor the text', async () => {
    const { prompt } = await planRound(ROUND_ONE, 1);
    assert.doesNotMatch(prompt, /name="earlierFindings"/);
    assert.doesNotMatch(prompt, NEVER_AGAIN);
    assert.doesNotMatch(prompt, EVIDENCE_CHECK);
  });

  it("takes an approving round's findings from its event, and the dispositions of a retry of the routed attempt", async () => {
    const events: Event[] = [
      ...ROUND_ONE,
      eventBuilders['step.finished'](changesAsked(1, [deadline, cap])),
      eventBuilders['step.scheduled'](toRun('implement', 2, routed)),
      eventBuilders['step.started'](inTree('implement', 2)),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...at('implement', 2),
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      }),
      eventBuilders['step.scheduled'](toRun('implement', 3, { retry: true })),
      eventBuilders['step.started'](inTree('implement', 3)),
      eventBuilders['step.finished'](doneOf('implement', 3, { dispositions: [fixed, dismissed] })),
      eventBuilders['step.scheduled'](toRun('tasting', 2)),
      eventBuilders['step.started'](inTree('tasting', 2)),
      // Round 2 approved with a finding the change did not bring in; a route from a later step
      // brought the batch back to it.
      eventBuilders['step.finished'](
        doneOf('tasting', 2, { verdict: 'approve', findings: [loop] }),
      ),
      eventBuilders['step.scheduled'](toRun('tasting', 3)),
      eventBuilders['step.started'](inTree('tasting', 3)),
    ];
    const { prompt, reads } = await planRound(events, 3);
    assert.deepEqual(reads, []);
    assert.equal(
      inputText(prompt, 'earlierFindings'),
      [
        'Round tasting#1:',
        '- major in src/wait.ts:12: The poll has no deadline',
        '  fixed',
        '- minor in src/retry.ts: Five tries is too few',
        '  dismissed: The order sets the cap',
        '',
        'Round tasting#2:',
        '- minor in the change as a whole, there before the change: The retry loop sleeps without a jitter',
        '  noted',
      ].join('\n'),
    );
  });

  it("leaves a round open when the routed attempt that answered it wrote no dispositions, and never takes another step's route", async () => {
    const events: Event[] = [
      ...ROUND_ONE,
      eventBuilders['step.finished'](changesAsked(1, [deadline, cap])),
      // A check's onFail route back to implement after round 1: not this step's findings.
      eventBuilders['step.scheduled'](
        toRun('implement', 2, { route: { from: 'green', why: 'failed' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 2)),
      eventBuilders['step.finished'](doneOf('implement', 2, { dispositions: [fixed] })),
      eventBuilders['step.scheduled'](toRun('tasting', 2)),
      eventBuilders['step.started'](inTree('tasting', 2)),
    ];
    const text = inputText((await planRound(events, 2)).prompt, 'earlierFindings');
    assert.ok(text.includes('The poll has no deadline\n  open'), text);
    assert.doesNotMatch(text, /fixed/);
  });
});

describe("a blocked round's findings come from its event, with the engine's marks (#1158, ADR 0423)", () => {
  /** Round 1 blocked by `kept` and `more`, implement#2 routed back with no dispositions, round 2. */
  const blockedOnce = (kept?: readonly TastingFinding[], more = 0): Event[] => [
    ...ROUND_ONE,
    eventBuilders['step.finished'](changesAsked(1, kept, more)),
    eventBuilders['step.scheduled'](toRun('implement', 2, routed)),
    eventBuilders['step.started'](inTree('implement', 2)),
    eventBuilders['step.finished'](doneOf('implement', 2)),
    eventBuilders['step.scheduled'](toRun('tasting', 2)),
    eventBuilders['step.started'](inTree('tasting', 2)),
  ];

  it("says beside a blocked round's finding that its line, or its file, does not exist in the reviewed code", async () => {
    // The out doc in the worktree holds the findings as the Taster wrote them, unmarked.
    const { prompt } = await planRound(
      blockedOnce([
        { ...deadline, line: 40, missing: 'line' },
        { ...cap, file: 'src/gone.ts', missing: 'file' },
      ]),
      2,
    );
    assert.equal(
      inputText(prompt, 'earlierFindings'),
      [
        'Round tasting#1:',
        '- major in src/wait.ts:40 (that line does not exist in the reviewed code): The poll has no deadline',
        '  open',
        '- minor in src/gone.ts (that file does not exist in the reviewed code): Five tries is too few',
        '  open',
      ].join('\n'),
    );
  });

  it('says so when the event of a blocked round records no findings, and still gives the rest', async () => {
    const events: Event[] = [
      ...ROUND_ONE,
      eventBuilders['step.finished'](changesAsked(1)),
      eventBuilders['step.scheduled'](toRun('implement', 2, routed)),
      eventBuilders['step.started'](inTree('implement', 2)),
      eventBuilders['step.finished'](doneOf('implement', 2)),
      eventBuilders['step.scheduled'](toRun('tasting', 2)),
      eventBuilders['step.started'](inTree('tasting', 2)),
      eventBuilders['step.finished'](changesAsked(2, [log])),
      eventBuilders['step.scheduled'](toRun('implement', 3, routed)),
      eventBuilders['step.started'](inTree('implement', 3)),
      eventBuilders['step.finished'](doneOf('implement', 3)),
      eventBuilders['step.scheduled'](toRun('tasting', 3)),
      eventBuilders['step.started'](inTree('tasting', 3)),
    ];
    const { prompt } = await planRound(events, 3);
    assert.equal(
      inputText(prompt, 'earlierFindings'),
      [
        'Round tasting#1:',
        'Its findings could not be read: no findings of it are recorded.',
        '',
        'Round tasting#2:',
        '- blocker in the change as a whole: The order asks for a log line',
        '  open',
      ].join('\n'),
    );
  });

  it('says how many more findings the event of a blocked round did not record', async () => {
    const { prompt } = await planRound(blockedOnce([deadline], 4), 2);
    assert.ok(
      inputText(prompt, 'earlierFindings').endsWith(
        'The poll has no deadline\n  open\n4 more findings were not recorded.',
      ),
    );
  });
});

/** Round 1 blocked by findings, and implement#2, routed back by them, done with `dispositions`. */
const DISPOSED: Event[] = [
  ...ROUND_ONE,
  eventBuilders['step.finished'](changesAsked(1, [deadline, cap])),
  eventBuilders['step.scheduled'](toRun('implement', 2, routed)),
  eventBuilders['step.started'](inTree('implement', 2)),
  eventBuilders['step.finished'](doneOf('implement', 2, { dispositions: [fixed, dismissed] })),
];

const ROUND_ONE_DISPOSED = [
  'Round tasting#1:',
  '- major in src/wait.ts:12: The poll has no deadline',
  '  fixed',
  '- minor in src/retry.ts: Five tries is too few',
  '  dismissed: The order sets the cap',
].join('\n');

describe('which attempts give a round its findings and dispositions (review of #517)', () => {
  it("keeps a round's dispositions when a later attempt of that step, which no route of it brought back, writes none", async () => {
    const events: Event[] = [
      ...DISPOSED,
      // A check's onFail route back to implement: not an answer to round 1.
      eventBuilders['step.scheduled'](
        toRun('implement', 3, { route: { from: 'green', why: 'failed' } }),
      ),
      eventBuilders['step.started'](inTree('implement', 3)),
      eventBuilders['step.finished'](doneOf('implement', 3)),
      eventBuilders['step.scheduled'](toRun('tasting', 2)),
      eventBuilders['step.started'](inTree('tasting', 2)),
    ];
    assert.equal(
      inputText((await planRound(events, 2)).prompt, 'earlierFindings'),
      ROUND_ONE_DISPOSED,
    );
  });

  for (const route of [
    // Another lens's findings, as a sibling of a parallel group sends the batch back.
    { from: 'other-lens', why: 'findings' },
    // This step's route, but not for findings.
    { from: 'tasting', why: 'failed' },
  ]) {
    it(`never takes the dispositions of an attempt a route from ${route.from} for ${route.why} brought back`, async () => {
      const events: Event[] = [
        ...ROUND_ONE,
        eventBuilders['step.finished'](changesAsked(1, [deadline, cap])),
        eventBuilders['step.scheduled'](toRun('implement', 2, { route })),
        eventBuilders['step.started'](inTree('implement', 2)),
        eventBuilders['step.finished'](
          doneOf('implement', 2, { dispositions: [fixed, dismissed] }),
        ),
        eventBuilders['step.scheduled'](toRun('tasting', 2)),
        eventBuilders['step.started'](inTree('tasting', 2)),
      ];
      const text = inputText((await planRound(events, 2)).prompt, 'earlierFindings');
      assert.ok(text.includes('The poll has no deadline\n  open'), text);
      assert.ok(text.includes('Five tries is too few\n  open'), text);
    });
  }

  it('gives a step whose brewer is not a Taster no earlier findings, though an earlier attempt of it was blocked by findings', async () => {
    const events: Event[] = [
      ...ROUND_ONE.slice(0, -3),
      // No Gauger ran, so the Cellarman has no tests input.
      eventBuilders['step.skipped']({ batchId: '12-1', stepId: 'gauge', when: 'false' }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...at('implement', 1),
        outcome: {
          kind: 'failed',
          retryable: false,
          reason: 'blocked (findings): a test of the Gauger is wrong',
        },
      }),
      eventBuilders['step.scheduled'](toRun('implement', 2)),
      eventBuilders['step.started'](inTree('implement', 2)),
    ];
    const { prompt, reads } = await planRound(events, 2, OUT_DOCS, 'implement');
    assert.doesNotMatch(prompt, /name="earlierFindings"/);
    assert.doesNotMatch(prompt, NEVER_AGAIN);
    assert.deepEqual(reads, []);
  });

  it('takes the dispositions of an answered attempt that continued the routed one', async () => {
    const events: Event[] = [
      ...ROUND_ONE,
      eventBuilders['step.finished'](changesAsked(1, [deadline, cap])),
      eventBuilders['step.scheduled'](toRun('implement', 2, routed)),
      eventBuilders['step.started'](inTree('implement', 2)),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...at('implement', 2),
        outcome: {
          kind: 'needs_input',
          questions: [
            {
              q: 'Keep the cap?',
              options: ['keep', 'raise'],
              recommended: 'keep',
              whyBlocking: 'x',
            },
          ],
        },
      }),
      eventBuilders['step.scheduled'](toRun('implement', 3, { answered: true })),
      eventBuilders['step.started'](inTree('implement', 3)),
      eventBuilders['step.finished'](doneOf('implement', 3, { dispositions: [fixed, dismissed] })),
      eventBuilders['step.scheduled'](toRun('tasting', 2)),
      eventBuilders['step.started'](inTree('tasting', 2)),
    ];
    assert.equal(
      inputText((await planRound(events, 2)).prompt, 'earlierFindings'),
      ROUND_ONE_DISPOSED,
    );
  });

  it('never counts an earlier attempt of the step that reviewed nothing as a round', async () => {
    const events: Event[] = [
      ...ROUND_ONE,
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...at('tasting', 1),
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      }),
      eventBuilders['step.scheduled'](toRun('tasting', 2, { retry: true })),
      eventBuilders['step.started'](inTree('tasting', 2)),
    ];
    const { prompt, reads } = await planRound(events, 2);
    assert.doesNotMatch(prompt, /name="earlierFindings"/);
    assert.doesNotMatch(prompt, NEVER_AGAIN);
    assert.deepEqual(reads, []);
  });
});

/** Round 1 of the Taster succeeded with `verdict` and `findings`. */
const tastedOnce = (verdict: 'approve' | 'changes', findings: TastingFinding[]): Event[] => [
  ...ROUND_ONE,
  eventBuilders['step.finished'](doneOf('tasting', 1, { verdict, findings })),
];

/** The earlier findings the second round is given after `events`. */
const secondRoundReads = async (events: readonly Event[]): Promise<string> => {
  const started: Event[] = [
    ...events,
    eventBuilders['step.scheduled'](toRun('tasting', 2)),
    eventBuilders['step.started'](inTree('tasting', 2)),
  ];
  return inputText((await planRound(started, 2)).prompt, 'earlierFindings');
};

describe("an approval's note in a later round (#2241)", () => {
  it('reads a finding an approving round only noted as noted, though the change introduced it', async () => {
    assert.equal(
      await secondRoundReads(tastedOnce('approve', [cap])),
      ['Round tasting#1:', '- minor in src/retry.ts: Five tries is too few', '  noted'].join('\n'),
    );
  });

  it('leaves open the finding of a round that asked for changes and sent nothing back', async () => {
    assert.equal(
      await secondRoundReads(tastedOnce('changes', [deadline])),
      ['Round tasting#1:', '- major in src/wait.ts:12: The poll has no deadline', '  open'].join(
        '\n',
      ),
    );
  });

  it("reads an approval's finding that a later attempt answered with that answer", async () => {
    const events: Event[] = [
      ...tastedOnce('approve', [cap]),
      eventBuilders['step.scheduled'](toRun('implement', 2)),
      eventBuilders['step.started'](inTree('implement', 2)),
      eventBuilders['step.finished'](doneOf('implement', 2, { dispositions: [dismissed] })),
    ];
    assert.equal(
      await secondRoundReads(events),
      [
        'Round tasting#1:',
        '- minor in src/retry.ts: Five tries is too few',
        '  dismissed: The order sets the cap',
      ].join('\n'),
    );
  });

  for (const reviewing of ['change', 'audit'] as const) {
    it(`tells a later round of the ${reviewing} never to raise a noted finding again unless a later change made it worse`, () => {
      assert.match(
        earlierFindingsText(reviewing),
        /^(?=[^\n]*\bnever\b)(?=[^\n]*\bnoted\b)[^\n]*unless a later change made it worse/im,
      );
    });
  }

  it('tells the check of a corrected plan, which reads no notes, to raise no new finding at all', () => {
    assert.match(earlierFindingsText('plan'), /^- Raise no new finding\b/m);
  });
});

describe('earlierFindingsInput: a step of several lenses together (#560, ADR 0220)', () => {
  it("shows each finding's lens, and gives two lenses' findings at one place a disposition each, in order", () => {
    const { text } = earlierFindingsInput('taste', [
      {
        step: 'taste#1',
        findings: [
          { ...deadline, lens: 'diff/correctness' },
          { ...deadline, severity: 'minor', why: 'The wait is not logged', lens: 'diff/security' },
        ],
        dispositions: [
          fixed,
          { ...fixed, disposition: 'dismissed', why: 'The log is in run.ts:4' },
        ],
      },
    ]);
    assert.equal(
      text,
      [
        'Round taste#1:',
        '- diff/correctness, major in src/wait.ts:12: The poll has no deadline',
        '  fixed',
        '- diff/security, minor in src/wait.ts:12: The wait is not logged',
        '  dismissed: The log is in run.ts:4',
      ].join('\n'),
    );
  });
});
