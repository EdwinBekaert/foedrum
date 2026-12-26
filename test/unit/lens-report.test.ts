// `foedrum lenses`: per lens over the folded events, its findings by severity and by how
// they ended, and its tokens, each step's lens from the recipe its batch chose, as the files are now.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { recipesRun } from '../../src/cli/brewer-report.ts';
import {
  formatLensModels,
  formatLensReport,
  type LensModels,
  type LensReport,
  type LensSource,
  type LensTally,
  lensModels,
  lensReport,
  lensSource,
  type ModelTally,
} from '../../src/cli/lens-report.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event, RecordedFindings, Usage } from '../../src/schemas/events.ts';
import type { Disposition, TastingFinding } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { alternatives, subOrder } from '../helpers/mash-plan.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const deadlineAt = '2026-10-26T10:00:00.000Z';
const usage = (input: number, output: number, read: number, write: number): Usage => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: read,
  cacheWriteTokens: write,
});
const zero = usage(0, 0, 0, 0);

// nip: implement (the Cellarman), correctness (a blocking lens step routed back to implement) and
// acceptance (an advisory one), and together (correctness and security in one Taster).
// The recipe `old` is gone; diff/security is in use and never ran on its own.
const source: LensSource = {
  lenses: [
    { name: 'diff/acceptance', path: 'defaults/lenses/diff/acceptance.md' },
    { name: 'diff/correctness', path: 'defaults/lenses/diff/correctness.md' },
    { name: 'diff/security', path: 'lenses/diff/security.md' },
  ],
  step: (recipe, stepId) => {
    if (recipe !== 'nip') return undefined;
    if (stepId === 'correctness') return { lens: 'diff/correctness' };
    if (stepId === 'acceptance') return { lens: 'diff/acceptance' };
    if (stepId === 'implement') return { lens: undefined };
    if (stepId === 'together') {
      return { lens: undefined, together: ['diff/correctness', 'diff/security'] };
    }
    if (stepId === 'advised') {
      return { lens: undefined, together: ['diff/acceptance', 'diff/security'] };
    }
    return undefined;
  },
};
const report = (events: readonly Event[], from = source): LensReport =>
  lensReport(fold(events), from, recipesRun(events));
const lens = (made: LensReport, name: string): LensTally | undefined => {
  const found = made.lenses.find((each) => each.name === name);
  if (found === undefined) return undefined;
  const { name: _, path: __, ...tally } = found;
  return tally;
};
const tally = (counts: Partial<LensTally> = {}): LensTally => ({
  rounds: 0,
  passed: [],
  severity: { blocker: 0, major: 0, minor: 0 },
  ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 0 },
  notRecorded: { rounds: 0, findings: 0 },
  usage: zero,
  ...counts,
});

/** A finding at a file and line: what an out doc holds, as JSON. */
type Found = Pick<TastingFinding, 'severity' | 'why' | 'introduced' | 'confidence'> & {
  file: string;
  line: number;
  lens?: string;
};
const finding = (
  file: string,
  line: number,
  severity: TastingFinding['severity'] = 'major',
  introduced = true,
): Found => ({ file, line, severity, why: `why ${file}:${line}`, introduced, confidence: 0.9 });
/** A finding a Taster of several lenses found through `lens`. */
const through = (lens: string, found: Found): Found => ({ ...found, lens });

const ordered = (batchId: string, issue: number, recipe = 'nip'): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label', source: 'label' }),
];

type Outcome = Extract<Event, { type: 'step.finished' }>['outcome'];
interface Ran {
  usage?: Usage;
  findings?: RecordedFindings;
  /** The step whose findings route scheduled it. */
  from?: string;
  /** The model claude's init event named; none when the attempt ended before it. */
  model?: string;
}
const attempt = (
  batchId: string,
  stepId: string,
  n: number,
  outcome: Outcome,
  ran: Ran = {},
): Event[] => [
  eventBuilders['step.scheduled']({
    batchId,
    stepId,
    attempt: n,
    deadlineAt,
    ...(ran.from === undefined ? {} : { route: { from: ran.from, why: 'findings' } }),
  }),
  eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', batchId, stepId, attempt: n }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    batchId,
    stepId,
    attempt: n,
    outcome,
    ...(ran.usage === undefined ? {} : { usage: ran.usage }),
    ...(ran.findings === undefined ? {} : { findings: ran.findings }),
    ...(ran.model === undefined ? {} : { program: { version: '2.1.0', model: ran.model } }),
  }),
];
/** A Taster's success: advisory, or approving. */
const tasted = (findings: Found[]): Outcome => ({
  kind: 'succeeded',
  output: {
    status: 'done',
    summary: 'tasted',
    assumptions: [],
    verdict: findings.some(({ severity, introduced }) => introduced && severity !== 'minor')
      ? 'changes'
      : 'approve',
    findings,
  },
});
/** A blocking Taster's `changes`, as `finish` records it. */
const blocked: Outcome = {
  kind: 'failed',
  retryable: false,
  reason: 'blocked (findings): the Taster asks for changes: fix it',
};
const kept = (...findings: TastingFinding[]): RecordedFindings => ({ kept: findings, more: 0 });
/** The Cellarman's success with its dispositions. */
const disposed = (...dispositions: Disposition[]): Outcome => ({
  kind: 'succeeded',
  output: { status: 'done', summary: 'fixed', assumptions: [], dispositions },
});
const implemented: Outcome = disposed();

