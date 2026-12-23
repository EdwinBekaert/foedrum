// What the Blender gets when a conflict route sends the batch to it: the conflict and the merge
// in progress, without the Cellarman's sentence about the Gauger.
// Pure: the events are folded, the merge's record is given.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { KeptFile, MergeResult } from '../../src/schemas/store.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const deadlineAt = '2026-10-22T13:00:00.000Z';
const tip = 'e'.repeat(40);
const newer = 'f'.repeat(40);
const head = 'c'.repeat(40);
const pullRequest = 'https://github.com/acme/api/pull/12';
const OPEN = 'open-pull-request';

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'label', source: 'label' }),
];

/** One finished attempt of `stepId` in a worktree of its own. */
const attempt = (
  stepId: string,
  number: number,
  finished: Partial<Extract<Event, { type: 'step.finished' }>> = {},
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: number };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      worktree: {
        repo: 'acme/api',
        path: join('/work', `${stepId}-${number}`),
        branch: `foedrum/12-1/${stepId}-${number}`,
        commit: 'c'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'succeeded', output: null },
      ...finished,
    }),
  ];
};

const files: KeptFile[] = [
  { path: 'src/a.ts', status: 'both modified' },
  { path: 'test/a.test.ts', status: 'both modified' },
  { path: 'logo.png', status: 'both modified', unmarked: true },
];
const kept: MergeResult = { base: newer, kept: { files, more: 2 } };

const batchOf = (events: readonly Event[]) => {
  const found = fold([...ordered, ...events]).batches.get('12-1');
  assert.ok(found !== undefined);
  return found;
};
const outDocOf = (stepId: string): string | undefined =>
  stepId === 'implement' ? 'x.md' : undefined;

/** The route input of the Blender's attempt 1, sent from green's conflict. */
const fromGreen = (merge: MergeResult | undefined) => {
  const sent: Event = eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'blend',
    attempt: 1,
    deadlineAt,
    route: { from: 'green', why: 'failed', cause: { kind: 'conflict', tip } },
  });
  const conflicted = attempt('green', 1, {
    outcome: { kind: 'failed', retryable: false, reason: 'conflicts with main in src/a.ts' },
  });
  return routeOf(
    batchOf([...attempt('implement', 1), ...conflicted, sent]),
    { batchId: '12-1', stepId: 'blend', attempt: 1 },
    outDocOf,
    () => merge,
  );
};

/** The route input of the Blender's attempt 1, sent from the open pull request's conflict. */
const fromPullRequest = (merge: MergeResult | undefined) => {
  const sent = eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'blend',
    attempt: 1,
    deadlineAt,
    route: { from: OPEN, why: 'pull_request', pullRequest, head, cause: 'conflict', tip },
  }) as Event;
  const checked: Event = eventBuilders['pull_request.base_checked']({
    batchId: '12-1',
    pullRequest,
    branch: 'main',
    tip,
    head,
    conflicts: ['src/a.ts'],
  });
  return routeOf(
    batchOf([...attempt('implement', 1), ...attempt(OPEN, 1), checked, sent]),
    { batchId: '12-1', stepId: 'blend', attempt: 1 },
    outDocOf,
    () => merge,
  );
};

for (const [name, planned] of [
  ["a conflict at green's base merge", fromGreen],
  ["an open pull request's conflict", fromPullRequest],
] as const) {
  describe(`routeOf: the Blender is sent ${name} (#1402)`, () => {
    it(`names each file the kept merge left unmerged for the Blender, with its status, and the rest by count, after ${name}: regression test`, () => {
      const text = planned(kept)?.text ?? '';
      assert.ok(text.includes('- src/a.ts (both modified)'), text);
      assert.ok(text.includes('- test/a.test.ts (both modified)'), text);
      assert.ok(
        text.includes('- logo.png (both modified, without conflict markers: binary or unmarked)'),
        text,
      );
      assert.ok(text.includes('- and 2 more'), text);
    });

    it(`tells the Blender to conclude the merge: resolve each file, git add it, git commit, never abort, after ${name}: regression test`, () => {
      const text = planned(kept)?.text ?? '';
      assert.match(text, /Resolve each file/);
      assert.match(text, /git add/);
      assert.match(text, /git commit/);
      assert.match(text, /never abort/);
    });

    it(`tells the Blender a test file is resolved in the merge commit too, and that the tests guard excuses that only in a file the merge left unmerged, after ${name}`, () => {
      const text = planned(kept)?.text ?? '';
      assert.match(text, /a test file included/);
      assert.match(text, /only in a file the merge left unmerged/);
      assert.match(text, /refuses a line dropped in any other file/);
    });

    it(`does not send the Blender to a Gauger after ${name}: it has none to hand a test to`, () => {
      const text = planned(kept)?.text ?? '';
      assert.match(text, /Resolve each file/);
      assert.doesNotMatch(text, /Gauger/);
    });
  });
}
