// A brewer's answer to a survivor finding that names the test file which catches the mutant: the
// engine runs that mutant again against the named file alone, and the finding is answered only
// when it is killed; otherwise it stays open and the attempt fails. The rules are
// docs/design/recipes/tasting.md's.

import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../engine/brewer-runner.ts';
import { type SurvivorRound, survivorRoundOf } from '../engine/mutant-rounds.ts';
import { ranIn } from '../engine/ran-in.ts';
import type { AttemptProgress } from '../engine/supervisor.ts';
import type { SurvivorAnswer } from '../engine/survivors.ts';
import { messageOf } from '../platform/errors.ts';
import { foldsCase } from '../platform/paths.ts';
import { MAX_MUTANT_TEXT, type MutantRecord } from '../schemas/events.ts';
import { dispositionsOf } from '../schemas/out-doc.ts';
import { keptName } from './gravity.ts';
import {
  baselineOf,
  DEADLINE_MARGIN_MS,
  lineEdit,
  type MutantRunOptions,
  nameOf,
  READ_MS,
  readBlob,
  runInTree,
  unmutatedRuns,
  unusableTest,
  verdictOfRun,
} from './mutant-run.ts';
import { areaOf, effectiveMap } from './test-map.ts';

/** What `claimed` needs: the handles `mutated` runs a mutant with, and no Brett to wrap. */
type SurvivorClaimOptions = Omit<MutantRunOptions, 'mutates'>;

/** A `fixed` disposition that names the test file catching the survivor at its place. */
interface Claim {
  file: string;
  line: number;
  test: string;
}

type Verdict = SurvivorAnswer['verdict'];

/** What judging a claim at one commit needs: its file checks, its trees and its unmutated runs. */
interface Judging {
  where: Parameters<typeof unusableTest>[1];
  treeRun: Parameters<typeof runInTree>[0];
  unmutatedOf: ReturnType<typeof unmutatedRuns>;
}

/** How a git read of a claim's commit or file is bounded: its answer is a line or none. */
const gitRead = (signal: AbortSignal) => ({ maxOutputBytes: 1024, timeoutMs: READ_MS, signal });

/** The finding stays open, for `why`. */
const open = (why: string): Verdict => ({ kind: 'open', why: keptName(why, MAX_MUTANT_TEXT) });

/** What the engine found of `claim`, its texts kept as an event keeps a mutant's. */
const answerTo = ({ file, line, test }: Claim, verdict: Verdict): SurvivorAnswer => ({
  file: keptName(file, MAX_MUTANT_TEXT),
  line,
  test: keptName(test, MAX_MUTANT_TEXT),
  verdict,
});

/** The claims of an out doc's `output` to the survivors of `round`'s step; the rest claim nothing. */
const claimsOf = (output: unknown, round: SurvivorRound): Claim[] =>
  dispositionsOf(output).flatMap((each) =>
    each.disposition === 'fixed' &&
    each.test !== undefined &&
    each.file !== undefined &&
    each.line !== undefined &&
    (each.step === undefined || each.step === round.from)
      ? [{ file: each.file, line: each.line, test: each.test }]
      : [],
  );