describe('lensReport', () => {
  it('counts the findings of a lens by severity and by how they ended, and its tokens', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'implement', 1, implemented),
      ...attempt('b1', 'correctness', 1, blocked, {
        usage: usage(10, 20, 30, 40),
        findings: kept(
          finding('src/a.ts', 1, 'blocker'),
          finding('src/b.ts', 2),
          finding('src/c.ts', 3, 'minor'),
          finding('src/d.ts', 4),
        ),
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed(
          { file: 'src/a.ts', line: 1, disposition: 'fixed' },
          { file: 'src/b.ts', line: 2, disposition: 'dismissed', why: 'tested in a.test.ts:3' },
          { file: 'src/c.ts', line: 3, disposition: 'pre-existing', why: 'main has it at c.ts:3' },
        ),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, tasted([]), { usage: usage(1, 2, 3, 4) }),
    ];
    assert.deepStrictEqual(
      lens(report(events), 'diff/correctness'),
      tally({
        rounds: 2,
        passed: [2],
        severity: { blocker: 1, major: 2, minor: 1 },
        ends: { fixed: 1, dismissed: 1, 'pre-existing': 1, open: 1 },
        usage: usage(11, 22, 33, 44),
      }),
    );
  });

  it("sums a lens's tokens over every attempt of its steps, also one that did not review", () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt(
        'b1',
        'acceptance',
        1,
        { kind: 'failed', retryable: true, reason: 'the out doc is missing' },
        { usage: usage(5, 5, 5, 5) },
      ),
      ...attempt('b1', 'acceptance', 2, tasted([]), { usage: usage(1, 1, 1, 1) }),
      ...ordered('b2', 2),
      ...attempt('b2', 'acceptance', 1, tasted([]), { usage: usage(100, 0, 0, 0) }),
      // No usage reported: it adds nothing.
      ...attempt('b2', 'acceptance', 2, tasted([])),
      // The Cellarman's tokens are no lens's.
      ...attempt('b2', 'implement', 1, implemented, { usage: usage(9, 9, 9, 9) }),
    ];
    assert.deepStrictEqual(
      lens(report(events), 'diff/acceptance'),
      tally({ rounds: 3, passed: [1, 1], usage: usage(106, 6, 6, 6) }),
    );
  });

  it('lists every lens in use, by name, also one with no rounds', () => {
    const made = report([...ordered('b1', 1), ...attempt('b1', 'acceptance', 1, tasted([]))]);
    assert.deepStrictEqual(
      made.lenses.map(({ name, path }) => [name, path]),
      [
        ['diff/acceptance', 'defaults/lenses/diff/acceptance.md'],
        ['diff/correctness', 'defaults/lenses/diff/correctness.md'],
        ['diff/security', 'lenses/diff/security.md'],
      ],
    );
    assert.deepStrictEqual(lens(made, 'diff/security'), tally());
    assert.deepStrictEqual(made.gone, []);
  });

  it('counts a finding fixed in round 1 and gone in round 2 once, as fixed', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, { findings: kept(finding('src/a.ts', 1)) }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/a.ts', line: 1, disposition: 'fixed' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, tasted([])),
    ];
    assert.deepStrictEqual(
      lens(report(events), 'diff/correctness'),
      tally({
        rounds: 2,
        passed: [2],
        severity: { blocker: 0, major: 1, minor: 0 },
        ends: { fixed: 1, dismissed: 0, 'pre-existing': 0, open: 0 },
      }),
    );
  });

  it('counts an open finding an advisory lens raises in two rounds once, with its latest severity', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'acceptance', 1, tasted([finding('src/a.ts', 1, 'minor')])),
      ...attempt('b1', 'correctness', 1, blocked, { findings: kept(finding('src/z.ts', 9)) }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/z.ts', line: 9, disposition: 'fixed' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'acceptance', 2, tasted([finding('src/a.ts', 1, 'major')])),
    ];
    assert.deepStrictEqual(
      lens(report(events), 'diff/acceptance'),
      tally({
        rounds: 2,
        passed: [1],
        severity: { blocker: 0, major: 1, minor: 0 },
        ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 1 },
      }),
    );
  });

  it('counts a contest of a dismissal as a new finding (ADR 0191)', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, { findings: kept(finding('src/a.ts', 1)) }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/a.ts', line: 1, disposition: 'dismissed', why: 'see a.test.ts:4' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, blocked, {
        findings: kept(finding('src/a.ts', 1, 'blocker')),
      }),
    ];
    assert.deepStrictEqual(
      lens(report(events), 'diff/correctness'),
      tally({
        rounds: 2,
        severity: { blocker: 1, major: 1, minor: 0 },
        ends: { fixed: 0, dismissed: 1, 'pre-existing': 0, open: 1 },
      }),
    );
  });

  it('counts a finding marked as there before the change, and also disposed so, once as pre-existing', () => {
    const before = finding('src/a.ts', 1, 'major', false);
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, {
        findings: kept(before, finding('src/b.ts', 2)),
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed(
          { file: 'src/a.ts', line: 1, disposition: 'pre-existing', why: 'main has it at a.ts:1' },
          { file: 'src/b.ts', line: 2, disposition: 'fixed' },
        ),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, tasted([])),
      // An advisory lens's finding there before the change, which no one disposes of.
      ...attempt('b1', 'acceptance', 1, tasted([finding('src/c.ts', 3, 'minor', false)])),
    ];
    const made = report(events);
    assert.deepStrictEqual(
      lens(made, 'diff/correctness'),
      tally({
        rounds: 2,
        passed: [2],
        severity: { blocker: 0, major: 2, minor: 0 },
        ends: { fixed: 1, dismissed: 0, 'pre-existing': 1, open: 0 },
      }),
    );
    assert.deepStrictEqual(
      lens(made, 'diff/acceptance'),
      tally({
        rounds: 1,
        passed: [1],
        severity: { blocker: 0, major: 0, minor: 1 },
        ends: { fixed: 0, dismissed: 0, 'pre-existing': 1, open: 0 },
      }),
    );
  });

  it('counts a blocked round with no recorded findings, and the findings past the kept ones, as not recorded', () => {
    const events = [
      ...ordered('b1', 1),
      // An end that recorded no findings: they are unknown.
      ...attempt('b1', 'correctness', 1, blocked, { usage: usage(1, 0, 0, 0) }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/a.ts', line: 1, disposition: 'fixed' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, blocked, {
        findings: { kept: [finding('src/b.ts', 2)], more: 3 },
      }),
    ];
    assert.deepStrictEqual(
      lens(report(events), 'diff/correctness'),
      tally({
        rounds: 2,
        severity: { blocker: 0, major: 1, minor: 0 },
        ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 1 },
        notRecorded: { rounds: 1, findings: 3 },
        usage: usage(1, 0, 0, 0),
      }),
    );
  });

  it('lists apart a step the files no longer have whose only round a Taster blocked, by its recorded findings (review of #572)', () => {
    const events = [
      ...ordered('b1', 1, 'old'),
      ...attempt('b1', 'review', 1, blocked, { findings: kept(finding('src/a.ts', 1)) }),
    ];
    assert.deepStrictEqual(report(events).gone, [
      {
        recipe: 'old',
        stepId: 'review',
        ...tally({
          rounds: 1,
          severity: { blocker: 0, major: 1, minor: 0 },
          ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 1 },
        }),
      },
    ]);
  });

  it('lists apart a lens step the recipe files no longer have, by recipe and step', () => {
    const events = [
      ...ordered('b1', 1, 'old'),
      ...attempt('b1', 'review', 1, tasted([finding('src/a.ts', 1)]), {
        usage: usage(1, 1, 1, 1),
      }),
      // A step the files no longer have that never reviewed is no lens step.
      ...attempt('b1', 'plan', 1, { kind: 'succeeded', output: {} }, { usage: usage(7, 7, 7, 7) }),
      ...ordered('b2', 2),
      ...attempt('b2', 'taste', 1, tasted([])),
    ];
    const made = report(events);
    assert.deepStrictEqual(made.gone, [
      {
        recipe: 'nip',
        stepId: 'taste',
        ...tally({ rounds: 1, passed: [1] }),
      },
      {
        recipe: 'old',
        stepId: 'review',
        ...tally({
          rounds: 1,
          severity: { blocker: 0, major: 1, minor: 0 },
          ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 1 },
          usage: usage(1, 1, 1, 1),
        }),
      },
    ]);
    assert.deepStrictEqual(
      made.lenses.map((each) => each.rounds),
      [0, 0, 0],
    );
  });

  it('lists no step that blocked by findings without a Taster, as any brewer may (review of #572)', () => {
    const events = [
      ...ordered('b1', 1),
      // A brewer's own blocked out doc on findings records none: it is no lens's round.
      ...attempt('b1', 'implement', 1, blocked, { usage: usage(9, 9, 9, 9) }),
      ...ordered('b2', 2, 'old'),
      ...attempt('b2', 'gauge', 1, blocked, { usage: usage(1, 1, 1, 1) }),
    ];
    const made = report(events);
    assert.deepStrictEqual(made.gone, []);
    assert.deepStrictEqual(
      made.lenses.map(({ name: _, path: __, ...each }) => each),
      [tally(), tally(), tally()],
    );
  });

  it('pairs a disposition with a finding whose recorded file was cut to one spaced line (review of #572)', () => {
    const events = [
      ...ordered('b1', 1),
      // step.finished keeps the file as decide cuts it: its runs of whitespace as one space.
      ...attempt('b1', 'correctness', 1, blocked, {
        findings: kept(finding('docs/my notes.md', 1)),
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        // The Cellarman read the Taster's own out doc, with the file as the Taster wrote it.
        disposed({ file: 'docs/my  notes.md', line: 1, disposition: 'fixed' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, tasted([])),
    ];
    assert.deepStrictEqual(
      lens(report(events), 'diff/correctness'),
      tally({
        rounds: 2,
        passed: [2],
        severity: { blocker: 0, major: 1, minor: 0 },
        ends: { fixed: 1, dismissed: 0, 'pre-existing': 0, open: 0 },
      }),
    );
  });

  it('counts two findings at one place of a round, and two about the change as a whole, each with its own disposition (review of #572)', () => {
    const whole = (severity: TastingFinding['severity']): TastingFinding => ({
      severity,
      why: `the change as a whole: ${severity}`,
      introduced: true,
      confidence: 0.9,
    });
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, {
        findings: kept(
          finding('src/a.ts', 1),
          finding('src/a.ts', 1),
          whole('major'),
          whole('minor'),
        ),
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed(
          { file: 'src/a.ts', line: 1, disposition: 'dismissed', why: 'see a.test.ts:2' },
          { file: 'src/a.ts', line: 1, disposition: 'fixed' },
          { disposition: 'fixed' },
          { disposition: 'pre-existing', why: 'main has it at a.ts:9' },
        ),
        { from: 'correctness' },
      ),
    ];
    assert.deepStrictEqual(
      lens(report(events), 'diff/correctness'),
      tally({
        rounds: 1,
        severity: { blocker: 0, major: 3, minor: 1 },
        ends: { fixed: 2, dismissed: 1, 'pre-existing': 1, open: 0 },
      }),
    );
  });

  it('counts two open findings at one place of an advisory round as two (review of #572)', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'acceptance', 1, tasted([finding('src/a.ts', 1), finding('src/a.ts', 1)])),
    ];
    assert.deepStrictEqual(
      lens(report(events), 'diff/acceptance'),
      tally({
        rounds: 1,
        severity: { blocker: 0, major: 2, minor: 0 },
        ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 2 },
      }),
    );
  });

  it('counts a round under the recipe its batch ran it in, not the one it brews now (review of #572)', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, tasted([finding('src/a.ts', 1)])),
      // A person chose another recipe, whose files no longer have the step.
      recipeChosenBy.label({ batchId: 'b1', recipe: 'old', reason: 'retry', source: 'label' }),
      ...attempt('b1', 'correctness', 2, tasted([])),
    ] satisfies Event[];
    const made = report(events);
    assert.deepStrictEqual(
      lens(made, 'diff/correctness'),
      tally({
        rounds: 1,
        severity: { blocker: 0, major: 1, minor: 0 },
        ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 1 },
      }),
    );
    assert.deepStrictEqual(made.gone, [
      { recipe: 'old', stepId: 'correctness', ...tally({ rounds: 1, passed: [2] }) },
    ]);
  });

  it('ends a finding raised again by its latest introduced: open once the Taster says the change made it (review of #572)', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'acceptance', 1, tasted([finding('src/a.ts', 1, 'minor', false)])),
      ...attempt('b1', 'acceptance', 2, tasted([finding('src/a.ts', 1, 'minor', true)])),
    ];
    assert.deepStrictEqual(
      lens(report(events), 'diff/acceptance'),
      tally({
        rounds: 2,
        passed: [1],
        severity: { blocker: 0, major: 0, minor: 1 },
        ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 1 },
      }),
    );
  });
});

