// The test map against the run: a survey's map against its check, and a map stale by its
// manifests or by a passing run. No model. The rules are docs/design/checks/test-map.md's.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { AttemptRef } from '../engine/attempt-key.ts';
import type { AttemptEnd } from '../engine/brewer-runner.ts';
import type { Batch } from '../engine/fold.ts';
import { isAbsolutePath } from '../formats/coverage-report.ts';
import { foldsCase } from '../platform/paths.ts';
import { realPath } from '../platform/real-path.ts';
import { MOST_STALE_PATHS, type StaleMap, type WorktreeRef } from '../schemas/events.ts';
import { surveyOf } from '../schemas/out-doc.ts';
import type { CheckRunnerOptions } from './check-runner.ts';
import { blocked } from './gravity.ts';
import { coveragePath, type ModuleReports } from './module-reports.ts';
import { cut, testFileOf } from './red-proof.ts';
import { checkedTip } from './step-commits.ts';
import {
  areaOf,
  type EffectiveModule,
  type MapRead,
  moduleFolders,
  reportPaths,
  reportUnder,
  TEST_MAP_PATH,
  touchedPaths,
  worktreeManifests,
} from './test-map.ts';

/**
 * What a check step read of its test map before the run: the map at its tip, and the
 * stale manifests it names without failing for them, with where the map is kept.
 */
export interface Fresh {
  tip?: MapRead;
  stale?: { kept: StaleMap['kept']; named: readonly string[] };
}

/** The most of one stale path a reason or the event keeps. */
const STALE_PATH_LENGTH = 1_000;

