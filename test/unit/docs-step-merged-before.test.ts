// A later docs round after a merge of main that the last docs run already held: nothing the merge
// brought in is new since that run, so the change since it is read whole. A fake git answers the
// listings by the commit they start at; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { createDocsSkip, type Docs } from '../../src/engine/docs-step.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { docsMapOf } from '../helpers/docs-map.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const batchId = '12-1';
const at = '2026-12-19T12:00:00.000Z';
const [start, mainTip, merged, documented, fixed] = ['a', 'b', 'c', 'd', 'e'].map((digit) =>
  digit.repeat(40),
) as [string, string, string, string, string];
const docs: Docs = { pages: [{ paths: ['README.md'], describes: ['src/**'] }] };

/** An attempt of `stepId` that started at `commit` and succeeded, its branch at `tip`. */
const ran = (stepId: string, attempt: number, commit: string, tip: string): Event[] => {
  const ref = { batchId, stepId, attempt };
  const path = join('/work', stepId, String(attempt));
  const worktree = { repo: 'acme/api', path, branch: `${stepId}-${attempt}`, commit };
  const output = { status: 'done', summary: 'Done', assumptions: [] };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at, worktree }),
    eventBuilders['step.finished']({ ...ref, at, tip, outcome: { kind: 'succeeded', output } }),
  ];
};

describe('the docs skip after a merge of main older than the last docs run', () => {
  it('runs the step when the change since that run is back to what the merged base holds', async () => {
    const merge = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey({ batchId, stepId: 'implement', attempt: 1 })),
      result: { base: mainTip, merged },
    });
    const [scheduled, ...brewed] = ran('implement', 1, merged, fixed);
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: at }),
      recipeChosenBy.label({ batchId, recipe: 'pint', reason: 'label' }),
      scheduled as Event,
      merge,
      ...brewed,
      ...ran('docs', 1, fixed, documented),
      ...ran('implement', 2, documented, fixed),
      eventBuilders['step.scheduled']({ batchId, stepId: 'docs', attempt: 2, deadlineAt: at }),
    ];
    // The merge is on every line, and only since the docs run does a listing name a file: against the
    // merged base the file is unchanged.
    const git: Git = async (_cwd, args) => ({
      code: 0,
      stdout: args.includes('diff') && args.includes(documented) ? 'src/app.ts\0' : '',
      stderr: '',
    });
    const skip = createDocsSkip({
      state: () => fold(events),
      docsStep: () => true,
      repository: () => 'acme/api',
      keptIn: () => 'repo',
      mapAt: async () => docsMapOf(docs),
      git,
      clone: () => join('/work', 'clone.git'),
    });
    assert.equal(await skip({ batchId, stepId: 'docs', attempt: 2 }), undefined);
  });
});