describe('lensReport: rounds to pass (#673)', () => {
  it('counts, per step of a batch, the round of its first approve, and no step that never approved', () => {
    const events = [
      // b1: blocked, then approved in round 2.
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, { findings: kept(finding('src/a.ts', 1)) }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/a.ts', line: 1, disposition: 'fixed' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, tasted([])),
      // A later round after the approve does not count again.
      ...attempt('b1', 'correctness', 3, tasted([])),
      // b2: approved in round 1, with a minor finding.
      ...ordered('b2', 2),
      ...attempt('b2', 'correctness', 1, tasted([finding('src/b.ts', 2, 'minor')])),
      // b3: blocked and never approved.
      ...ordered('b3', 3),
      ...attempt('b3', 'correctness', 1, blocked, { findings: kept(finding('src/c.ts', 3)) }),
      // An advisory lens that asked for changes, then approved.
      ...attempt('b3', 'acceptance', 1, tasted([finding('src/d.ts', 4)])),
      ...attempt('b3', 'acceptance', 2, tasted([])),
    ];
    const made = report(events);
    assert.deepStrictEqual(lens(made, 'diff/correctness')?.passed, [2, 1]);
    assert.deepStrictEqual(lens(made, 'diff/acceptance')?.passed, [2]);
    assert.deepStrictEqual(lens(made, 'diff/security')?.passed, []);
  });

  it('gives each lens of a step of lenses together the round its step passed in (ADR 0220)', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'together', 1, blocked, { findings: kept(finding('src/a.ts', 1)) }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/a.ts', line: 1, disposition: 'fixed' }),
        { from: 'together' },
      ),
      ...attempt('b1', 'together', 2, tasted([])),
    ];
    const made = report(events);
    assert.deepStrictEqual(lens(made, 'diff/correctness')?.passed, [2]);
    assert.deepStrictEqual(lens(made, 'diff/security')?.passed, [2]);
  });

  it('counts the rounds to pass of a lens step the recipe files no longer have', () => {
    const made = report([...ordered('b1', 1, 'old'), ...attempt('b1', 'review', 1, tasted([]))]);
    assert.deepStrictEqual(
      made.gone.map(({ recipe, stepId, passed }) => [recipe, stepId, passed]),
      [['old', 'review', [1]]],
    );
  });
});