/** Up to `MOST_STALE_PATHS` of `named`, with a count of the rest. */
const listOf = (named: readonly string[]): string => {
  const more = named.length - MOST_STALE_PATHS;
  return `${named.slice(0, MOST_STALE_PATHS).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

/** `end` with the test map of `repo` recorded stale by `named`, when it names any. */
export const withStale = (
  end: AttemptEnd,
  repo: string,
  kept: StaleMap['kept'],
  named: readonly string[],
): AttemptEnd =>
  named.length === 0
    ? end
    : {
        ...end,
        staleMap: {
          repo,
          kept,
          paths: named.slice(0, MOST_STALE_PATHS).map((path) => path.slice(0, STALE_PATH_LENGTH)),
          more: Math.max(0, named.length - MOST_STALE_PATHS),
        },
      };

/** Whether the latest survey of step `of` found the map fresh, or kept by the Brewery. */
export const surveyNeedsNoRun = (batch: Batch, of: string): boolean => {
  const outputs = [...(batch.steps.get(of)?.attempts.values() ?? [])].flatMap((attempt) =>
    attempt.phase === 'finished' && attempt.outcome.kind === 'succeeded'
      ? [attempt.outcome.output]
      : [],
  );
  const map = surveyOf(outputs.at(-1))?.map;
  return map === 'fresh' || map === 'brewery';
};

/** Whether `proposed` differs from `before` in its docs part only, which no test run judges. */
export const onlyDocsChanged = (before: MapRead, proposed: MapRead): boolean => {
  if (before.kind !== 'map' || proposed.kind !== 'map') return false;
  const { docs: _was, ...was } = before.map;
  const { docs: _is, ...is } = proposed.map;
  return isDeepStrictEqual(was, is);
};

/**
 * A survey's check's `end`: a run that disagrees with the proposed map fails back to the survey
 * while its route has rounds, then sticks the batch naming what disagreed, which route exhaustion
 * alone would not say.
 */
export const agreed = (
  batch: Batch,
  ref: AttemptRef,
  worktree: WorktreeRef,
  survey: { of: string; maxRounds: number },
  end: AttemptEnd,
): AttemptEnd => {
  const { ending } = end;
  const why =
    ending.kind === 'failed' && !ending.retryable
      ? ending.reason
      : ending.kind === 'succeeded' && end.staleMap !== undefined
        ? `${end.staleMap.paths.join(', ')}${end.staleMap.more > 0 ? ` and ${end.staleMap.more} more` : ''}`
        : undefined;
  if (why === undefined) return end;
  const { staleMap: _named, ...rest } = end;
  const back = [...(batch.steps.get(survey.of)?.attempts.values() ?? [])].filter(
    (attempt) => attempt.route?.from === ref.stepId && attempt.route.why === 'failed',
  ).length;
  const { repo } = worktree;
  if (back < survey.maxRounds) {
    const reason = `the test map the survey proposed disagrees with a run of ${repo}: ${why}`;
    return { ...rest, ending: { kind: 'failed', retryable: false, reason } };
  }
  const summary = `no test map the survey proposed agrees with a run of ${repo}: ${why}`;
  return { ...rest, ending: blocked('environment', summary).ending };
};

/** What the stale map reads of a check step: its manifests before the run, and the run's reports. */
export interface StaleMapReads {
  manifests: (
    worktree: WorktreeRef,
    signal: AbortSignal,
    baseOnce: BaseOnce,
  ) => Promise<{ end: AttemptEnd } | Fresh>;
  staleByRun: (worktree: WorktreeRef, modules: readonly EffectiveModule[]) => string[];
}

/** Where the batch's change starts, asked of git once however many readers want it. */
export type BaseOnce = () => Promise<string | undefined>;

/** What the stale map uses of the check runner. */
export interface StaleMapOptions
  extends Pick<CheckRunnerOptions, 'git' | 'clone' | 'testMap' | 'testReport'> {
  platform: NodeJS.Platform;
  testReportsOf: ModuleReports;
}

export function createStaleMap(options: StaleMapOptions): StaleMapReads {
  const { git, clone, platform, testReportsOf } = options;

  /**
   * The test map at the step's tip against its manifests: a map the batch's change left stale fails
   * the step, so its brewer updates it; one the batch cannot change or did not stale is only named.
   */
  const manifests = async (
    worktree: WorktreeRef,
    signal: AbortSignal,
    baseOnce: BaseOnce,
  ): Promise<{ end: AttemptEnd } | Fresh> => {
    const { testMap } = options;
    if (testMap === undefined) return {};
    const { repo } = worktree;
    // At the attempt's branch, which holds the base merge, as the manifests on disk do.
    const tip = await testMap.at(repo, checkedTip(worktree), signal);
    if (tip.kind !== 'map') return { tip };
    const found = await (testMap.manifests?.(worktree.path, tip.map, signal) ??
      worktreeManifests(git, clone)(worktree, tip.map, signal));
    if (found.kind === 'fresh') return { tip };
    if (found.kind === 'unread') {
      const why = `the manifests of the test map of ${repo} cannot be listed: ${found.reason}`;
      return { end: blocked('environment', why) };
    }
    const named = [
      ...found.added.map((path) => `${path} (added)`),
      ...found.removed.map((path) => `${path} (removed)`),
    ];
    const kept = testMap.keptIn?.(repo) ?? 'repo';
    const base = await baseOnce();
    if (kept === 'repo' && base !== undefined) {
      const touched = testMap.touched ?? touchedPaths(git, clone);
      const paths = [TEST_MAP_PATH, ...tip.map.derivedFrom.globs];
      const changed = await touched(repo, base, checkedTip(worktree), paths, signal);
      if ('unread' in changed) {
        const why = `the files the change of ${repo} touched cannot be read: ${changed.unread}`;
        return { end: blocked('environment', why) };
      }
      if (changed.paths.length > 0) {
        const reason = [
          `the test map of ${repo} is stale: its derivedFrom.globs match ${listOf(named)};`,
          `update ${TEST_MAP_PATH} in this change`,
        ].join(' ');
        return { end: { ending: { kind: 'failed', retryable: false, reason } } };
      }
    }
    return { tip, stale: { kept, named } };
  };

  /**
   * Where a passing run disagrees with the effective map. A module only the batch adds was looked
   * for already, by the unreached rule.
   */
  const staleByRun = (worktree: WorktreeRef, modules: readonly EffectiveModule[]): string[] => {
    const find = options.testMap?.reports ?? reportPaths;
    const holds = (pattern: string) => {
      const found = find(pattern, worktree.path);
      // A pattern that cannot be looked for says nothing of the run.
      return 'refused' in found || found.paths.length > 0;
    };
    const named = modules
      .filter(({ module, added }) => !added && !holds(module.testReport.path))
      .map(({ module }) => `${module.testReport.path} (no report of module "${module.name}")`);
    named.push(...testsOutside(worktree, modules));
    const written = options.testReport(worktree.repo)?.path;
    if (written === undefined) return named;
    const patterns = modules.flatMap(({ module }) => [
      module.testReport.path,
      ...coveragePath(module),
    ]);
    if (patterns.some((pattern) => reportUnder(written, pattern))) return named;
    const found = find(written, worktree.path);
    if ('paths' in found && found.paths.length > 0) {
      named.push(`${written} (a report outside the map)`);
    }
    return named;
  };

  /**
   * The files where the modules' reports place a test outside every module's areas, each named by
   * its first test. A relative location is also read from a folder of its module's globs, where a
   * runner such as pytest writes from.
   */
  const testsOutside = (worktree: WorktreeRef, modules: readonly EffectiveModule[]): string[] => {
    const exists = options.testMap?.exists ?? existsSync;
    const real = (options.testMap?.realPath ?? realPath)(worktree.path);
    const roots = real === worktree.path ? [worktree.path] : [worktree.path, real];
    const foldCase = foldsCase(platform);
    const outside = new Map<string, string>();
    for (const { module } of modules) {
      // A TRX report's tests are left unread, as at the green check.
      if (module.testReport.format === 'trx') continue;
      const wrote = testReportsOf(module, worktree);
      if (!('reports' in wrote)) continue;
      const folders = ['', ...moduleFolders(module).map((folder) => `${folder}/`)];
      for (const test of wrote.reports.flatMap(({ tests }) => tests)) {
        const file = testFileOf(test, roots);
        if (!test.leaf || file === undefined) continue;
        const path = isAbsolutePath(test.location?.file ?? '')
          ? file
          : folders
              .map((folder) => `${folder}${file}`)
              .find((each) => exists(join(worktree.path, each)));
        if (path === undefined) continue;
        const key = foldCase ? path.toLowerCase() : path;
        if (outside.has(key) || areaOf(modules, path, foldCase) !== undefined) continue;
        outside.set(key, `test ${cut(test.name)} at ${path} outside the map`);
      }
    }
    return [...outside.values()];
  };

  return { manifests, staleByRun };
}
