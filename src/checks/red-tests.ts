// The red step's test files, read as the red proof reads them, without what a merge of the base
// brought in, for the checks before a brewer's end. None when git or a map cannot say: green is
// still the gate. The rules are docs/design/checks/check-steps.md's.

import { mergedBaseOnLine } from '../engine/base-merge.ts';
import type { Batch, State } from '../engine/fold.ts';
import { foldsCase } from '../platform/paths.ts';
import type { TestMap } from '../schemas/test-map.ts';
import { inClone, isAncestorIn } from '../workspace/clone-git.ts';
import type { Git } from '../workspace/git.ts';
import { spanOf, stepCommits } from './step-commits.ts';
import { effectiveMap, type ReadTestMapAt } from './test-map.ts';
import { readStepOwn } from './tests-guard.ts';
import { guardedFiles } from './tests-unchanged.ts';

export interface RedTestsRead {
  git: Git;
  /** The clone of the batch's repository `repo`, where git reads the commits. */
  clone: string;
  /** The brewer's head, which a merge of the base counts on the line to. */
  head: string;
  testMap: ReadTestMapAt;
  state: State;
  batch: Batch;
  repo: string;
  /** The step the recipe's red proof proves; undefined without one. */
  of: string | undefined;
  platform: NodeJS.Platform;
}

/** The red step's test files in `repo`, as the repository names them. */
export async function redTestFiles(read: RedTestsRead): Promise<string[]> {
  const { batch, of, repo } = read;
  if (of === undefined) return [];
  const rounds = await stepCommits(batch, of, isAncestorIn(read.git, read.clone)).catch(
    () => undefined,
  );
  if (rounds === undefined) return [];
  // Nothing aborts this read, so the signal never fires.
  const diff = await readStepOwn(
    inClone(read.git),
    read.clone,
    read.state,
    { batchId: batch.id, of },
    rounds,
    new AbortController().signal,
  );
  if ('error' in diff) return [];
  // The base's map and the red step's, as the guard keeps them.
  const base =
    (await mergedBaseOnLine(read.state, batch.id, {
      head: read.head,
      isAncestor: isAncestorIn(read.git, read.clone),
    })) ?? batch.starts?.[repo.toLowerCase()]?.commit;
  const maps: (TestMap | undefined)[] = [];
  for (const commit of [base, spanOf(rounds).to]) {
    const map = commit === undefined ? undefined : await read.testMap(repo, commit);
    maps.push(map?.kind === 'map' ? map.map : undefined);
  }
  const [atBase, atStep] = maps;
  const foldCase = foldsCase(read.platform);
  const modules = effectiveMap(atBase, atStep, { atBase: [], deleted: [] }, foldCase);
  return guardedFiles(diff.files, modules, foldCase);
}