describe('lensReport: lenses together (ADR 0220)', () => {
  const pair = ['diff/correctness', 'diff/security'];
  const events = [
    ...ordered('b1', 1),
    ...attempt('b1', 'together', 1, blocked, {
      usage: usage(10, 20, 30, 40),
      findings: kept(
        through('diff/correctness', finding('src/a.ts', 1)),
        through('diff/security', finding('src/b.ts', 2, 'blocker')),
        through('diff/security', finding('src/c.ts', 3, 'minor')),
      ),
    }),
    ...attempt(
      'b1',
      'implement',
      2,
      disposed(
        { file: 'src/a.ts', line: 1, disposition: 'fixed' },
        { file: 'src/b.ts', line: 2, disposition: 'dismissed', why: 'see b.test.ts:4' },
      ),
      { from: 'together' },
    ),
    ...attempt(
      'b1',
      'together',
      2,
      tasted([through('diff/security', finding('src/c.ts', 3, 'minor'))]),
      {
        usage: usage(1, 2, 3, 4),
      },
    ),
  ];

  it('gives each finding to the lens it names, each lens its rounds, and no lens the tokens', () => {
    const made = report(events);
    assert.deepStrictEqual(
      lens(made, 'diff/correctness'),
      tally({
        rounds: 2,
        passed: [2],
        severity: { blocker: 0, major: 1, minor: 0 },
        ends: { fixed: 1, dismissed: 0, 'pre-existing': 0, open: 0 },
      }),
    );
    assert.deepStrictEqual(
      lens(made, 'diff/security'),
      tally({
        rounds: 2,
        passed: [2],
        severity: { blocker: 1, major: 0, minor: 1 },
        ends: { fixed: 0, dismissed: 1, 'pre-existing': 0, open: 1 },
      }),
    );
  });

  it('puts the tokens of a step of lenses together on a shared row of its own, never split', () => {
    assert.deepStrictEqual(report(events).shared, [
      { lenses: pair, rounds: 2, usage: usage(11, 22, 33, 44) },
    ]);
  });

  it('counts a blocked round of lenses together with no recorded findings as not recorded for each lens', () => {
    const old = [...ordered('b1', 1), ...attempt('b1', 'together', 1, blocked)];
    const made = report(old);
    for (const name of pair) {
      assert.deepStrictEqual(
        lens(made, name),
        tally({ rounds: 1, notRecorded: { rounds: 1, findings: 0 } }),
        name,
      );
    }
  });

  it('counts the findings a round of lenses together did not keep as not recorded on each of its lenses (review of #572)', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'together', 1, blocked, {
        findings: { kept: [through('diff/security', finding('src/a.ts', 1))], more: 3 },
      }),
    ];
    const made = report(events);
    for (const name of pair) {
      assert.deepStrictEqual(lens(made, name)?.notRecorded, { rounds: 0, findings: 3 }, name);
    }
  });

  it("tracks each lens's findings at one place apart, each taking one disposition in order (review of #572)", () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'together', 1, blocked, {
        findings: kept(
          through('diff/correctness', finding('src/a.ts', 1)),
          through('diff/security', finding('src/a.ts', 1)),
        ),
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed(
          { file: 'src/a.ts', line: 1, disposition: 'fixed' },
          { file: 'src/a.ts', line: 1, disposition: 'dismissed', why: 'see a.test.ts:3' },
        ),
        { from: 'together' },
      ),
      // Security contests its dismissal: a new finding of its own, open.
      ...attempt('b1', 'together', 2, tasted([through('diff/security', finding('src/a.ts', 1))])),
    ];
    const made = report(events);
    assert.deepStrictEqual(
      lens(made, 'diff/correctness'),
      tally({
        rounds: 2,
        severity: { blocker: 0, major: 1, minor: 0 },
        ends: { fixed: 1, dismissed: 0, 'pre-existing': 0, open: 0 },
      }),
    );
    assert.deepStrictEqual(
      lens(made, 'diff/security'),
      tally({
        rounds: 2,
        severity: { blocker: 0, major: 2, minor: 0 },
        ends: { fixed: 0, dismissed: 1, 'pre-existing': 0, open: 1 },
      }),
    );
  });

  it('keeps a shared row per set of lenses together, in the order of their names (review of #572)', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'together', 1, tasted([]), { usage: usage(1, 1, 1, 1) }),
      ...ordered('b2', 2),
      ...attempt('b2', 'advised', 1, tasted([]), { usage: usage(2, 2, 2, 2) }),
      ...attempt('b2', 'together', 1, tasted([]), { usage: usage(4, 4, 4, 4) }),
    ];
    assert.deepStrictEqual(report(events).shared, [
      { lenses: ['diff/acceptance', 'diff/security'], rounds: 1, usage: usage(2, 2, 2, 2) },
      { lenses: pair, rounds: 2, usage: usage(5, 5, 5, 5) },
    ]);
  });

  it('counts a finding that names none of the lenses the files now give its step as not recorded, and still takes its disposition (review of #572)', () => {
    // The step ran with one lens, so its finding names none; the files now give it two together.
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'together', 1, blocked, {
        findings: kept(finding('src/a.ts', 1), through('diff/security', finding('src/a.ts', 1))),
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed(
          { file: 'src/a.ts', line: 1, disposition: 'fixed' },
          { file: 'src/a.ts', line: 1, disposition: 'dismissed', why: 'see a.test.ts:3' },
        ),
        { from: 'together' },
      ),
    ];
    const made = report(events);
    assert.deepStrictEqual(
      lens(made, 'diff/correctness'),
      tally({ rounds: 1, notRecorded: { rounds: 0, findings: 1 } }),
    );
    assert.deepStrictEqual(
      lens(made, 'diff/security'),
      tally({
        rounds: 1,
        severity: { blocker: 0, major: 1, minor: 0 },
        ends: { fixed: 0, dismissed: 1, 'pre-existing': 0, open: 0 },
        notRecorded: { rounds: 0, findings: 1 },
      }),
    );
  });
});

