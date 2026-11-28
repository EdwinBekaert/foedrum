// Brett's mutants run around the brewer runner (ADR 0017, ADR 0040, ADR 0313): once a Brett
// attempt's session succeeded, the engine checks each mutant against the batch's change, runs the
// test check once in a scratch tree of the attempt's commit as the baseline, and once per valid
// mutant in a fresh scratch tree with the mutant's edit, and records each mutant's verdict on the
// attempt's end. The attempt succeeds whatever the verdicts, unless its step blocks: then a
// survivor blocks it by findings (ADR 0319). On Node the baseline also records which test files
// reach each line, and a mutant runs only those, and none when none does (ADR 0431). After a
// Taster's round only the lines the round changed are tested, and the other lines keep the verdicts
// of the Brett attempt before (ADR 0441).

import { join } from 'node:path';
import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import { mergedBaseOnLine } from '../engine/base-merge.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../engine/brewer-runner.ts';
import type { State } from '../engine/fold.ts';
import { judgedMutant, type MutantRound, mutantRoundBefore } from '../engine/mutant-rounds.ts';
import type { AttemptProgress } from '../engine/supervisor.ts';
import { survivorFinding, survivorsOf, survivorText } from '../engine/survivors.ts';
import type { DiffFile } from '../formats/unified-diff.ts';
import { readOutDocFile } from '../platform/bounded-read.ts';
import { lastLine, messageOf } from '../platform/errors.ts';
import { foldsCase } from '../platform/paths.ts';
import { MAX_MUTANT_TEXT, type MutantRecord, type MutantVerdict } from '../schemas/events.ts';
import { type MutantEdit, mutantsOf } from '../schemas/out-doc.ts';
import { isAncestorIn } from '../workspace/clone-git.ts';
import type { Git } from '../workspace/git.ts';
import type { CommitTree, TreeEdit } from '../workspace/merge-tree-git.ts';
import type { TestRun, TestRunEnd, TestScope, TreeIn } from './check-runner.ts';
import { keptName } from './gravity.ts';
import { reachOf } from './mutant-reach.ts';
import { judgeRun } from './mutant-verdict.ts';
import { type ChangedFile, editFile, isPlainPath, mutantCheck } from './mutants.ts';
import { readDiff } from './step-commits.ts';
import { areaOf, type EffectiveModule, effectiveMap, type ReadTestMapAt } from './test-map.ts';

export interface MutantRunOptions {
  runner: BrewerRunner;
  /** The folded state: the driver's, which has recorded the attempt's start and worktree. */
  state: () => State;
  /** Whether attempt `ref`'s brewer writes the out doc schema `mutants` (ADR 0311). */
  mutates: (ref: AttemptRef) => boolean;
  git: Git;
  /** The clone a repository's attempt worktrees are added to, where git reads the change. */
  clone: (repo: string) => string;
  /** A repository's test map by commit (ADR 0274). */
  testMap: ReadTestMapAt;
  /** A scratch worktree of a commit of a repository (ADR 0313). */
  tree: (repo: string) => CommitTree;
  /** The test check run in a scratch tree (ADR 0313). */
  testRun: TestRun;
  /** Whose file system's case rule the map's globs are matched by. Default this process's. */
  platform?: NodeJS.Platform;
  /** Default the system clock. */
  clock?: () => Date;
}

/** How long before the step's deadline the last run must end, so the attempt ends in time. */
const DEADLINE_MARGIN_MS = 60_000;

/** A mutant's run may take this many times the baseline's, and never less than `LEAST_RUN_MS`. */
const RUN_FACTOR = 3;
const LEAST_RUN_MS = 60_000;

/** As much of a changed file as a diff may hold, and how long git may take to read it. */
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const READ_MS = 10_000;

const notJudged = (why: string): MutantVerdict => ({
  kind: 'notJudged',
  why: keptName(why, MAX_MUTANT_TEXT),
});

/**
 * A mutant as the event keeps it: its texts on one line, cut, a secret left out, and a survivor's
 * edit with it, which the pull request shows (ADR 0319).
 */
const recordOf = (
  mutant: MutantEdit,
  line: number,
  verdict: MutantVerdict,
  durationMs = 0,
): MutantRecord => ({
  file: keptName(mutant.file, MAX_MUTANT_TEXT),
  line,
  description: keptName(mutant.description, MAX_MUTANT_TEXT),
  ...(verdict.kind === 'survived'
    ? {
        original: keptName(mutant.original, MAX_MUTANT_TEXT),
        replacement: keptName(mutant.replacement, MAX_MUTANT_TEXT),
      }
    : {}),
  verdict,
  durationMs,
});

