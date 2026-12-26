// The change a brewer reads, from git in the clone: a Taster's change and its round's, the
// earlier rounds' findings, and what a Cellarman that writes the code again left out.

import type { AttemptRef } from '../engine/attempt-key.ts';
import type { Batch, Step } from '../engine/fold.ts';
import { ranIn } from '../engine/ran-in.ts';
import { inCurrentRun } from '../engine/task-tree.ts';
import { MAX_ROUTE_INPUT_BYTES } from '../formats/input-text.ts';
import type { WorktreeRef } from '../schemas/events.ts';
import { isCommitSha } from '../schemas/store.ts';
import {
  changeInput,
  commitsOfLog,
  correctedRoundsOf,
  earlierFindingsInput,
  earlierRoundsOf,
  earlierRoundsOfSteps,
  type LaterRound,
  type LeftOutCommit,
  LOG_COMMIT_MARK,
  leftOutInput,
  MAX_CHANGE_INPUT_BYTES,
  type RegressionTests,
  type Reviewed,
  roundBefore,
} from './attempt-rounds.ts';
import type { GroupOf } from './attempt-routes.ts';
import { type createCloneReads, endedFields, type GitAnswer } from './clone-reads.ts';
import type { PromptInput } from './prompt.ts';

/** The most output of names git is read for: the list a brewer is given is cut well below it. */
const MAX_NAMES_BYTES = 1024 * 1024;