describe('formatLensReport', () => {
  it('prints each lens with its file, its findings, how they ended and its tokens', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, {
        usage: usage(1_234_567, 20, 30, 40),
        findings: { kept: [finding('src/a.ts', 1, 'blocker'), finding('src/b.ts', 2)], more: 2 },
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/a.ts', line: 1, disposition: 'fixed' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, blocked),
      ...attempt('b1', 'acceptance', 1, tasted([])),
      ...ordered('b2', 2, 'old'),
      ...attempt('b2', 'review', 1, tasted([finding('src/c.ts', 3, 'minor')])),
    ];
    assert.equal(
      formatLensReport(report(events)),
      [
        'diff/acceptance  defaults/lenses/diff/acceptance.md',
        '  1 round, no findings',
        '  rounds to pass: 1 (1 step)',
        '  tokens: none reported',
        'diff/correctness  defaults/lenses/diff/correctness.md',
        '  2 rounds, 2 findings: 1 blocker, 1 major',
        '  ended: 1 fixed, 1 open',
        '  not recorded: 1 round, 2 findings',
        '  tokens: 1,234,567 input, 20 output, 30 cache read, 40 cache write',
        'diff/security  lenses/diff/security.md',
        '  no rounds',
        '',
        'Lens steps the recipe files no longer have:',
        'old/review',
        '  1 round, 1 finding: 1 minor',
        '  ended: 1 open',
        '  rounds to pass: 1 (1 step)',
        '  tokens: none reported',
        '',
      ].join('\n'),
    );
  });

  it('prints the tokens of a lens whose attempts used some and never reviewed (review of #572)', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt(
        'b1',
        'acceptance',
        1,
        { kind: 'failed', retryable: true, reason: 'the out doc is missing' },
        { usage: usage(5, 6, 7, 8) },
      ),
    ];
    assert.equal(
      formatLensReport(report(events, { ...source, lenses: [source.lenses[0] ?? assert.fail()] })),
      [
        'diff/acceptance  defaults/lenses/diff/acceptance.md',
        '  no rounds',
        '  tokens: 5 input, 6 output, 7 cache read, 8 cache write',
        '',
      ].join('\n'),
    );
  });

  it('prints the lenses together on a row of their own, with the tokens they shared (ADR 0220)', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'together', 1, tasted([through('diff/security', finding('src/a.ts', 1))]), {
        usage: usage(1, 2, 3, 4),
      }),
    ];
    assert.equal(
      formatLensReport(report(events, { ...source, lenses: source.lenses.slice(1) })),
      [
        'diff/correctness  defaults/lenses/diff/correctness.md',
        '  1 round, no findings',
        '  tokens: none reported',
        'diff/security  lenses/diff/security.md',
        '  1 round, 1 finding: 1 major',
        '  ended: 1 open',
        '  tokens: none reported',
        '',
        'Lenses together, their tokens not split:',
        'diff/correctness + diff/security',
        '  1 round',
        '  tokens: 1 input, 2 output, 3 cache read, 4 cache write',
        '',
      ].join('\n'),
    );
  });

  it('prints the rounds its steps took to pass, by rounds, after how the findings ended (#673)', () => {
    const passIn = (batchId: string, rounds: number): Event[] => [
      ...ordered(batchId, 1),
      ...Array.from({ length: rounds - 1 }, (_, n) =>
        attempt(batchId, 'correctness', n + 1, tasted([finding('src/a.ts', n + 1)])),
      ).flat(),
      ...attempt(batchId, 'correctness', rounds, tasted([])),
    ];
    const events = [...passIn('b1', 3), ...passIn('b2', 1), ...passIn('b3', 1)];
    assert.equal(
      formatLensReport(report(events, { ...source, lenses: source.lenses.slice(1, 2) })),
      [
        'diff/correctness  defaults/lenses/diff/correctness.md',
        '  5 rounds, 2 findings: 2 major',
        '  ended: 2 open',
        '  rounds to pass: 1 (2 steps), 3 (1 step)',
        '  tokens: none reported',
        '',
      ].join('\n'),
    );
  });

  it('prints no rounds-to-pass line for a lens whose steps never approved (#673)', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, { findings: kept(finding('src/a.ts', 1)) }),
    ];
    assert.equal(
      formatLensReport(report(events, { ...source, lenses: source.lenses.slice(1, 2) })),
      [
        'diff/correctness  defaults/lenses/diff/correctness.md',
        '  1 round, 1 finding: 1 major',
        '  ended: 1 open',
        '  tokens: none reported',
        '',
      ].join('\n'),
    );
  });

  it('prints a lens without rounds as before rounds to pass (#673)', () => {
    assert.equal(
      formatLensReport(report(ordered('b1', 1), { ...source, lenses: source.lenses.slice(2) })),
      ['diff/security  lenses/diff/security.md', '  no rounds', ''].join('\n'),
    );
  });

  it('says so when no recipe has a lens step', () => {
    assert.equal(formatLensReport(report([], { ...source, lenses: [] })), 'No lenses.\n');
  });
});