export function claimed(options: SurvivorClaimOptions): BrewerRunner {
  const { runner, state, git, clone, testMap, tree, testRun } = options;
  const { clock = () => new Date() } = options;
  const foldCase = foldsCase(options.platform);
  // The attempts whose claims it judges: the engine's own work, live as long as it lasts, so their
  // leases hold and no test run reads as a stalled brewer.
  const judging = new Set<string>();

  /**
   * The commit the Gauger's branch of `ref` ends at, where the tests of its round are, or none
   * when that attempt has no worktree or git cannot read its branch: its claims are then judged
   * at Brett's commit alone.
   */
  const tipOf = async (
    ref: AttemptRef,
    repo: string,
    signal: AbortSignal,
  ): Promise<string | undefined> => {
    const step = state().batches.get(ref.batchId)?.steps.get(ref.stepId);
    const attempt = step?.attempts.get(ref.attempt);
    const branch =
      step === undefined || attempt === undefined
        ? undefined
        : ranIn(step, attempt)?.worktree.branch;
    if (branch === undefined) return undefined;
    const read = await git(
      clone(repo),
      ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`],
      gitRead(signal),
    );
    return read.code === 0 ? read.stdout.trim() : undefined;
  };

  /** The answer to each claim, in order, each mutant run in a scratch tree of its own. */
  const judgeClaims = async (
    claims: readonly Claim[],
    round: SurvivorRound,
    ref: AttemptRef,
    signal: AbortSignal,
  ): Promise<SurvivorAnswer[]> => {
    const { repo, commit } = round;
    const lastEnd = Date.parse(round.deadlineAt) - DEADLINE_MARGIN_MS;
    const mapped = await testMap(repo, commit, signal);
    const modules =
      mapped.kind === 'map'
        ? effectiveMap(undefined, mapped.map, { atBase: [], deleted: [] }, foldCase)
        : [];
    const noMap =
      mapped.kind === 'unreadable'
        ? `the test map of ${repo} cannot be read: ${mapped.reason}`
        : `${repo} has no test map`;
    const cwd = clone(repo);
    const tip = await tipOf(ref, repo, signal);

    /** The id of `file` at `at`, or none when git does not hold it there. */
    const blobIdAt = async (at: string, file: string): Promise<string | undefined> => {
      const read = await git(cwd, ['rev-parse', '--verify', `${at}:${file}`], gitRead(signal));
      return read.code === 0 ? read.stdout.trim() : undefined;
    };

    // The tree a claim runs in is the round's tip when the round changed or added its test file,
    // which the tests of the round are in; any other file runs at the commit Brett tested.
    const commitOf = async (file: string): Promise<string> => {
      if (tip === undefined) return commit;
      const then = await blobIdAt(commit, file);
      const now = await blobIdAt(tip, file);
      return now !== undefined && now !== then ? tip : commit;
    };

    // Where each commit is judged: its checks, its scratch trees and its unmutated runs, which
    // only a run at the same commit may share.
    const judgedAt = new Map<string, Judging>();
    const judgingAt = (at: string): Judging => {
      const known = judgedAt.get(at);
      if (known !== undefined) return known;
      const treeRun = { scratch: tree(repo), testRun, repo, commit: at, modules, signal };
      const found = {
        where: { git, cwd, commit: at, modules, foldCase, signal },
        treeRun,
        unmutatedOf: unmutatedRuns(
          (files) => runInTree(treeRun, lastEnd, undefined, files),
          clock,
          lastEnd,
        ),
      };
      judgedAt.set(at, found);
      return found;
    };

    const verdictOfSurvivor = async (
      { file, line, test }: Claim,
      survivor: MutantRecord,
    ): Promise<Verdict> => {
      const { original, replacement } = survivor;
      if (original === undefined || replacement === undefined) {
        return open("the survivor's edit was not recorded, so it cannot run again");
      }
      if (mapped.kind !== 'map') return open(noMap);
      const cannot = (why: string) => open(`${nameOf(test)} cannot be run: ${why}`);
      const at = await commitOf(test);
      const { where, treeRun, unmutatedOf } = judgingAt(at);
      const unusable = await unusableTest(test, where);
      if (unusable !== undefined) return cannot(unusable.why);
      // The event keeps a survivor's edit squeezed and cut, so a line with runs of spaces or past
      // the cut no longer matches: that is no verdict of the test, and no run is spent on it.
      const edit = lineEdit({ file, line, original, replacement });
      const text = await readBlob(git, where.cwd, at, file, signal);
      if ('content' in text) {
        try {
          edit.rewrite(text.content);
        } catch (error) {
          return open(`the survivor's edit cannot be applied again: ${messageOf(error)}`);
        }
      }
      const before = await unmutatedOf([test]);
      if (before.run === undefined) {
        return cannot("the step's deadline came before the baseline could run");
      }
      const baseline = baselineOf(before.run, 'the baseline');
      if ('why' in baseline) return cannot(baseline.why);
      const now = clock().getTime();
      if (now >= lastEnd) return cannot("the step's deadline came before it could run");
      const until = Math.min(lastEnd, now + before.budget);
      const run = await runInTree(treeRun, until, edit, [test]);
      const module = areaOf(modules, file, foldCase)?.module ?? '';
      const verdict = verdictOfRun(run, { until, lastEnd }, baseline.run.reports, module);
      if (verdict.kind === 'killed') return verdict;
      const said =
        verdict.kind === 'notJudged'
          ? verdict.why
          : verdict.kind === 'timedOut'
            ? 'its run timed out'
            : 'it survived';
      return open(`${nameOf(test)} did not kill the mutant: ${said}`);
    };

    // A finding names a place, not a mutant, so a file answers it only when it kills every
    // survivor there.
    const verdictOf = async (claim: Claim): Promise<Verdict> => {
      const { file, line } = claim;
      const here = round.survivors.filter((each) => each.file === file && each.line === line);
      let killed: Verdict = open(`no survivor of ${round.from} is at ${nameOf(file)}:${line}`);
      for (const [index, survivor] of here.entries()) {
        const verdict = await verdictOfSurvivor(claim, survivor);
        if (verdict.kind !== 'killed') return verdict;
        if (index === 0) killed = verdict;
      }
      return killed;
    };

    const answers: SurvivorAnswer[] = [];
    for (const claim of claims) {
      if (signal.aborted) break;
      answers.push(answerTo(claim, await verdictOf(claim)));
    }
    return answers;
  };

  /**
   * `end` with the answers to the claims of its out doc, and failed when one leaves its finding
   * open, so the round answers it again; as it was for an attempt that claims nothing.
   */
  const answered = async (
    { ref }: AttemptStart,
    end: AttemptEnd,
    signal: AbortSignal,
  ): Promise<AttemptEnd> => {
    if (end.ending.kind !== 'succeeded') return end;
    const round = survivorRoundOf(state().batches.get(ref.batchId), ref);
    if (round === undefined) return end;
    const claims = claimsOf(end.ending.output, round);
    if (claims.length === 0) return end;
    judging.add(attemptKey.encode(ref));
    // A throw (git that cannot start, a tree that cannot be made) leaves every finding open.
    const answers = await judgeClaims(claims, round, ref, signal).catch((error: unknown) =>
      claims.map((claim) =>
        answerTo(claim, open(`the claim could not be judged: ${messageOf(error)}`)),
      ),
    );
    if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
    const stays = answers.flatMap(({ file, line, verdict }) =>
      verdict.kind === 'open' ? [`${keptName(file, 100)}:${line}: ${verdict.why}`] : [],
    );
    const [first] = stays;
    if (first === undefined) return { ...end, survivorAnswers: answers };
    const reason = `${stays.length} of ${answers.length} claimed test files leave their survivor open, the first at ${first}`;
    return {
      ...end,
      ending: { kind: 'failed', retryable: true, reason },
      survivorAnswers: answers,
    };
  };

  return {
    start: (attempt: AttemptStart) => {
      const { ref } = attempt;
      const session = runner.start(attempt);
      const stop = new AbortController();
      return {
        ended: session.ended
          .then((end) => answered(attempt, end, stop.signal))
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
