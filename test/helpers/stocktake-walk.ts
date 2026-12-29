// The events of a stocktake batch that ended its report and started its walk-through: one lens step,
// the sceptic and the report, each in its own worktree, so the engine can read the batch's findings.

import { join } from 'node:path';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { ReportFinding } from '../../src/engine/stocktake.ts';
import { recordedKey } from '../../src/engine/stocktake-record.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

export const WALK_BATCH = '12-1';

/** A finding as a Stocktaker writes it. */
export interface Stocked {
  file: string;
  line: number;
  severity: 'blocker' | 'major' | 'minor';
  what: string;
  example: string;
  confidence: number;
}

/** A finding of `what`, a major one the Stocktaker is fairly sure of unless `more` says otherwise. */
export const stocked = (what: string, more: Partial<Stocked> = {}): Stocked => ({
  file: `src/${what}.ts`,
  line: 7,
  severity: 'major',
  what,
  example: `EXAMPLE-${what}`,
  confidence: 0.8,
  ...more,
});

/** A finding as the report keeps it, still open unless `more` says it is refuted or fixed. */
export const reported = (
  what: string,
  more: Partial<ReportFinding> = {},
): ReportFinding & { recipe: string; step: string } => ({
  recipe: 'stocktake',
  ...stocked(what),
  step: 'security',
  lens: 'diff/security',
  refuted: false,
  fixed: false,
  reason: `REASON-${what}`,
  ...more,
});

/** A plan entry the plan schema reads: ready, built by `nip` in acme/api, unless `more` says otherwise. */
export const plannedOrder = (
  id: string,
  more: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id,
  title: `Fix ${id}`,
  repo: 'acme/api',
  size: { lines: 100, mechanism: 'one guard' },
  doneWhen: ['the guard holds'],
  touches: [{ path: 'src/a.ts' }],
  dependencies: [],
  recipe: 'nip',
  why: 'one line',
  ready: true,
  ...more,
});

// Built at run time: a commit is hexadecimal, and a literal of that length reads as a key.
export const COMMIT = ['0123456789ab', 'cdef'.repeat(7)].join('');
const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-15T13:00:00.000Z';
const sessionId = ['00000000', '0000', '4000', '8000', '000000000006'].join('-');
const ref = (stepId: string) => ({ batchId: WALK_BATCH, stepId, attempt: 1 });
/** The worktree of the step `stepId`. */
export const walkTree = (stepId: string): string => join('/work', stepId);

const started = (stepId: string): Event[] => [
  eventBuilders['step.scheduled']({ ...ref(stepId), deadlineAt }),
  eventBuilders['step.started']({
    ...ref(stepId),
    at,
    session: { id: sessionId, agent: 'claude_sub', worktree: walkTree(stepId) },
    worktree: {
      repo: 'acme/api',
      path: walkTree(stepId),
      branch: `foedrum/${WALK_BATCH}/${stepId}/1`,
      commit: COMMIT,
    },
  }),
];

/** One step that ran and succeeded with `output`, through JSON as the event log keeps it. */
const ran = (stepId: string, output: unknown): Event[] => [
  ...started(stepId),
  eventBuilders['step.finished']({
    ...ref(stepId),
    outcome: { kind: 'succeeded', output: JSON.parse(JSON.stringify(output)) },
  }),
];

/** What a batch of two lenses and an earlier stocktake adds to `walkEvents`' one lens and no earlier one. */
export interface Walked {
  /** What the Stocktaker of the necessity lens found; given, the batch ran that lens too. */
  necessity?: readonly Stocked[] | undefined;
  /** The earlier stocktake the batch recorded. */
  earlier?: { findings: readonly object[] } | undefined;
  /** What the Stocktaker of the security lens said of the earlier findings. */
  claims?: readonly object[] | undefined;
  /** What the sceptic said of the earlier findings. */
  answers?: readonly object[] | undefined;
}

const EARLIER = ['abcdef012345', '6789'.repeat(7)].join('');

/**
 * The batch's events once the report is out and the walk-through has started: the Stocktaker of the
 * security lens found `findings`, and the sceptic refuted those named in `refuted`.
 */
export const walkEvents = (
  findings: readonly Stocked[],
  refuted: readonly string[] = [],
  { necessity, earlier, claims, answers }: Walked = {},
): Event[] => {
  const all = [...findings, ...(necessity ?? [])];
  return [
    eventBuilders['batch.ordered']({
      batchId: WALK_BATCH,
      order: { issue: 12 },
      routeBy: deadlineAt,
    }),
    recipeChosenBy.label({ batchId: WALK_BATCH, recipe: 'stocktake', reason: 'label' }),
    eventBuilders['effect.applied']({
      key: effectKey.encode(recordedKey(WALK_BATCH)),
      result: {
        repo: 'acme/api',
        commit: COMMIT,
        steps: (necessity === undefined ? ['security'] : ['security', 'necessity']).map((step) => ({
          step,
          lens: `diff/${step}`,
        })),
        earlier: earlier === undefined ? null : { commit: EARLIER, ...earlier },
      },
    }),
    ...ran('security', {
      status: 'done',
      summary: 'Took stock',
      assumptions: [],
      findings,
      ...(claims === undefined ? {} : { earlier: claims }),
    }),
    ...(necessity === undefined
      ? []
      : ran('necessity', {
          status: 'done',
          summary: 'Took stock',
          assumptions: [],
          findings: necessity,
        })),
    ...ran('refute', {
      status: 'done',
      summary: 'Tried to refute',
      assumptions: [],
      findings: all.map((each) => ({
        ...each,
        refuted: refuted.includes(each.what),
        reason: `REASON-${each.what}`,
      })),
      ...(answers === undefined ? {} : { earlier: answers }),
    }),
    ...ran('report', { findingsPath: 'acme.api/findings.json' }),
    ...started('walk-through'),
  ];
};