// The split by model: each attempt counts under the model its init event recorded, as the
// full id, never its family; an attempt with none counts under `undefined`, shown as "model not
// recorded". A finding counts once, under the model of the round that raised it first.
const opus = 'claude-opus-5-5';
const sonnet = 'claude-sonnet-5-5';
const split = (events: readonly Event[], from = source): LensModels =>
  lensModels(fold(events), from, recipesRun(events));
const modelsOf = (made: LensModels, name: string): readonly ModelTally[] | undefined =>
  made.lenses.find((each) => each.name === name)?.models;
const onModel = (
  model: string | undefined,
  counts: Partial<Omit<ModelTally, 'model'>> = {},
): ModelTally => ({
  model,
  rounds: 0,
  severity: { blocker: 0, major: 0, minor: 0 },
  ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 0 },
  usage: zero,
  ...counts,
});

describe('lensReport with the models its attempts ran on (#847)', () => {
  it("counts a lens's rounds, findings and tokens as it did before attempts recorded a model", () => {
    const rounds = (model: string | undefined): Event[] => [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, {
        ...(model === undefined ? {} : { model }),
        usage: usage(10, 20, 30, 40),
        findings: kept(finding('src/a.ts', 1, 'blocker'), finding('src/b.ts', 2)),
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/a.ts', line: 1, disposition: 'fixed' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, tasted([]), {
        ...(model === undefined ? {} : { model }),
        usage: usage(1, 2, 3, 4),
      }),
    ];
    assert.deepStrictEqual(
      lens(report(rounds(opus)), 'diff/correctness'),
      lens(report(rounds(undefined)), 'diff/correctness'),
    );
    assert.deepStrictEqual(
      lens(report(rounds(opus)), 'diff/correctness'),
      tally({
        rounds: 2,
        passed: [2],
        severity: { blocker: 1, major: 1, minor: 0 },
        ends: { fixed: 1, dismissed: 0, 'pre-existing': 0, open: 1 },
        usage: usage(11, 22, 33, 44),
      }),
    );
  });
});

