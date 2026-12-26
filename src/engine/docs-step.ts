// The documentation step's skip, decided before its session: no confirmed docs part, or no changed
// path that a page of it describes. The rules are docs/design/checks/test-map.md's.

import { changeStart } from '../brewers/attempt-rounds.ts';
import { LIST_MS } from '../checks/survey.ts';
import { breweryMapPath, type ReadTestMapAt } from '../checks/test-map.ts';
import type { Docs } from '../schemas/test-map.ts';
import { isAncestorIn } from '../workspace/clone-git.ts';
import { type Git, rereadingGit } from '../workspace/git.ts';
import type { AttemptRef } from './attempt-key.ts';
import { mergedBaseOnLine } from './base-merge.ts';
import { type Batch, roundRouteOf, type State, type Step } from './fold.ts';
import { findingsSince } from './lens-rounds.ts';
import { matchesWithDots } from './path-globs.ts';
import { inCurrentRun, taskTreeStart } from './task-tree.ts';

export type { Docs };

/** A docs part that says where the documentation is. */
export type DocsPart = Exclude<Docs, 'none'>;

type DocsSkipWhen = 'no docs part' | 'no doc describes the change';

export interface DocsSkip {
  when: DocsSkipWhen;
  /** What the status comment says beside `when`: what a person does about it. */
  note?: string;
}

/** Each page of `docs` whose `describes` matches a path of `changed`, with those paths. */
export const describedPages = (changed: readonly string[], docs: DocsPart) =>
  docs.pages.flatMap((page) => {
    const matched = changed.filter((path) =>
      page.describes.some((glob) => matchesWithDots(path, glob)),
    );
    return matched.length === 0 ? [] : [{ page, matched }];
  });

/** Why the documentation step ends with no session, or undefined when it runs. */
export const docsSkip = (
  changed: readonly string[],
  docs: Docs | undefined,
): DocsSkipWhen | undefined => {
  if (docs === undefined || docs === 'none') return 'no docs part';
  return describedPages(changed, docs).length === 0 ? 'no doc describes the change' : undefined;
};

/**
 * The docs part a batch's documentation step obeys: that of the test map where the batch started,
 * so a part the batch adds or widens takes effect once a person merged it. A claimed pull
 * request's batch starts at a stranger's head, where no map is confirmed. A part that says
 * `"none"` is none.
 */
export const confirmedDocs = async (
  batch: Batch,
  repo: string,
  mapAt: ReadTestMapAt,
  signal?: AbortSignal,
): Promise<DocsPart | undefined> => {
  const start = changeStart(batch, repo);
  if (start === undefined || batch.claimedPullRequest !== undefined) return undefined;
  const read = await mapAt(repo, start, signal);
  return read.kind === 'map' && read.map.docs !== 'none' ? read.map.docs : undefined;
};

export interface DocsSkipSources {
  state: () => State;
  /** Whether attempt `ref` is the documentation step's: its brewer has the docsOnly guard. */
  docsStep: (ref: AttemptRef) => boolean;
  /** The repository a batch's attempts work in. */
  repository: (batchId: string) => string;
  /** Where a repository's map is kept: in it, or in the Brewery. */
  keptIn: (repo: string) => 'repo' | 'brewery';
  mapAt: ReadTestMapAt;
  git: Git;
  /** The clone a repository's attempt worktrees are added to, where git reads the commits. */
  clone: (repo: string) => string;
}

/** What the note says of a docs part that is not confirmed: why, and what a person does about it. */
const noDocsNote = async (
  batch: Batch,
  repo: string,
  start: string,
  { keptIn, mapAt }: Pick<DocsSkipSources, 'keptIn' | 'mapAt'>,
): Promise<string> => {
  if (batch.claimedPullRequest !== undefined) {
    return "the batch claimed a pull request, so no docs part is confirmed at its author's head";
  }
  const breweryMap =
    keptIn(repo) === 'brewery' ? `the Brewery's ${breweryMapPath(repo)}` : undefined;
  if ((await mapAt(repo, start)).kind === 'unreadable') {
    return `${breweryMap ?? 'the test map'} cannot be read where the batch started: a person fixes it`;
  }
  return breweryMap === undefined
    ? 'the test map where the batch started names none: a "docs" part the survey proposes takes effect once a person merged it'
    : `add or change "docs" in ${breweryMap}`;
};

/** The tip the latest run of the step in the current run of the batch succeeded at. */
const documentedUpTo = (batch: Batch, stepId: string, step: Step): string | undefined =>
  [...step.attempts.values()]
    .flatMap((attempt) =>
      attempt.phase === 'finished' &&
      attempt.outcome.kind === 'succeeded' &&
      attempt.tip !== undefined &&
      inCurrentRun(batch, stepId, attempt.attempt)
        ? [attempt.tip]
        : [],
    )
    .at(-1);

/** How the scheduled attempt `ref` is skipped, or undefined when it starts as any other. */
export const createDocsSkip =
  (sources: DocsSkipSources) =>
  async (ref: AttemptRef): Promise<DocsSkip | undefined> => {
    if (!sources.docsStep(ref)) return undefined;
    const state = sources.state();
    const batch = state.batches.get(ref.batchId);
    const step = batch?.steps.get(ref.stepId);
    if (batch === undefined || step === undefined) return undefined;
    // A prove attempt runs its source's work again, in the source's repository: its batch may name none.
    if (step.attempts.get(ref.attempt)?.proof !== undefined) return undefined;
    // A round a route sent back has findings to answer.
    if (roundRouteOf(step, ref.attempt) !== undefined) return undefined;
    // So have the findings about docs that a code round left to this step.
    const left = findingsSince(batch, ref.stepId, step, ref.attempt);
    if (left.named && left.froms.length > 0) return undefined;
    const repo = sources.repository(ref.batchId);
    const start = changeStart(batch, repo);
    // No attempt ran in the repository yet, so nothing says where the change starts.
    if (start === undefined) return undefined;
    const docs = await confirmedDocs(batch, repo, sources.mapAt);
    if (docs === undefined) {
      return { when: 'no docs part', note: await noDocsNote(batch, repo, start, sources) };
    }
    const cwd = sources.clone(repo);
    // With no commit since the batch started, the task tree is the base, and nothing changed.
    const head = taskTreeStart(batch, { repo, base: start });
    const mergedUpTo = (line: string): Promise<string | undefined> =>
      mergedBaseOnLine(state, batch.id, {
        head: line,
        isAncestor: isAncestorIn(sources.git, cwd),
      });
    const changedSince = async (from: string): Promise<string[]> => {
      const listed = await rereadingGit(sources.git)(
        cwd,
        ['diff', '--name-only', '-z', '--no-renames', from, head],
        { timeoutMs: LIST_MS },
      );
      if (listed.code !== 0) {
        const why = listed.stderr.trim() || `git exited with ${listed.code ?? 'no code'}`;
        throw new Error(`the files the documentation step's change touched cannot be read: ${why}`);
      }
      return listed.stdout.split('\0').filter((path) => path !== '');
    };
    const documented = documentedUpTo(batch, ref.stepId, step);
    const merged = await mergedUpTo(head);
    let changed = await changedSince(documented ?? merged ?? start);
    // A merge of the base since the last docs run brought in files that are not the batch's: those
    // differ from that run, but not from the merged base.
    if (
      documented !== undefined &&
      merged !== undefined &&
      merged !== (await mergedUpTo(documented))
    ) {
      const own = new Set(await changedSince(merged));
      changed = changed.filter((path) => own.has(path));
    }
    const when = docsSkip(changed, docs);
    return when === undefined ? undefined : { when };
  };
