// What git answered the testsUnchanged guard and its test map, recorded once from real repositories
// (test/fixtures/git/tests-guard/, whose README says how), for the guard's tests on git's own diff
// and commit graph without a process (docs/design/testing/integration.md).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { testMaps } from '../../src/checks/test-map.ts';
import { guardTests } from '../../src/checks/tests-guard.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Git } from '../../src/workspace/git.ts';
import { defaultLimits } from './brewing.ts';
import { eventBuilders } from './events.ts';
import { behave, fakeBrewerRunner } from './fake-brewer-runner.ts';
import { gaugeFinishedAt, orderedBatch, startedIn } from './guard-attempts.ts';

const recording = z.object({
  commits: z.record(z.string(), z.string()),
  calls: z.array(
    z.object({
      args: z.array(z.string()),
      code: z.number().nullable(),
      stdout: z.string(),
      stderr: z.string(),
    }),
  ),
});

const clone = join('/work', 'acme.app', 'clone.git');

/**
 * How the guard ends the implement attempt of batch 12-1 that started at `startedAt`, its Gauger
 * having finished at the recording's `gauged` commit, on a git that answers each call with what
 * git answered it in the recording `name`; and the folders a call ran in other than the clone. A call the recording
 * holds no answer for fails as git fails on a bad revision.
 */
export const guardOnRecording = async (
  name: string,
  startedAt: 'gauged' | 'merged',
): Promise<{ ending: AttemptEnd['ending']; outsideClone: string[] }> => {
  const { commits, calls } = recording.parse(
    JSON.parse(
      readFileSync(
        join(import.meta.dirname, '..', 'fixtures', 'git', 'tests-guard', `${name}.json`),
        'utf8',
      ),
    ),
  );
  const folders: string[] = [];
  const git: Git = async (cwd, args) => {
    folders.push(cwd);
    const call = calls.find((each) => each.args.join('\0') === args.join('\0'));
    const at = args.indexOf('--is-ancestor');
    // A commit is in itself, as git answers: the question whether a merged commit is in the tip the
    // ledger recorded for it, which the recordings, made before the guard asked it, do not hold.
    if (call === undefined && at !== -1 && args[at + 1] === args[at + 2]) {
      return { code: 0, stdout: '', stderr: '' };
    }
    if (call === undefined) {
      return {
        code: 128,
        stdout: '',
        stderr: `fatal: no recorded answer to git ${args.join(' ')}\n`,
      };
    }
    return { code: call.code, stdout: call.stdout, stderr: call.stderr };
  };
  const start = commits.start ?? '';
  const gauged = commits.gauged ?? '';
  const ref = { batchId: '12-1', stepId: 'implement', attempt: 1 };
  const events = [
    ...orderedBatch,
    ...startedIn('gauge', join('/work', 'acme.app', 'gauge'), start),
    gaugeFinishedAt(gauged),
    ...startedIn('implement', join('/work', 'acme.app', 'implement'), commits[startedAt] ?? ''),
    // A recording that holds main's commit is a merge of the base: the tip the ledger recorded for
    // it, kept so that the ledger counts no merge commit and the test map is read where the batch
    // started, as in the recording. The recorded merges were clean in the test file, so the file
    // named as unmerged is another one. A merge of the brewer's own branch has no such record.
    ...(commits.main === undefined
      ? []
      : [
          eventBuilders['effect.applied']({
            key: effectKey.encode(baseMergeKey(ref)),
            result: {
              base: commits.main,
              kept: { files: [{ path: 'app.mjs', status: 'both modified' }], more: 0 },
            },
          }),
        ]),
  ];
  const runner = guardTests({
    runner: fakeBrewerRunner({ implement: [behave.succeed()] }),
    state: () => fold(events),
    protects: () => 'gauge',
    git,
    clone: () => clone,
    testMap: testMaps({ git, clone: () => clone, keptIn: () => 'repo', brewery: () => undefined }),
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
  });
  const { ending } = await runner.start({ ref, limits: defaultLimits }).ended;
  return { ending, outsideClone: folders.filter((folder) => folder !== clone) };
};