describe('lensModels (#847)', () => {
  it("splits a lens's rounds, findings by severity and end, and tokens by the model each attempt recorded", () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, {
        model: opus,
        usage: usage(10, 20, 30, 40),
        findings: kept(finding('src/a.ts', 1, 'blocker'), finding('src/b.ts', 2)),
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/a.ts', line: 1, disposition: 'fixed' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, tasted([finding('src/c.ts', 3, 'minor')]), {
        model: sonnet,
        usage: usage(1, 2, 3, 4),
      }),
    ];
    assert.deepStrictEqual(modelsOf(split(events), 'diff/correctness'), [
      onModel(opus, {
        rounds: 1,
        severity: { blocker: 1, major: 1, minor: 0 },
        ends: { fixed: 1, dismissed: 0, 'pre-existing': 0, open: 1 },
        usage: usage(10, 20, 30, 40),
      }),
      onModel(sonnet, {
        rounds: 1,
        severity: { blocker: 0, major: 0, minor: 1 },
        ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 1 },
        usage: usage(1, 2, 3, 4),
      }),
    ]);
  });

  it('orders the models by their full id, never their family, and puts the attempts with none last', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'acceptance', 1, tasted([]), { usage: usage(2, 0, 0, 0) }),
      ...attempt('b1', 'acceptance', 2, tasted([]), { model: sonnet }),
      ...attempt('b1', 'acceptance', 3, tasted([]), { model: opus }),
      ...attempt('b1', 'acceptance', 4, tasted([]), { model: 'claude-opus-5-4' }),
    ];
    assert.deepStrictEqual(modelsOf(split(events), 'diff/acceptance'), [
      onModel('claude-opus-5-4', { rounds: 1 }),
      onModel(opus, { rounds: 1 }),
      onModel(sonnet, { rounds: 1 }),
      onModel(undefined, { rounds: 1, usage: usage(2, 0, 0, 0) }),
    ]);
  });

  it("adds up, over the models, to the lens's own totals", () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, {
        model: opus,
        usage: usage(10, 20, 30, 40),
        findings: kept(finding('src/a.ts', 1, 'blocker'), finding('src/b.ts', 2)),
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/a.ts', line: 1, disposition: 'dismissed', why: 'see a.test.ts:2' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, blocked, {
        model: sonnet,
        usage: usage(1, 2, 3, 4),
        findings: kept(finding('src/c.ts', 3, 'minor')),
      }),
      ...attempt('b1', 'implement', 3, implemented, { from: 'correctness' }),
      ...attempt('b1', 'correctness', 3, blocked, {
        usage: usage(100, 0, 0, 0),
        findings: kept(finding('src/d.ts', 4)),
      }),
    ];
    const totals = lens(report(events), 'diff/correctness') ?? assert.fail();
    const models = modelsOf(split(events), 'diff/correctness') ?? assert.fail();
    assert.equal(models.length, 3);
    const sum = (pick: (each: ModelTally) => number): number =>
      models.reduce((all, each) => all + pick(each), 0);
    assert.equal(
      sum(({ rounds }) => rounds),
      totals.rounds,
    );
    for (const key of ['blocker', 'major', 'minor'] as const) {
      assert.equal(
        sum(({ severity }) => severity[key]),
        totals.severity[key],
        key,
      );
    }
    for (const key of ['fixed', 'dismissed', 'pre-existing', 'open'] as const) {
      assert.equal(
        sum(({ ends }) => ends[key]),
        totals.ends[key],
        key,
      );
    }
    for (const key of [
      'inputTokens',
      'outputTokens',
      'cacheReadTokens',
      'cacheWriteTokens',
    ] as const) {
      assert.equal(
        sum(({ usage: used }) => used[key]),
        totals.usage[key],
        key,
      );
    }
  });

  it('counts a finding raised again on another model once, under the model that raised it first, with its latest severity', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'acceptance', 1, tasted([finding('src/a.ts', 1, 'minor')]), { model: opus }),
      ...attempt('b1', 'acceptance', 2, tasted([finding('src/a.ts', 1, 'major')]), {
        model: sonnet,
      }),
    ];
    assert.deepStrictEqual(modelsOf(split(events), 'diff/acceptance'), [
      onModel(opus, {
        rounds: 1,
        severity: { blocker: 0, major: 1, minor: 0 },
        ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 1 },
      }),
      onModel(sonnet, { rounds: 1 }),
    ]);
  });

  it('counts the tokens of an attempt that did not review under its model, with no round', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt(
        'b1',
        'acceptance',
        1,
        { kind: 'failed', retryable: true, reason: 'the out doc is missing' },
        { model: opus, usage: usage(5, 6, 7, 8) },
      ),
      ...attempt('b1', 'acceptance', 2, tasted([]), { model: sonnet, usage: usage(1, 1, 1, 1) }),
    ];
    assert.deepStrictEqual(modelsOf(split(events), 'diff/acceptance'), [
      onModel(opus, { usage: usage(5, 6, 7, 8) }),
      onModel(sonnet, { rounds: 1, usage: usage(1, 1, 1, 1) }),
    ]);
  });

  it("splits the rounds and findings of lenses together by model, and leaves their shared tokens to no lens's", () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'together', 1, tasted([through('diff/security', finding('src/a.ts', 1))]), {
        model: opus,
        usage: usage(1, 2, 3, 4),
      }),
    ];
    const made = split(events);
    assert.deepStrictEqual(modelsOf(made, 'diff/correctness'), [onModel(opus, { rounds: 1 })]);
    assert.deepStrictEqual(modelsOf(made, 'diff/security'), [
      onModel(opus, {
        rounds: 1,
        severity: { blocker: 0, major: 1, minor: 0 },
        ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 1 },
      }),
    ]);
  });

  it('lists every lens in use in the report order, with no models for one that never ran', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'acceptance', 1, tasted([]), { model: opus }),
    ];
    const made = split(events);
    assert.deepStrictEqual(
      made.lenses.map(({ name }) => name),
      ['diff/acceptance', 'diff/correctness', 'diff/security'],
    );
    assert.deepStrictEqual(modelsOf(made, 'diff/acceptance'), [onModel(opus, { rounds: 1 })]);
    assert.deepStrictEqual(modelsOf(made, 'diff/correctness'), []);
    assert.deepStrictEqual(modelsOf(made, 'diff/security'), []);
    assert.deepStrictEqual(made.gone, []);
  });

  it('splits a lens step the recipe files no longer have by model too', () => {
    const events = [
      ...ordered('b1', 1, 'old'),
      ...attempt('b1', 'review', 1, tasted([finding('src/c.ts', 3, 'minor')]), {
        model: opus,
        usage: usage(1, 1, 1, 1),
      }),
    ];
    assert.deepStrictEqual(split(events).gone, [
      {
        recipe: 'old',
        stepId: 'review',
        models: [
          onModel(opus, {
            rounds: 1,
            severity: { blocker: 0, major: 0, minor: 1 },
            ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 1 },
            usage: usage(1, 1, 1, 1),
          }),
        ],
      },
    ]);
  });
});

describe('formatLensModels (#847)', () => {
  it('prints each lens that ran under its models, a model with no record as "model not recorded", and the lens steps the files no longer have apart', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt('b1', 'correctness', 1, blocked, {
        model: opus,
        usage: usage(1_234_567, 20, 30, 40),
        findings: kept(finding('src/a.ts', 1, 'blocker'), finding('src/b.ts', 2)),
      }),
      ...attempt(
        'b1',
        'implement',
        2,
        disposed({ file: 'src/a.ts', line: 1, disposition: 'fixed' }),
        { from: 'correctness' },
      ),
      ...attempt('b1', 'correctness', 2, tasted([])),
      ...attempt('b1', 'acceptance', 1, tasted([]), { model: sonnet, usage: usage(1, 2, 3, 4) }),
      ...ordered('b2', 2, 'old'),
      ...attempt('b2', 'review', 1, tasted([finding('src/c.ts', 3, 'minor')]), { model: opus }),
    ];
    assert.equal(
      formatLensModels(split(events)),
      [
        'By model:',
        'diff/acceptance',
        `  ${sonnet}`,
        '    1 round, no findings',
        '    tokens: 1 input, 2 output, 3 cache read, 4 cache write',
        'diff/correctness',
        `  ${opus}`,
        '    1 round, 2 findings: 1 blocker, 1 major',
        '    ended: 1 fixed, 1 open',
        '    tokens: 1,234,567 input, 20 output, 30 cache read, 40 cache write',
        '  model not recorded',
        '    1 round, no findings',
        '    tokens: none reported',
        '',
        'Lens steps the recipe files no longer have:',
        'old/review',
        `  ${opus}`,
        '    1 round, 1 finding: 1 minor',
        '    ended: 1 open',
        '    tokens: none reported',
        '',
      ].join('\n'),
    );
  });

  it('prints the tokens of a model whose attempts never reviewed', () => {
    const events = [
      ...ordered('b1', 1),
      ...attempt(
        'b1',
        'acceptance',
        1,
        { kind: 'failed', retryable: true, reason: 'the out doc is missing' },
        { model: opus, usage: usage(5, 6, 7, 8) },
      ),
    ];
    assert.equal(
      formatLensModels(split(events)),
      [
        'By model:',
        'diff/acceptance',
        `  ${opus}`,
        '    no rounds',
        '    tokens: 5 input, 6 output, 7 cache read, 8 cache write',
        '',
      ].join('\n'),
    );
  });

  it('prints nothing when no lens has a round or tokens', () => {
    assert.equal(formatLensModels(split(ordered('b1', 1))), '');
  });
});