/**
 * `end` of a blocking step's attempt that succeeded (ADR 0319): blocked by findings when a mutant survived, each
 * survivor a finding its findings route sends back to the fix step, as a blocking Taster's are
 * (ADR 0161, ADR 0264); else as it was.
 */
const blockedBySurvivors = (end: AttemptEnd): AttemptEnd => {
  const survivors = survivorsOf(end.mutants);
  if (survivors.length === 0) return end;
  const which = survivors.map((survivor) => survivorText(survivor)).join('; ');
  const summary = `the tests let ${survivors.length === 1 ? 'a mutant' : `${survivors.length} mutants`} survive: ${which}`;
  const findings = survivors.map(survivorFinding);
  return { ...end, ending: { kind: 'blocked', blockerKind: 'findings', summary, findings } };
};

/** Why git failed: its last line on stderr, or how it ended. */
const gitFailed = (stderr: string, code: number | null): string =>
  lastLine(stderr) ?? `git exited with ${code ?? 'no code'}`;

/**
 * The line of the new text that line `line` of the old text is, or undefined when the round removed
 * it (ADR 0441). The lines the round did not add are the old lines it left, in their order: each is
 * matched, by its trimmed text, to the next old line of that text, so a line the round deleted does
 * not take the place of an identical one elsewhere.
 */
const lineNow = (
  line: number,
  oldText: string,
  newText: string,
  added: ReadonlySet<number>,
): number | undefined => {
  const old = oldText.split('\n').map((each) => each.trim());
  let from = 0;
  for (const [index, each] of newText.split('\n').entries()) {
    if (added.has(index + 1)) continue;
    const at = old.indexOf(each.trim(), from);
    if (at === -1) continue;
    if (at + 1 === line) return index + 1;
    from = at + 1;
  }
  return undefined;
};

/** What a mutant's change is checked against: the effective map's modules and the changed files. */
interface Change {
  modules: EffectiveModule[];
  files: readonly DiffFile[];
  /** Each mutant's file at the commit, or why git could not read it. */
  contents: Map<string, { content: string } | { error: string }>;
}

