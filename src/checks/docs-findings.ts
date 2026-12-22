// Which of a Taster's findings name a file of the base's docs part: those that all name one send
// the round to the docs step. The rules are docs/design/recipes/tasting.md's.

import type { AttemptRef } from '../engine/attempt-key.ts';
import type { BrewerRunner } from '../engine/brewer-runner.ts';
import { confirmedDocs, type DocsPart } from '../engine/docs-step.ts';
import type { State } from '../engine/fold.ts';
import { matchesWithDots } from '../engine/path-globs.ts';
import { comparedPath, foldsCase } from '../platform/paths.ts';
import { type TastingFinding, tastingOf } from '../schemas/out-doc.ts';
import type { ReadTestMapAt } from './test-map.ts';

/**
 * The numbers, from 0 and in order, of the `findings` whose file lies in the decisions folder of
 * `docs` or matches the `paths` of one of its pages. A finding's file, which a model wrote, and the
 * map's paths are compared in one form; a file with a `..` segment may lie anywhere and is none.
 */
export function docsFindings(
  findings: readonly Pick<TastingFinding, 'file'>[],
  docs: DocsPart,
  foldCase = false,
): number[] {
  const folder =
    docs.decisions === undefined ? undefined : `${comparedPath(docs.decisions, foldCase)}/`;
  const globs = docs.pages.flatMap(({ paths }) =>
    paths.map((glob) => comparedPath(glob, foldCase)),
  );
  return findings.flatMap(({ file }, number) => {
    if (file === undefined) return [];
    const path = comparedPath(file, foldCase);
    if (path.split('/').includes('..')) return [];
    const named =
      (folder !== undefined && path.startsWith(folder)) ||
      globs.some((glob) => matchesWithDots(path, glob));
    return named ? [number] : [];
  });
}

export interface DocsPartSources {
  state: () => State;
  /** The one repository a batch's attempts work in, undefined for a batch that reads them all. */
  repository: (batchId: string) => string | undefined;
  mapAt: ReadTestMapAt;
}

/** The docs part the batch of attempt `ref` obeys, none when it has none confirmed. */
export const docsPartReader =
  ({ state, repository, mapAt }: DocsPartSources) =>
  async (ref: AttemptRef): Promise<DocsPart | undefined> => {
    const batch = state().batches.get(ref.batchId);
    if (batch === undefined) return undefined;
    const repo = repository(ref.batchId);
    return repo === undefined ? undefined : confirmedDocs(batch, repo, mapAt);
  };

/**
 * A runner whose Taster's end names, in `ofDocs`, its findings at a file of the docs part: on the
 * ending of one blocked on findings, beside the end of one that succeeded, whose ending is a step
 * outcome.
 */
export function markDocsFindings(options: {
  runner: BrewerRunner;
  docsOf: (ref: AttemptRef) => Promise<DocsPart | undefined>;
  /** Whose file system's case rule the findings' files are compared by. Default this process's. */
  platform?: NodeJS.Platform;
}): BrewerRunner {
  const { runner, docsOf, platform } = options;
  const foldCase = foldsCase(platform);
  return {
    start: (attempt) => {
      const running = runner.start(attempt);
      return {
        stop: () => running.stop(),
        ended: running.ended.then(async (end) => {
          const { ending } = end;
          const findings =
            ending.kind === 'succeeded'
              ? tastingOf(ending.output)?.findings
              : ending.kind === 'blocked' && ending.blockerKind === 'findings'
                ? ending.findings
                : undefined;
          if (findings === undefined || findings.length === 0) return end;
          const docs = await docsOf(attempt.ref);
          if (docs === undefined) return end;
          const ofDocs = docsFindings(findings, docs, foldCase);
          return ending.kind === 'blocked'
            ? { ...end, ending: { ...ending, ofDocs } }
            : { ...end, ofDocs };
        }),
      };
    },
    progress: (ref) => runner.progress(ref),
  };
}
