// The tests the Gauger named against a run narrowed to the change since an earlier green: the
// earlier record stands for the names in files the run did not run. No model. The rules are
// docs/design/checks/red-proof.md's.

import type { AttemptEnd } from '../engine/brewer-runner.ts';
import type { Batch } from '../engine/fold.ts';
import { unreportedOf } from '../engine/named-tests.ts';
import { askedOf } from '../engine/shelf.ts';
import { foldsCase } from '../platform/paths.ts';
import { realPath } from '../platform/real-path.ts';
import { isAncestorIn } from '../workspace/clone-git.ts';
import type { CheckRunnerOptions, TreeIn } from './check-runner.ts';
import { namedOfPassing } from './failing-names.ts';
import { keptName } from './gravity.ts';
import type { ModuleReports, StepMaps } from './module-reports.ts';
import { namedInFiles, unreportedNames, unreportedRecord } from './named-tests.ts';
import { type MappedReport, testFileOf } from './red-proof.ts';
import { readRounds, stepCommits } from './step-commits.ts';

/** The comparison of a narrowed run: `end`, or `end` with the batch's record of the tests not proven. */
export type NamesSince = (
  batch: Batch,
  end: AttemptEnd,
  worktree: TreeIn,
  maps: StepMaps,
  signal: AbortSignal,
) => Promise<AttemptEnd>;

/** What the comparison uses of the check runner. */
export interface NamesSinceOptions
  extends Pick<CheckRunnerOptions, 'checks' | 'git' | 'clone' | 'testMap'>,
    Partial<Pick<CheckRunnerOptions, 'state' | 'repositories'>> {
  platform: NodeJS.Platform;
  testReportsOf: ModuleReports;
}

export function createNamesSince(options: NamesSinceOptions): NamesSince {
  const { checks, git, clone, platform, testReportsOf } = options;

  /** Anything unread leaves the earlier record standing whole. */
  return async (batch, end, worktree, maps, signal) => {
    const asked = askedOf(options.state?.(), batch.id, options.repositories);
    const found = namedOfPassing(checks, batch, end, maps, asked);
    const commits =
      found === undefined
        ? undefined
        : await stepCommits(
            batch,
            found.proven,
            isAncestorIn(git, clone(worktree.repo), signal),
          ).catch(() => undefined);
    if (found === undefined || commits === undefined) return end;
    const read: MappedReport[] = [];
    for (const { module } of found.modules) {
      if (module.testReport.format === 'trx') return end;
      const wrote = testReportsOf(module, worktree);
      if (!('reports' in wrote)) return end;
      // A module the run left unrun wrote none.
      read.push(...wrote.reports);
    }
    const foldCase = foldsCase(platform);
    const roots = [worktree.path, (options.testMap?.realPath ?? realPath)(worktree.path)];
    const ran = new Set(
      read.flatMap(({ tests }) =>
        tests.flatMap((test) => {
          const file = testFileOf(test, roots);
          return file === undefined ? [] : [foldCase ? file.toLowerCase() : file];
        }),
      ),
    );
    const diff = await readRounds(git, clone(worktree.repo), commits, { signal });
    if ('error' in diff) return end;
    const compared = namedInFiles(found.named, diff.files, ran, foldCase);
    const missing = unreportedNames({ tests: compared, regressionTests: [] }, read);
    if (compared.length === 0 || missing === undefined) return end;
    // A record keeps a name as keptName writes it.
    const settled = new Set(compared.map((name) => keptName(name)));
    const earlier = unreportedOf(batch, batch.recipe?.name)?.unreported.tests ?? [];
    return {
      ...end,
      unreported: unreportedRecord([...earlier.filter((name) => !settled.has(name)), ...missing]),
    };
  };
}