describe('lensSource', () => {
  // amber: implement (a committing brewer that reads a lens as an input, as the Gauger reads
  // diff/test-design) and taste (a Taster's lens step), from loaded files.
  const lensFile = (name: string) => ({
    path: `defaults/lenses/diff/${name}.md`,
    text: `Look at ${name}.`,
  });
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText(
          'amber',
          [
            brewerStep('implement', 'gauger'),
            brewerStep('taste', 'taster', {
              lens: 'diff/security',
              onFindings: { goto: 'implement', maxRounds: 1 },
            }),
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
      },
    ],
    brewers: [
      {
        path: 'brewers/gauger.md',
        text: brewerText('gauger', {
          access: 'write',
          git: { commit: true },
          produces: 'commits',
          inputs: [{ name: 'testDesign', from: 'lens:diff/test-design' }],
        }),
      },
      {
        path: 'brewers/taster.md',
        text: brewerText('taster', { output: { doc: 'taste.md', schema: 'tasting' } }),
      },
    ],
    defaults: { lenses: [lensFile('security'), lensFile('test-design'), lensFile('unused')] },
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

  it('lists the lenses a lens step reviews through, not one a brewer reads as an input', () => {
    assert.deepStrictEqual(lensSource(loaded).lenses, [
      { name: 'diff/security', path: 'defaults/lenses/diff/security.md' },
    ]);
  });

  it("gives a lens step's lens, none for another step, and nothing for a step no recipe has", () => {
    const { step } = lensSource(loaded);
    assert.deepStrictEqual(step('amber', 'taste'), { lens: 'diff/security' });
    assert.deepStrictEqual(step('amber', 'implement'), { lens: undefined });
    assert.equal(step('amber', 'review'), undefined);
    assert.equal(step('stout', 'taste'), undefined);
  });

  it('gives a step of lenses together each of its lenses, and lists them in use (ADR 0220)', () => {
    const together = loadRecipes({
      recipes: [
        {
          path: 'recipes/amber.jsonc',
          text: recipeText(
            'amber',
            [
              brewerStep('implement', 'gauger'),
              brewerStep('taste', 'taster', {
                lenses: ['diff/security', 'diff/unused'],
                onFindings: { goto: 'implement', maxRounds: 1 },
              }),
              { action: 'openPullRequest' },
            ],
            { testFirst: false },
          ),
        },
      ],
      brewers: [
        {
          path: 'brewers/gauger.md',
          text: brewerText('gauger', {
            access: 'write',
            git: { commit: true },
            produces: 'commits',
          }),
        },
        {
          path: 'brewers/taster.md',
          text: brewerText('taster', { output: { doc: 'taste.md', schema: 'tasting' } }),
        },
      ],
      defaults: { lenses: [lensFile('security'), lensFile('unused')] },
    });
    assert.ok(together.valid, together.valid ? '' : together.problems.join('\n'));
    const made = lensSource(together);
    assert.deepStrictEqual(made.step('amber', 'taste'), {
      lens: undefined,
      together: ['diff/security', 'diff/unused'],
    });
    assert.deepStrictEqual(
      made.lenses.map(({ name }) => name),
      ['diff/security', 'diff/unused'],
    );
  });
});

describe('lensReport of a plan review, whose planner answers only the major findings', () => {
  const planned = (...dispositions: Disposition[]): Outcome => ({
    kind: 'succeeded',
    output: {
      status: 'done',
      summary: 'planned',
      assumptions: [],
      subOrders: [subOrder('schema')],
      alternatives,
      dispositions,
    },
  });
  const about = (severity: TastingFinding['severity'], ofLens: string): TastingFinding => ({
    severity,
    lens: ofLens,
    why: `schema: a ${severity} one`,
    introduced: true,
    confidence: 0.9,
  });
  /** The first plan, a review with a note before the major finding, and the corrected plan. */
  const corrected = (answer: Disposition) => [
    ...ordered('b1', 1),
    ...attempt('b1', 'plan', 1, planned()),
    ...attempt('b1', 'together', 1, blocked, {
      findings: kept(about('minor', 'diff/correctness'), about('major', 'diff/security')),
    }),
    ...attempt('b1', 'plan', 2, planned(answer), { from: 'together' }),
  ];
  const none = { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 0 };

  it('counts the major finding as fixed and the note before it as open', () => {
    const made = report(corrected({ disposition: 'fixed' }));
    assert.deepStrictEqual(lens(made, 'diff/security')?.ends, { ...none, fixed: 1 });
    assert.deepStrictEqual(lens(made, 'diff/correctness')?.ends, { ...none, open: 1 });
  });

  it('counts the major finding as dismissed and the note before it as open', () => {
    const made = report(corrected({ disposition: 'dismissed', why: 'the order asks for it' }));
    assert.deepStrictEqual(lens(made, 'diff/security')?.ends, { ...none, dismissed: 1 });
    assert.deepStrictEqual(lens(made, 'diff/correctness')?.ends, { ...none, open: 1 });
  });

  it('counts a note a person marked fix as fixed, and the major finding they ignored as open', () => {
    const open = [about('major', 'diff/security'), about('minor', 'diff/correctness')].map(
      ({ confidence: _, ...finding }) => finding,
    );
    const made = report([
      ...ordered('b1', 1),
      ...attempt('b1', 'plan', 1, planned()),
      ...attempt('b1', 'together', 1, blocked, { findings: { kept: open, more: 0 } }),
      eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason: {
          kind: 'blocked',
          stepId: 'together',
          blockerKind: 'findings',
          summary: 'fix it',
          roundsOut: { rounds: 1, open, more: 0 },
        },
      }),
      eventBuilders['batch.resumed']({
        batchId: 'b1',
        action: 'answer',
        findings: { fix: [2], ignore: [1] },
      }),
      ...attempt('b1', 'plan', 2, planned({ disposition: 'fixed' }), { from: 'together' }),
    ]);
    assert.deepStrictEqual(lens(made, 'diff/correctness')?.ends, { ...none, fixed: 1 });
    assert.deepStrictEqual(lens(made, 'diff/security')?.ends, { ...none, open: 1 });
  });
});
