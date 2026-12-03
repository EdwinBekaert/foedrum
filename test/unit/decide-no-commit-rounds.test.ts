// The step after a Cellarman or a Finer that committed nothing (ADR 0514, amending ADR 0435), played
// through `decide` on the default deep-brew recipe: a findings round the Cellarman answered with
// dispositions alone goes straight back to the Tasters, whose tree it is, and a Finer that changed
// nothing skips a green that already passed on its tree. No attempt committed when its tip is the
// commit its worktree started at (ADR 0478).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: loaded.recipes,
};

const BASE = 'a'.repeat(40);
const FIRST = 'c'.repeat(40);
const SECOND = 'd'.repeat(40);
const AT = '2026-10-15T12:00:00.000Z';
const DEADLINE = '2026-10-15T13:00:00.000Z';

const ref = (stepId: string, attempt: number) => ({ batchId: 'b1', stepId, attempt });

const scheduled = (
  stepId: string,
  attempt: number,
  route?: { from: string; why: 'findings' | 'failed' },
): Event => ({
  type: 'step.scheduled',
  ...ref(stepId, attempt),
  deadlineAt: DEADLINE,
  ...(route === undefined ? {} : { route }),
});

/** An attempt that started in a worktree at `commit`. */
const started = (stepId: string, attempt: number, commit: string): Event => ({
  type: 'step.started',
  at: AT,
  ...ref(stepId, attempt),
  worktree: {
    repo: 'acme/api',
    path: join('/work', `${stepId}-${attempt}`),
    branch: `foedrum/b1/${stepId}-${attempt}`,
    commit,
  },
});

const passingReading = {
  result: 'exited',
  check: 'test',
  command: 'npm test',
  durationMs: 1000,
  exitCode: 0,
  tail: '',
} as const;

/** An attempt that succeeded, on the branch tip `tip` when it is a brewer's. */
const succeeded = (stepId: string, attempt: number, tip?: string, readings = false): Event => ({
  type: 'step.finished',
  at: AT,
  ...ref(stepId, attempt),
  outcome: { kind: 'succeeded', output: null },
  ...(tip === undefined ? {} : { tip }),
  ...(readings ? { readings: [passingReading] } : {}),
});

const failedCheck = (stepId: string, attempt: number): Event => ({
  type: 'step.finished',
  at: AT,
  ...ref(stepId, attempt),
  outcome: { kind: 'failed', retryable: false, reason: 'tests fail' },
  readings: [{ ...passingReading, exitCode: 1 }],
});

const foundFindings = (stepId: string, attempt: number): Event => ({
  type: 'step.finished',
  at: AT,
  ...ref(stepId, attempt),
  outcome: {
    kind: 'failed',
    retryable: false,
    reason: 'blocked (findings): a poll has no deadline',
  },
});

const head: Event[] = [
  {
    type: 'batch.ordered',
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  },
  {
    type: 'batch.recipe_chosen',
    batchId: 'b1',
    recipe: 'deep-brew',
    reason: 'a shared path',
    source: 'label',
  },
];

/** The Cellarman's first attempt, which committed FIRST on the batch's branch. */
const implemented: Event[] = [
  scheduled('implement', 1),
  started('implement', 1, BASE),
  succeeded('implement', 1, FIRST),
];

/** The Finer's first attempt, which committed nothing, and green after it. */
const finedAndGreen: Event[] = [
  ...implemented,
  scheduled('fine', 1),
  started('fine', 1, FIRST),
  succeeded('fine', 1, FIRST),
  scheduled('green', 1),
  started('green', 1, FIRST),
  succeeded('green', 1, undefined, true),
];

/** Brett and the Taster after it, whose findings send the batch back to the Cellarman. */
const tasted: Event[] = [
  ...finedAndGreen,
  scheduled('mutants', 1),
  started('mutants', 1, FIRST),
  succeeded('mutants', 1),
  scheduled('taste', 1),
  started('taste', 1, FIRST),
  foundFindings('taste', 1),
];

