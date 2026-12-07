// The shapes a test of Brett's mutant run needs: the batch's events up to a started Brett attempt,
// the code and its diff, a test map, and a test run that passed, as `mutated` reads them.

import { join } from 'node:path';
import type { TestRunEnd } from '../../src/checks/check-runner.ts';
import type { MappedReport } from '../../src/checks/red-proof.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { GitResult } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

export const T0 = '2026-11-03T12:00:00.000Z';
export const CLONE = join('/work', 'acme.api', 'clone.git');
/** The commit of the implement attempt's worktree, and of the Brett attempt's. */
export const BASE = 'a'.repeat(40);
export const HEAD = 'c'.repeat(40);
export const BRETT: AttemptRef = { batchId: '12-1', stepId: 'brett', attempt: 1 };

const deadlineAt = '2026-11-03T12:20:00.000Z';

const worktree = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: join('/work', 'acme.api', 'attempts', '12-1', stepId, '1'),
  branch: `foedrum/12-1/${stepId}/1`,
  commit,
});

/** Batch 12-1 with its implement attempt succeeded and its Brett attempt started. */
export const brettEvents: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'taste', reason: 'l' }),
  eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'implement', deadlineAt }),
  eventBuilders['step.started']({
    batchId: '12-1',
    stepId: 'implement',
    at: T0,
    worktree: worktree('implement', BASE),
  }),
  eventBuilders['step.finished']({
    batchId: '12-1',
    stepId: 'implement',
    at: T0,
    outcome: { kind: 'succeeded', output: null },
  }),
  eventBuilders['step.scheduled']({ ...BRETT, deadlineAt }),
  eventBuilders['step.started']({ ...BRETT, at: T0, worktree: worktree('brett', HEAD) }),
];

/** The one line of code of the batch's change, and the diff that adds it. */
export const CODE = 'export const add = (a, b) => a + b;\n';
export const DIFF = [
  'diff --git a/src/add.mjs b/src/add.mjs',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/add.mjs',
  '@@ -0,0 +1,1 @@',
  '+export const add = (a, b) => a + b;',
  '',
].join('\n');

/** A git answer that ended with `stdout`. */
export const gitOk = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

/** The map of one module: code in `src`, tests in `test`, a TAP report. */
export const brettMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'report.tap' },
        coverage: 'none',
      },
    ],
  },
};

/** A run whose report has one test that passed. */
export const passingRun: TestRunEnd = {
  kind: 'ran',
  reading: {
    result: 'exited',
    check: 'test',
    command: 'node --test',
    durationMs: 0,
    exitCode: 0,
    tail: '',
  },
  reports: [
    {
      module: 'api',
      other: '',
      tests: [{ name: 'adds two numbers', result: 'passed', leaf: true, detail: '' }],
    },
  ] satisfies MappedReport[],
};
