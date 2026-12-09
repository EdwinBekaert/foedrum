// The batch a findings stop leaves when one of its open findings is about a test file the batch's
// Gauger committed, for tests of what a person's answer does with it: the stop's two
// findings, the recipes that have a Gauger or none, and the readers of what `decide` answers.

import assert from 'node:assert/strict';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';
import { fakeRecipe, fakeRecipes, hour } from './fake-recipes.ts';
import { findingsStopEvents } from './findings-stop.ts';
import { stored } from './stored-finding.ts';

export const at = '2026-10-15T12:00:00.000Z';

/** Finding 1 of the stop: about a test file the Gauger committed. */
export const onTest = {
  file: 'test/unit/poll.test.ts',
  line: 12,
  severity: 'major',
  why: 'the test never fails when the poll has no deadline',
  introduced: true,
  confidence: 0.9,
} as const;
/** Finding 2 of the stop: about code. */
export const onCode = {
  file: 'src/poll.ts',
  line: 3,
  severity: 'major',
  why: 'the poll has no deadline',
  introduced: true,
  confidence: 0.9,
} as const;
export const openFindings = [onTest, onCode] as const;

/**
 * The context of a recipe whose steps are gauge, implement, taste and tidy, taste's findings going
 * back to implement and gauge the step its red proof proves; `skips` the `when` that is false for
 * each step the batch skips, `maxRounds` the rounds of the findings route.
 */
export const withGauger = (skips: Record<string, string> = {}, maxRounds = 1): Context => ({
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    stout: fakeRecipe({
      steps: ['gauge', 'implement', 'taste', 'tidy'],
      routes: { taste: { findings: 'implement' } },
      proven: 'gauge',
      skips,
      maxRounds,
      pullRequests: [],
    }),
  }),
});
/** The same recipe without a Gauger. */
export const withoutGauger: Context = {
  ...withGauger(),
  recipes: fakeRecipes({
    stout: fakeRecipe({
      steps: ['implement', 'taste', 'tidy'],
      routes: { taste: { findings: 'implement' } },
      maxRounds: 1,
      pullRequests: [],
    }),
  }),
};

interface Finding {
  file: string;
  line: number;
  severity: 'major' | 'minor';
  why: string;
  introduced: boolean;
  confidence: number;
}
interface StopOptions {
  batchId?: string;
  /** The repository the Taster's worktree is in; default the helper's own. */
  repo?: string;
  /** The findings the stop lists, in the order it numbers them; default the two above. */
  open?: readonly Finding[];
}

/** The findings stop of the helper, holding `open` instead of its own two. */
export const stopWithOpenFindings = ({
  batchId = 'b1',
  repo,
  open: asked = openFindings,
}: StopOptions = {}): Event[] =>
  findingsStopEvents({ at, batchId }).map((event) => {
    const open = asked.map(stored);
    if (event.type === 'step.started' && event.worktree !== undefined && repo !== undefined) {
      return { ...event, worktree: { ...event.worktree, repo } };
    }
    if (event.type === 'step.finished' && event.findings !== undefined) {
      return {
        ...event,
        findings: { ...event.findings, kept: open },
      };
    }
    if (event.type === 'batch.stuck' && event.reason.kind === 'blocked') {
      const roundsOut = { rounds: 1, open, more: 0 };
      return { ...event, reason: { ...event.reason, roundsOut } };
    }
    return event;
  });
/** The stop with the batch's Gauger step skipped. */
export const stopWithGaugerSkipped = (): Event[] => {
  const [ordered, chosen, ...rest] = stopWithOpenFindings();
  assert.ok(ordered !== undefined && chosen !== undefined);
  return [
    ordered,
    chosen,
    eventBuilders['step.skipped']({ stepId: 'gauge', when: 'recipe.gauge' }),
    ...rest,
  ];
};
/**
 * The stop with the batch's Gauger step having committed in `repo`, from commit `from` to `tip`:
 * the one attempt of `gauge` ran in a worktree that started at `from` and succeeded.
 */
export const stopAfterGauger = ({
  from,
  tip,
  ...stop
}: StopOptions & { from: string; tip: string }): Event[] => {
  const batchId = stop.batchId ?? 'b1';
  const [ordered, chosen, ...rest] = stopWithOpenFindings(stop);
  assert.ok(ordered !== undefined && chosen !== undefined);
  const ref = { batchId, stepId: 'gauge', attempt: 1 };
  return [
    ordered,
    chosen,
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({
      at,
      ...ref,
      worktree: {
        repo: stop.repo ?? 'acme/api',
        path: '/w/gauge',
        branch: `foedrum/${batchId}/gauge/1`,
        commit: from,
      },
    }),
    eventBuilders['step.finished']({
      at,
      ...ref,
      outcome: { kind: 'succeeded', output: null },
      tip,
    }),
    ...rest,
  ];
};

/** The text of a test map whose one module keeps its code in `src` and its tests in `tests`. */
export const testMapText = (tests: string): string =>
  JSON.stringify({
    derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'web',
        code: ['src/**'],
        tests: { paths: [tests] },
        testReport: { format: 'tap', path: 'report.tap' },
        coverage: 'none',
      },
    ],
  });

type Decided = Parameters<typeof decide>[1];

/** The events `decide` accepts `command` with, after `events`. */
export const accepted = (events: readonly Event[], command: Decided, on: Context): Event[] => {
  const decision = decide(fold(events), command, on);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? [...decision.events] : [];
};
/** The `step.scheduled` events among `events`. */
export const scheduledBy = (events: readonly Event[]) =>
  events.flatMap((event) => (event.type === 'step.scheduled' ? [event] : []));
/** Asserts `decide` refuses `command` after `events`, with a reason that matches `reasonText`. */
export const refusedWith = (
  events: readonly Event[],
  command: Decided,
  on: Context,
  reasonText: RegExp,
): void => {
  const decision = decide(fold(events), command, on);
  assert.equal(decision.kind, 'refused', JSON.stringify(decision));
  assert.match(decision.kind === 'refused' ? decision.reason : '', reasonText);
};