export function createChangeReads({
  gitIn,
  gitCutIn,
  remembered,
  fileStatuses,
  isAncestor,
  offLine,
}: ReturnType<typeof createCloneReads>) {
  /**
   * The change a Taster that reviews a diff is given: the commits from `since`, the commit its
   * worktree started at, to `head`, their files and their diff, read in the clone. A diff past
   * git's output limit keeps its start, which the input cuts anyway; the names are read apart, so
   * it lists the files past that limit too.
   */
  const changeFor = async (
    repo: string,
    since: string,
    head: string,
    regression: readonly RegressionTests[],
  ): Promise<PromptInput> => {
    const why = `the change since commit ${since} was not read`;
    const read = gitCutIn(repo, why);
    const cut = { maxOutputBytes: 2 * MAX_CHANGE_INPUT_BYTES, keepCut: true };
    const [log, diff] = await remembered(
      repo,
      [since, head],
      'change',
      async (): Promise<[string, GitAnswer]> => {
        // The first parents only: never the commits a merge of the base brought in.
        const commits = await read(
          ['log', '--no-show-signature', '--first-parent', '--format=%h %s', `${since}..${head}`],
          cut,
        );
        const patch = await read(
          [
            '-c',
            'core.quotePath=false',
            'diff',
            '--no-color',
            '--no-ext-diff',
            '--no-textconv',
            since,
            head,
          ],
          cut,
        );
        return [commits.stdout, patch];
      },
    );
    const names = await fileStatuses(repo, since, head, why);
    return changeInput(since, log, diff, names, regression);
  };

  /**
   * Where a claimed pull request's change starts: the commit its `head` branched from `base`, as
   * the pull request's own diff reads it. A Taster's worktree starts at the head, so the commit it
   * started at is no start for the change.
   */
  const branchPoint = async (repo: string, head: string, base: string): Promise<string> => {
    const read = gitIn(repo, `the commit the pull request branched at ${base} was not read`);
    const found = (await read(['merge-base', head, `refs/remotes/origin/${base}`])).trim();
    if (!isCommitSha(found)) {
      throw new Error(
        `the commit the pull request branched at ${base} was not read: git said ${found}`,
      );
    }
    return found;
  };

  /**
   * The head a later guest round reads the change from: `reviewed`, the head a Taster last read.
   * None, so it reads from `branched`, when `reviewed` is `head` itself or not on the line to it,
   * or when the base was merged in since, which would bring what the base added.
   */
  const sinceReviewed = async (
    repo: string,
    reviewed: string | undefined,
    head: string,
    branched: string,
  ): Promise<string | undefined> => {
    if (reviewed === undefined || reviewed === head) return undefined;
    const off =
      (await offLine(repo, reviewed, head, 'not on the line to HEAD')) ??
      (await offLine(repo, branched, reviewed, 'the base was merged in since'));
    return off === undefined ? reviewed : undefined;
  };

  /**
   * The names of the files that differ between the full shas `since` and `head`, read in the clone
   * of `repo`, each as it is: a rename is a deleted name and an added one. A range with more names
   * than `MAX_NAMES_BYTES` of output gives the whole names git printed, and `cut`.
   */
  const changedFilesFor = async (
    repo: string,
    since: string,
    head: string,
  ): Promise<{ names: string[]; cut: boolean }> => {
    const read = gitCutIn(repo, `the files changed since commit ${since} were not read`);
    const { stdout, cut } = await remembered(repo, [since, head], 'names', () =>
      read(
        [
          '-c',
          'core.quotePath=false',
          'diff',
          '--name-only',
          '-z',
          '--no-renames',
          '--no-color',
          '--no-ext-diff',
          '--no-textconv',
          since,
          head,
        ],
        { maxOutputBytes: MAX_NAMES_BYTES, keepCut: true },
      ),
    );
    return { names: endedFields(stdout).filter((name) => name !== ''), cut };
  };

  /**
   * For a later round of a lens step that reviews a diff: the change from the commit the round
   * before reviewed to `worktree`'s, read as the change is, and what the round is told. Never a
   * range that is not the round's own: none when that commit is not on the line to HEAD, as after a
   * rewind, or when the base `merged` since would bring what it added.
   */
  const roundFor = async (
    batch: Batch,
    ref: AttemptRef,
    worktree: WorktreeRef,
    merged: string | undefined,
  ): Promise<{ input?: PromptInput; laterRound?: LaterRound }> => {
    const before = roundBefore(batch, ref);
    if (before === undefined) return {};
    const step = `${ref.stepId}#${before.attempt}`;
    const unread = (why: string) => ({ laterRound: { kind: 'unread', step, why } as const });
    if (before.kind === 'unfound') return unread('no commit it reviewed is recorded');
    const { repo, commit } = before;
    if (repo.toLowerCase() !== worktree.repo.toLowerCase()) {
      return unread(`it reviewed ${repo}, not ${worktree.repo}`);
    }
    const rewound = await offLine(
      repo,
      commit,
      worktree.commit,
      `the commit it reviewed, ${commit}, is not on the line to HEAD`,
    );
    if (rewound !== undefined) return unread(rewound);
    const mergedSince =
      merged === undefined
        ? undefined
        : await offLine(repo, merged, commit, `the base was merged in since, at ${merged}`);
    if (mergedSince !== undefined) return unread(mergedSince);
    // The change input's text without regression tests, under a name of its own.
    const change = await changeFor(repo, commit, worktree.commit, []);
    return {
      input: { ...change, name: 'roundChange' },
      laterRound: { kind: 'since', step, commit },
    };
  };

  /**
   * For a later round of a lens step or an audit: the earlier rounds' findings with their
   * dispositions, a blocked round's as its event records them; none for a first round. With
   * `ownOnly`, the step's own rounds alone: no other step's held findings, no review's remarks. A
   * plan lens reads only what sent the plan back (`correctedRoundsOf`).
   */
  const earlierFindingsFor = (
    batch: Batch,
    ref: AttemptRef,
    of: Reviewed,
    ownOnly: boolean,
    groupOf: GroupOf,
  ) => {
    const all =
      of === 'plan' ? correctedRoundsOf(batch, ref) : earlierRoundsOf(batch, ref, groupOf);
    const rounds = ownOnly ? all.filter(({ step }) => step.startsWith(`${ref.stepId}#`)) : all;
    return rounds.length === 0 ? undefined : earlierFindingsInput(ref.stepId, rounds, of);
  };

  /**
   * For a Cellarman that writes the code again: the commits of its earlier attempts in the batch's
   * current run that its branch, started at `own.commit`, does not hold, oldest first, with their
   * log and diff as git prints them; none when it holds the latest one's tip, as it does after a
   * Gauger round that started at a blocked round's tip. Each attempt's own line from
   * where it started to its tip, never a base merge or what it brought in, read in the clone.
   */
  const leftOutFor = async (
    batch: Batch,
    step: Step,
    ref: AttemptRef,
    own: WorktreeRef,
  ): Promise<{ commits: LeftOutCommit[]; diffs: string }> => {
    const log = [
      '-c',
      'core.quotePath=false',
      'log',
      '--no-show-signature',
      '--first-parent',
      '--no-merges',
      '--reverse',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
    ];
    // Past twice the limit the diffs are cut, which the input gives up for the files alone.
    const cut = { maxOutputBytes: 2 * MAX_ROUTE_INPUT_BYTES, keepCut: true };
    const commits: LeftOutCommit[] = [];
    const diffs: string[] = [];
    // The attempts of the current run that ended with a tip, in the order they ran; one still
    // running, or that left none, left no commit.
    const ended = [...step.attempts.values()].flatMap((earlier) => {
      const tip = earlier.phase === 'finished' ? earlier.tip : undefined;
      const ran = ranIn(step, earlier);
      return tip === undefined ||
        ran === undefined ||
        !inCurrentRun(batch, ref.stepId, earlier.attempt)
        ? []
        : [{ tip, ran }];
    });
    // Code written again follows a Gauger round, which starts the branch off the attempt before
    // it: a branch that holds that attempt's tip, as a round a Taster's findings sent back does,
    // keeps its own.
    const held = isAncestor(own.repo);
    const last = ended.at(-1);
    if (last === undefined || (await held(last.tip, own.commit))) {
      return { commits, diffs: '' };
    }
    const read = gitIn(
      own.repo,
      `the commits left out before ${ref.stepId}#${ref.attempt} were not read`,
    );
    for (const earlier of ended) {
      const { tip, ran } = earlier;
      // The latest one's tip is known not held.
      if (earlier !== last && (await held(tip, own.commit))) continue;
      const range = `${ran.worktree.commit}..${tip}`;
      for (const { sha, subject, after } of commitsOfLog(
        await read([...log, `--format=${LOG_COMMIT_MARK}%H %s`, '--name-only', range]),
      )) {
        commits.push({ sha, subject, files: after.split('\n').filter((file) => file !== '') });
      }
      diffs.push(await read([...log, '--format=commit %H %s', '-p', range], cut));
    }
    return { commits, diffs: diffs.join('\n') };
  };

  /**
   * The inputs of a Cellarman that writes the code again after a Gauger round: the commits that
   * round left off its branch, and the findings of every earlier round of the Tasters whose
   * findings went back to it, in the batch's current run; none when no commit was left out.
   * `tastersOf` gives the Taster steps a route from a step stands for: a parallel group's route
   * comes from its first blocked child, so it stands for every Taster of the group, and none for a
   * step that is no Taster.
   */
  const writesAgainInputs = async (
    batch: Batch,
    step: Step,
    ref: AttemptRef,
    own: WorktreeRef,
    tastersOf: (stepId: string) => readonly string[],
    groupOf: GroupOf,
  ): Promise<PromptInput[]> => {
    const left = await leftOutFor(batch, step, ref, own);
    if (left.commits.length === 0) return [];
    const tasters = new Set(
      [...step.attempts.values()].flatMap(({ attempt, route }) =>
        route?.why === 'findings' && inCurrentRun(batch, ref.stepId, attempt)
          ? tastersOf(route.from)
          : [],
      ),
    );
    const rounds = earlierRoundsOfSteps(batch, [...tasters], groupOf);
    // Named for the steps whose rounds they are (a person's review round is of the step it went
    // back from), not for this step.
    const named = new Set(rounds.map(({ step: round }) => round.slice(0, round.lastIndexOf('#'))));
    return [
      ...(rounds.length === 0 ? [] : [earlierFindingsInput([...named].join(', '), rounds)]),
      leftOutInput(left.commits, left.diffs, ref.stepId),
    ];
  };

  return {
    changeFor,
    branchPoint,
    sinceReviewed,
    changedFilesFor,
    roundFor,
    earlierFindingsFor,
    writesAgainInputs,
  };
}