export function mutated(options: MutantRunOptions): BrewerRunner {
  const { runner, state, mutates, git, clone, testMap, tree, testRun } = options;
  const { clock = () => new Date() } = options;
  const foldCase = foldsCase(options.platform);
  // The attempts whose mutants it runs: the engine's own work, live as long as it lasts, so their
  // leases hold and no test run reads as a stalled brewer (ADR 0027).
  const judging = new Set<string>();

  /** `file` at `commit` in the clone of `repo`, or why git could not read it. */
  const blobAt = async (
    repo: string,
    commit: string,
    file: string,
    signal: AbortSignal,
  ): Promise<{ content: string } | { error: string }> => {
    const options = { maxOutputBytes: MAX_FILE_BYTES, timeoutMs: READ_MS, signal };
    const read = await git(clone(repo), ['cat-file', 'blob', `${commit}:${file}`], options);
    return read.code === 0
      ? { content: read.stdout }
      : { error: gitFailed(read.stderr, read.code) };
  };

  /**
   * The change in `repo` to `commit`, or why it cannot be read: the batch's, from where it started,
   * or a later round's, from `since`, the commit the round before tested (ADR 0441).
   */
  const changeOf = async (
    batchId: string,
    repo: string,
    commit: string,
    mutants: readonly MutantEdit[],
    signal: AbortSignal,
    since?: string,
  ): Promise<Change | { why: string }> => {
    const batch = state().batches.get(batchId);
    // Where the batch's change starts: the base it merged on the line to the commit, else its start
    // (ADR 0164, ADR 0452).
    const base =
      since ??
      (await mergedBaseOnLine(state(), batchId, {
        head: commit,
        isAncestor: isAncestorIn(git, clone(repo), signal),
      })) ??
      batch?.starts?.[repo.toLowerCase()]?.commit;
    if (base === undefined) return { why: `the batch has no start in ${repo}` };
    const cwd = clone(repo);
    const diff = await readDiff(git, cwd, { from: base, to: commit }, { signal });
    const of = since === undefined ? 'the batch' : 'the round';
    if ('error' in diff) return { why: `the change of ${of} cannot be read: ${diff.error}` };
    const [before, after] = [
      await testMap(repo, base, signal),
      await testMap(repo, commit, signal),
    ];
    // Named by where, never by its commit: the event's secret filter leaves a hash out.
    for (const [read, at] of [
      [before, since === undefined ? 'where the batch started' : 'where the round before tested'],
      [after, "at the attempt's commit"],
    ] as const) {
      if (read.kind === 'unreadable') {
        return { why: `the test map of ${repo} ${at} cannot be read: ${read.reason}` };
      }
    }
    if (after.kind !== 'map' && before.kind !== 'map') return { why: `${repo} has no test map` };
    const modules = effectiveMap(
      before.kind === 'map' ? before.map : undefined,
      after.kind === 'map' ? after.map : undefined,
      { atBase: [], deleted: [] },
      foldCase,
    );
    // Only the files a mutant names that the change added a line to are read, by their path at
    // the commit: a name that is no plain path is the mutant check's to refuse.
    const contents = new Map<string, { content: string } | { error: string }>();
    for (const { file } of mutants) {
      if (contents.has(file) || !isPlainPath(file)) continue;
      const changed = diff.files.some(
        ({ newPath, addedAt = [] }) => newPath === file && addedAt.length > 0,
      );
      if (!changed) continue;
      contents.set(file, await blobAt(repo, commit, file, signal));
    }
    return { modules, files: diff.files, contents };
  };

  /**
   * The verdicts of the round before that a later round keeps (ADR 0441): each of a file the round
   * left, or of a line of a file it changed whose text the round did not change, found by its
   * text, on the line it is on now, with the round that decided it. Or why git could not read a
   * file the round changed.
   */
  const keptOf = async (
    round: MutantRound,
    change: Change,
    commit: string,
    signal: AbortSignal,
  ): Promise<MutantRecord[] | { why: string }> => {
    const kept: MutantRecord[] = [];
    for (const record of round.mutants) {
      // Only a verdict that judged the mutant is one a line keeps.
      if (!judgedMutant(record.verdict)) continue;
      const keptFrom = record.keptFrom ?? round.attempt;
      const touched = change.files.find(
        ({ newPath, oldPath }) => newPath === record.file || oldPath === record.file,
      );
      // Its run was the round before's, whose receipt has its time: this attempt ran none (ADR 0436).
      if (touched === undefined) {
        kept.push({ ...record, keptFrom, durationMs: 0 });
        continue;
      }
      // A file the round deleted or moved holds no line of it.
      if (touched.newPath !== record.file) continue;
      const old = await blobAt(round.repo, round.commit, record.file, signal);
      // Named by where, never by its commit: the event's secret filter leaves a hash out.
      if ('error' in old) {
        return { why: `${record.file} cannot be read where the round before tested` };
      }
      const now = await blobAt(round.repo, commit, record.file, signal);
      if ('error' in now) return { why: `${record.file} cannot be read at the attempt's commit` };
      const line = lineNow(record.line, old.content, now.content, new Set(touched.addedAt));
      if (line !== undefined) kept.push({ ...record, line, keptFrom, durationMs: 0 });
    }
    return kept;
  };

  /**
   * `end` with each mutant's verdict, or as it was for an attempt that runs none; each mutant judged
   * goes into `records` as it is, and each run's time into `ranFor` by its mutant's place as soon as
   * the run ends, so a throw keeps what ran.
   */
  const judge = async (
    { ref, limits }: AttemptStart,
    end: AttemptEnd,
    signal: AbortSignal,
    records: MutantRecord[],
    ranFor: number[],
  ): Promise<AttemptEnd> => {
    if (end.ending.kind !== 'succeeded' || !mutates(ref)) return end;
    // An out doc whose mutants cannot be read proposes none, as an empty list does.
    const proposed = mutantsOf(end.ending.output) ?? [];
    // After a Taster's round only the lines the round changed are tested, and the other lines keep
    // the verdicts of the round before (ADR 0441).
    const round = mutantRoundBefore(state(), ref);
    if (proposed.length === 0 && round === undefined) return end;
    const attempt = state()
      .batches.get(ref.batchId)
      ?.steps.get(ref.stepId)
      ?.attempts.get(ref.attempt);
    // A Brewery order's read-only attempt has checkouts, and no worktree to run (ADR 0301).
    const worktree = attempt?.phase === 'started' ? attempt.worktree : undefined;
    if (attempt === undefined || worktree === undefined) return end;
    const { repo, commit } = worktree;
    const lastEnd = Date.parse(attempt.deadlineAt) - DEADLINE_MARGIN_MS;
    judging.add(attemptKey.encode(ref));
    const ended = (verdicts: readonly MutantRecord[]): AttemptEnd => {
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      const judged = { ...end, mutants: verdicts };
      return limits.blocking === true ? blockedBySurvivors(judged) : judged;
    };

    const change = await changeOf(ref.batchId, repo, commit, proposed, signal, round?.commit);
    const noneJudged = (why: string) =>
      ended(proposed.map((mutant) => recordOf(mutant, mutant.line, notJudged(why))));
    if ('why' in change) return noneJudged(change.why);
    const kept = round === undefined ? [] : await keptOf(round, change, commit, signal);
    if ('why' in kept) return noneJudged(kept.why);
    // Each mutant checked against the change (ADR 0311): valid ones run, in Brett's order.
    const target = {
      inCode: (path: string) => areaOf(change.modules, path, foldCase)?.area === 'code',
      changed: (path: string): ChangedFile | undefined => {
        const read = change.contents.get(path);
        const file = change.files.find(({ newPath }) => newPath === path);
        if (read === undefined || !('content' in read) || file === undefined) return undefined;
        return { content: read.content, added: new Set(file.addedAt ?? []) };
      },
    };
    const checked = proposed.map((mutant) => {
      const read = change.contents.get(mutant.file);
      // A file git could not read is neither changed nor unchanged: its mutant is not judged.
      if (read !== undefined && 'error' in read) {
        return { mutant, unread: `${mutant.file} cannot be read: ${read.error}` };
      }
      return { mutant, verdict: mutantCheck(mutant, target) };
    });
    // The text of each file a mutant names, which the baseline's coverage offsets are read against:
    // as the commit holds it, and as the baseline's tree holds it once that is made, whose line
    // endings may be the platform's (ADR 0431).
    const sources = new Map(
      [...change.contents].flatMap(([file, read]) =>
        'content' in read ? [[file, read.content]] : [],
      ),
    );
    const at = (path: string): TreeIn => ({ repo, path });
    const scratch = tree(repo);

    /**
     * A run of the tests in a fresh scratch tree, the mutant's edit in it when one is given, and
     * what it is asked for besides the whole test check (ADR 0431).
     */
    const runIn = async (
      until: number,
      edit?: TreeEdit,
      scope?: TestScope,
    ): Promise<TestRunEnd> => {
      const deadline = new Date(until).toISOString();
      try {
        return await scratch(
          commit,
          (path) => {
            if (scope?.coverage === true) {
              for (const file of sources.keys()) {
                const read = readOutDocFile(join(path, file), MAX_FILE_BYTES, path);
                if (read.kind === 'text') sources.set(file, read.text);
              }
            }
            return testRun(at(path), change.modules, deadline, signal, scope);
          },
          edit === undefined ? { signal } : { signal, edit },
        );
      } catch (error) {
        return { kind: 'unrun', why: `its test run failed: ${messageOf(error)}` };
      }
    };

    const valid = checked.flatMap((each) =>
      'verdict' in each && each.verdict.ok ? [each.verdict] : [],
    );
    let baseline: TestRunEnd | undefined;
    let budget = LEAST_RUN_MS;
    if (valid.length > 0 && clock().getTime() < lastEnd) {
      const started = clock().getTime();
      baseline = await runIn(lastEnd, undefined, { coverage: true });
      budget = Math.max(LEAST_RUN_MS, RUN_FACTOR * (clock().getTime() - started));
    }
    for (const each of checked) {
      const { mutant } = each;
      if (signal.aborted) break;
      if ('unread' in each) {
        records.push(recordOf(mutant, mutant.line, notJudged(each.unread)));
        continue;
      }
      const { verdict } = each;
      if (!verdict.ok) {
        const reason = keptName(verdict.reason, MAX_MUTANT_TEXT);
        records.push(recordOf(mutant, mutant.line, { kind: 'invalid', reason }));
        continue;
      }
      // Its place among the mutants, one record each: its run's time goes there, none for a mutant
      // never run (ADR 0436).
      const place = records.length;
      const record = (judged: MutantVerdict) =>
        records.push(recordOf(mutant, verdict.line, judged, ranFor[place]));
      if (baseline === undefined) {
        record(notJudged("the step's deadline came before the baseline could run"));
        continue;
      }
      if (baseline.kind === 'unrun') {
        record(notJudged(`the baseline did not run: ${baseline.why}`));
        continue;
      }
      if (baseline.reading.result !== 'exited') {
        record(notJudged(`the baseline's test check ended ${baseline.reading.result}`));
        continue;
      }
      const now = clock().getTime();
      if (now >= lastEnd) {
        record(notJudged("the step's deadline came before it could run"));
        continue;
      }
      const until = Math.min(lastEnd, now + budget);
      // The line edit on the file as git checked it out, so its line endings and encoding stay
      // those of the baseline's tree.
      const rewrite = (checkedOut: string): string => {
        const edited = editFile(mutant, checkedOut);
        if (!edited.ok) throw new Error(edited.reason);
        return edited.content;
      };
      // Only the test files that ran the mutant's line, when the baseline recorded which (ADR 0431).
      let scope: TestScope | undefined;
      if (baseline.coverage !== undefined) {
        const { coverage } = baseline;
        const lines = [{ file: mutant.file, line: verdict.line }];
        const reach = reachOf({ coverage, sources, lines });
        if (reach.kind === 'reached') {
          const files = reach.lines.flatMap(({ tests }) => tests);
          // No test file ran the line: no test could kill it, so no run is spent on it.
          if (files.length === 0) {
            record({ kind: 'survived' });
            continue;
          }
          scope = { files };
        }
      }
      const run = await runIn(until, { file: mutant.file, rewrite }, scope);
      ranFor[place] = Math.max(0, clock().getTime() - now);
      if (run.kind === 'unrun') {
        record(notJudged(run.why));
        continue;
      }
      const { reading } = run;
      if (reading.result === 'killed' && reading.killed === 'timed-out') {
        // Its own deadline is a kill (ADR 0040); the step's says nothing of the mutant.
        record(
          until < lastEnd
            ? { kind: 'timedOut' }
            : notJudged("the step's deadline came before its run ended"),
        );
        continue;
      }
      if (reading.result !== 'exited') {
        record(notJudged(`its test check ended ${reading.result}`));
        continue;
      }
      const module = areaOf(change.modules, mutant.file, foldCase)?.module ?? '';
      const failed = reading.exitCode !== 0;
      const judged = judgeRun(baseline.reports, run.reports, module, failed, run.files);
      switch (judged.kind) {
        case 'killed':
          // A test's name is the run's text: one of blanks only is said so.
          record({ kind: 'killed', by: keptName(judged.by) || '(a name of blanks)' });
          break;
        case 'notJudged':
          record(notJudged(judged.why));
          break;
        case 'survived':
          record(judged);
          break;
        default: {
          const unhandled: never = judged;
          throw new Error(`Unhandled verdict ${JSON.stringify(unhandled)}`);
        }
      }
    }
    const result = ended([...kept, ...records]);
    // A round that added no line of code says so, where the step's summary is shown (ADR 0441).
    const ofCode = change.files.some(
      ({ newPath, addedAt = [] }) =>
        newPath !== undefined && addedAt.length > 0 && target.inCode(newPath),
    );
    if (round === undefined || ofCode || result.ending.kind !== 'succeeded') return result;
    const { output } = result.ending;
    // Brett's out doc is an object; any other output is left as it is.
    if (typeof output !== 'object' || output === null || Array.isArray(output)) return result;
    const summary = `the round changed no line of code: nothing was tested, and the kept verdicts stand`;
    return { ...result, ending: { ...result.ending, output: { ...output, summary } } };
  };

  /**
   * `judge`, with a throw (git that cannot start, a test map that cannot be read) recording every
   * proposed mutant not judged, so the attempt keeps its own end and a blocking step blocks nothing
   * (ADR 0319): a rejection would end a succeeded attempt blocked by its environment.
   */
  const judged = async (
    start: AttemptStart,
    end: AttemptEnd,
    signal: AbortSignal,
  ): Promise<AttemptEnd> => {
    const records: MutantRecord[] = [];
    const ranFor: number[] = [];
    try {
      return await judge(start, end, signal, records, ranFor);
    } catch (error) {
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      const proposed = end.ending.kind === 'succeeded' ? (mutantsOf(end.ending.output) ?? []) : [];
      if (proposed.length === 0) return end;
      const why = notJudged(`the mutants could not be run: ${messageOf(error)}`);
      // Each mutant is recorded in its order: those that ran keep their time (ADR 0436).
      const mutants = proposed.map((mutant, index) =>
        recordOf(mutant, mutant.line, why, ranFor[index]),
      );
      return { ...end, mutants };
    }
  };

  return {
    start: (attempt: AttemptStart) => {
      const { ref } = attempt;
      if (!mutates(ref)) return runner.start(attempt);
      const session = runner.start(attempt);
      const stop = new AbortController();
      return {
        ended: session.ended
          .then((end) => judged(attempt, end, stop.signal))
          .finally(() => judging.delete(attemptKey.encode(ref))),
        stop: () => {
          stop.abort();
          session.stop();
        },
      };
    },
    progress: (ref): AttemptProgress | undefined =>
      runner.progress(ref) ??
      (judging.has(attemptKey.encode(ref))
        ? { lastProgressAt: clock(), turnsWithoutProgress: 0 }
        : undefined),
  };
}
