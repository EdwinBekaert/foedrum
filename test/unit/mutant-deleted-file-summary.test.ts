// What the summary of a Brett attempt after a Taster's round says of a verdict it dropped because the
// round deleted the whole file the verdict was on (ADR 0488). A fake git, no test run.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, MutantRecord } from '../../src/schemas/events.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { Git } from '../../src/workspace/git.ts';
import { attemptAt, DEADLINE_AT, ran } from '../helpers/brett-round-events.ts';

const base = 'a'.repeat(40);
const first = 'c'.repeat(40);
const second = 'd'.repeat(40);
const succeeded = { kind: 'succeeded', output: null } as const;

const record = (file: string, line: number): MutantRecord => ({
  file,
  line,
  description: `mutant on line ${line}`,
  verdict: { kind: 'timedOut' },
  durationMs: 0,
});

const events = (mutants: MutantRecord[]): Event[] => [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: DEADLINE_AT },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'taste', reason: 'l', source: 'label' },
  ...ran('implement', 1, succeeded, { commit: base }),
  ...ran('brett', 1, succeeded, { commit: first, mutants }),
  ...ran(
    'tasting',
    1,
    { kind: 'failed', retryable: false, reason: 'blocked (findings): the Taster asks for changes' },
    {},
  ),
  ...ran('implement', 2, succeeded, { route: 'findings', from: 'tasting' }),
  ...ran('brett', 2, succeeded, { commit: second, open: true }),
];

const map: MapRead = {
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

/** The diff of a round that deleted `path`, which held two lines. */
const deleted = (path: string): string =>
  [
    `diff --git a/${path} b/${path}`,
    'deleted file mode 100644',
    `--- a/${path}`,
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-export const one = 1;',
    '-export const two = 2;',
    '',
  ].join('\n');

const git: Git = async (_cwd, args) => {
  if (args.includes('diff') && args.includes(first)) {
    return { code: 0, stdout: deleted('src/gone.mjs'), stderr: '' };
  }
  if (args.includes('diff')) return { code: 0, stdout: '', stderr: '' };
  return { code: 128, stdout: '', stderr: `fatal: unexpected git ${args.join(' ')}` };
};

describe('mutated, the summary of a round that deleted a file (ADR 0488)', () => {
  it('names the place of a verdict dropped because its file was deleted, and keeps the verdict of a file it left', async () => {
    const earlier = [record('src/gone.mjs', 2), record('src/left.mjs', 1)];
    const state = fold(events(earlier));
    const wrapped = mutated({
      runner: {
        start: () => ({
          ended: Promise.resolve<AttemptEnd>({
            ending: {
              kind: 'succeeded',
              output: { status: 'done', summary: 'Mutants', mutants: [] },
            },
          }),
          stop: () => {},
        }),
        progress: () => undefined,
      },
      state: () => state,
      mutates: () => true,
      git,
      clone: () => '/clone',
      testMap: async () => map,
      tree: () => async () => {
        throw new Error('no mutant runs here');
      },
      testRun: async () => {
        throw new Error('no test runs here');
      },
      platform: 'linux',
      clock: () => new Date('2026-11-03T12:00:00.000Z'),
    });
    const limits = { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: false };
    const ended = await wrapped.start({ ref: attemptAt('brett', 2), limits }).ended;
    assert.deepStrictEqual(ended.mutants, [{ ...earlier[1], keptFrom: 1 }]);
    assert.deepStrictEqual(ended.ending, {
      kind: 'succeeded',
      output: {
        status: 'done',
        summary:
          'the round deleted lines of code and added none: nothing was tested, and the kept verdicts stand, but the verdict of src/gone.mjs:2 is dropped',
        mutants: [],
      },
    });
  });
});