/** The events that follow the success of running attempt `attempt` of `stepId`, on branch tip `tip`. */
const finishing = (stepId: string, attempt: number, tip: string, events: Event[]) => {
  const command: Command = {
    kind: 'finish',
    ...ref(stepId, attempt),
    ending: { kind: 'succeeded', output: null },
    tip,
  };
  const decision = decide(fold([...head, ...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? decision.events : [];
};

/** The attempts a decision scheduled, in order. */
const scheduledBy = (events: readonly Event[]): string[] =>
  events.flatMap((event) =>
    event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
  );

describe('the step after a Cellarman round that committed nothing (ADR 0514)', () => {
  const taste = { from: 'taste', why: 'findings' } as const;

  it('goes straight back to the Tasters when every finding was dismissed, with no Finer, green or Brett', () => {
    const events = finishing('implement', 2, FIRST, [
      ...tasted,
      scheduled('implement', 2, taste),
      started('implement', 2, FIRST),
    ]);
    assert.deepStrictEqual(
      events.map((event) => event.type),
      ['step.finished', 'step.scheduled'],
    );
    assert.deepStrictEqual(scheduledBy(events), ['taste#2']);
  });

  it('runs the Finer, green and Brett after a round that committed (regression test)', () => {
    const events = finishing('implement', 2, SECOND, [
      ...tasted,
      scheduled('implement', 2, taste),
      started('implement', 2, FIRST),
    ]);
    assert.deepStrictEqual(scheduledBy(events), ['fine#2']);
  });

  it('runs the Finer after a round with no commit that answered a failing check (regression test)', () => {
    const events = finishing('implement', 2, FIRST, [
      ...implemented,
      scheduled('fine', 1),
      started('fine', 1, FIRST),
      succeeded('fine', 1, FIRST),
      scheduled('green', 1),
      started('green', 1, FIRST),
      failedCheck('green', 1),
      scheduled('implement', 2, { from: 'green', why: 'failed' }),
      started('implement', 2, FIRST),
    ]);
    assert.deepStrictEqual(scheduledBy(events), ['fine#2']);
  });
});

describe('the step after a Finer that committed nothing (ADR 0514)', () => {
  /** The Finer's second attempt, started at `commit`, after the batch passed green on FIRST. */
  const refining = (commit: string): Event[] => [
    ...finedAndGreen,
    scheduled('mutants', 1),
    started('mutants', 1, FIRST),
    succeeded('mutants', 1),
    scheduled('fine', 2),
    started('fine', 2, commit),
  ];

  it('skips green when green passed on the same commit, and goes on to Brett', () => {
    const events = finishing('fine', 2, FIRST, refining(FIRST));
    assert.deepStrictEqual(scheduledBy(events), ['mutants#2']);
  });

  it('runs green when it has not run yet (regression test)', () => {
    const events = finishing('fine', 1, FIRST, [
      ...implemented,
      scheduled('fine', 1),
      started('fine', 1, FIRST),
    ]);
    assert.deepStrictEqual(scheduledBy(events), ['green#1']);
  });

  it('runs green when the Finer committed, though green passed on the commit it started at (regression test)', () => {
    const events = finishing('fine', 2, SECOND, refining(FIRST));
    assert.deepStrictEqual(scheduledBy(events), ['green#2']);
  });

  it('runs green when green passed on another commit than the one the Finer left (regression test)', () => {
    const events = finishing('fine', 2, SECOND, [
      ...implemented,
      scheduled('fine', 1),
      started('fine', 1, FIRST),
      succeeded('fine', 1, FIRST),
      scheduled('green', 1),
      started('green', 1, FIRST),
      succeeded('green', 1, undefined, true),
      scheduled('implement', 2, { from: 'taste', why: 'findings' }),
      started('implement', 2, FIRST),
      succeeded('implement', 2, SECOND),
      scheduled('fine', 2),
      started('fine', 2, SECOND),
    ]);
    assert.deepStrictEqual(scheduledBy(events), ['green#2']);
  });

  it('runs green when green failed on the same commit (regression test)', () => {
    const events = finishing('fine', 2, FIRST, [
      ...implemented,
      scheduled('fine', 1),
      started('fine', 1, FIRST),
      succeeded('fine', 1, FIRST),
      scheduled('green', 1),
      started('green', 1, FIRST),
      failedCheck('green', 1),
      scheduled('implement', 2, { from: 'green', why: 'failed' }),
      started('implement', 2, FIRST),
      succeeded('implement', 2, FIRST),
      scheduled('fine', 2),
      started('fine', 2, FIRST),
    ]);
    assert.deepStrictEqual(scheduledBy(events), ['green#2']);
  });
});
