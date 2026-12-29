// The openPullRequest action as the driver runs it: the push of the task tree to the bottle branch,
// then the pull request, each a ledger effect found by its key before it is applied, so a kill
// between them never pushes twice or opens two pull requests (I4). The push and body rules are in
// docs/design/recipes/open-pull-request.md.

import { TEST_MAP_PATH } from '../checks/test-map.ts';
import { isMeasured, isText } from '../checks/text-measure.ts';
import type { IsCommit } from '../formats/secrets.ts';
import type { OrderIssue } from '../github/order-text.ts';
import { messageOf } from '../platform/errors.ts';
import { PullRequestUrl } from '../schemas/events.ts';
import type { Question } from '../schemas/step-outcome.ts';
import type {
  BatchEffectKey,
  BodyResult,
  EffectKey,
  OpenedPullRequest,
  ScanFinding,
} from '../schemas/store.ts';
import { MAX_REFUSED, MAX_SENSITIVE, PushResult } from '../schemas/store.ts';
import { remoteBranch } from '../workspace/attempt-worktrees.ts';
import { isAttemptRevision } from '../workspace/branch-restore-git.ts';
import { mergedBaseOnLine } from './base-merge.ts';
import { partOfNamed } from './claim-orders.ts';
import type { Ending } from './decide.ts';
import type { DriverActions } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import {
  AwaitsEvaluation,
  Changes,
  changesKey,
  Evaluated,
  EvaluationOver,
  evaluateKey,
  waitKey,
} from './evaluate-effects.ts';
import { type EvaluationHost, type EvaluationRequest, evaluateStep } from './evaluate-text.ts';
import type { Batch, State } from './fold.ts';
import { type FileAt, lookOf } from './look-before-merging.ts';
import { matchesWithDots } from './path-globs.ts';
import {
  againPushKey,
  allowedPushKey,
  bodyKey,
  bodyOwner,
  bottleBranch,
  branchPushes,
  knownCommits,
  latestPush,
  openedPullRequest,
  type PullRequestTextInput,
  pullRequestKey,
  pullRequestRound,
  pullRequestText,
  pushKey,
  recordedPushes,
  retriedPush,
  retriesPushed,
  type StepReport,
  stepReports,
} from './pull-request.ts';
import type { PushRefusal } from './push-refused.ts';
import { type ChangedFile, sizeOf } from './read-first.ts';
import { type Brewed, brewedOf } from './receipt.ts';
import type { Asked, Recipes } from './recipes.ts';
import { repositoryOf } from './repository-of.ts';
import { stepLensesOf } from './security-findings.ts';
import { askedOf, recipesFor } from './shelf.ts';
import { siblingSection, type VisibilityOf } from './sibling-pull-requests.ts';
import { taskTreeStart } from './task-tree.ts';
import { textNeedingCode } from './text-needs-code.ts';

/** What Foedrum asks the code host to open. */
export interface PullRequestRequest {
  /** The branch in the repository itself, never a fork's. */
  head: string;
  base: string;
  title: string;
  body: string;
  /** Opened as a draft; ready for review when absent. */
  draft?: boolean;
}

/** A pull request the code host holds from a branch: where it is, whether it is open, its head. */
export interface FoundPullRequest {
  url: string;
  /** Whether it is a draft; absent when the code host does not say. */
  draft?: boolean;
  open: boolean;
  /** The commit the branch pointed at when the code host last read it. */
  commit: string;
}

/** Where pull requests are opened (architecture §3.1). Every call stops when `signal` aborts. */
export interface PullRequestHost {
  /**
   * Every pull request in `repo` whose head is its branch `head` and that the Brewery's own
   * identity opened, open or closed, newest first: keys and branch names are predictable, so a
   * pull request anyone else opened never counts. With `anyAuthor`, those of any author count: a
   * branch is held by whoever opened a pull request from it.
   */
  find(
    repo: string,
    head: string,
    signal?: AbortSignal,
    anyAuthor?: boolean,
  ): Promise<readonly FoundPullRequest[]>;
  /**
   * Opens the pull request; its URL, with `draftless` when it was asked as a draft and opened ready
   * because the repository cannot have drafts.
   */
  open(repo: string, request: PullRequestRequest, signal?: AbortSignal): Promise<OpenedPullRequest>;
  /** The body of the pull request at `url`, empty when it has none. */
  body(url: string, signal?: AbortSignal): Promise<string>;
  /** Replaces the body of the pull request at `url`, and nothing else of it. */
  update(url: string, body: string, signal?: AbortSignal): Promise<void>;
}

/** What a push answers: nothing when it went, or the reason the remote refused it. */
// biome-ignore lint/suspicious/noConfusingVoidType: a push that went answers nothing, and its fakes return no value
export type PushAnswer = void | { rejected: string };

/** The pushes of a repository's clone to its remote. Every call stops when `signal` aborts. */
export interface BranchPush {
  /** The commit `revision` names in the clone; throws when it names none. */
  commit(revision: string, signal?: AbortSignal): Promise<string>;
  /** Whether the commit `commit` is the commit `of` or one of its ancestors: both full shas. */
  isAncestor(commit: string, of: string, signal?: AbortSignal): Promise<boolean>;
  /**
   * The commit the remote's branch `base` points at now, fetched into the clone's objects without
   * reading the clone's configuration; throws when the remote has no such branch.
   */
  baseTip(base: string, signal?: AbortSignal): Promise<string>;
  /** The commit the remote's branch `branch` points at, or `undefined` when it has no such branch. */
  remoteTip(branch: string, signal?: AbortSignal): Promise<string | undefined>;
  /**
   * Pushes `commit` to the remote's branch `branch`, never by force: what the remote refuses
   * (a branch that is not a fast-forward, a hook) comes back as its reason, and any other failure
   * throws.
   */
  push(commit: string, branch: string, signal?: AbortSignal): Promise<PushAnswer>;
  /**
   * Pushes `commit` over the remote's branch `branch` by force, but only while the branch is still
   * at `expected` (`--force-with-lease` on that exact tip): a branch that moved since comes back as
   * the remote's refusal, and any other failure throws.
   */
  replace(
    commit: string,
    branch: string,
    expected: string,
    signal?: AbortSignal,
  ): Promise<PushAnswer>;
  /**
   * What the commits from `base` to `commit` (both full shas) would publish that looks like a
   * secret, or that the scan cannot read: nothing when they may go.
   */
  secretScan(base: string, commit: string, signal?: AbortSignal): Promise<ScanFinding[]>;
  /**
   * Every path the diff from `since` to `commit` (both full shas) names: added, altered, deleted,
   * and a rename at both paths.
   */
  touchedFiles(since: string, commit: string, signal?: AbortSignal): Promise<string[]>;
  /**
   * Every path the diff from `since` to `commit` (both full shas) names, as `touchedFiles` does,
   * with the lines it adds and deletes there; none for a binary file.
   */
  changedLines(since: string, commit: string, signal?: AbortSignal): Promise<ChangedFile[]>;
  /**
   * The text of the file at `path` in `commit` (a full sha), as committed: `undefined` when the
   * commit has no such file, or why it cannot be read, such as one too large.
   */
  fileAt(commit: string, path: string, signal?: AbortSignal): Promise<FileAt>;
}

/** A repository a batch writes in: its base branch, and the pushes of its clone. */
export interface PullRequestRepository {
  repo: string;
  /** The branch the pull request goes into, as the remote names it (`main`). */
  base: string;
  push: BranchPush;
  /** The path globs whose files the pull request names when its change touches them. */
  sensitivePaths?: readonly string[];
  /**
   * The modules the batch's test map adds with `coverage: none`, from where its change starts to
   * `commit`, read when the change touches the map.
   */
  unmeasured?: (since: string, commit: string, signal?: AbortSignal) => Promise<string[]>;
}

export interface PullRequestActionsOptions {
  /** The Brewery, `owner/name`: its pushed branches carry it. */
  brewery: string;
  repositories: readonly PullRequestRepository[];
  host: PullRequestHost;
  /** The title of the order's issue, read as the effect applies. */
  orderTitle: (order: OrderIssue, signal?: AbortSignal) => Promise<string>;
  /** Which target repositories a sibling section may name in a public pull request. */
  visibility: VisibilityOf;
  /** The GitHub login gh uses, which the body names for who answered; none says "a person". */
  login?: string;
  /**
   * The Brewery's recipes, which say what lenses a finding's step runs: the body names no security
   * finding that was there before the change.
   */
  recipes?: Recipes;
  /**
   * The brewer a recipe has write How it works, as the body names it after "the"; none when the
   * recipe cannot tell.
   */
  writerOf?: (recipe: string, asked?: Asked) => string | undefined;
  /**
   * What a change of a lens file and code is evaluated with: without it the
   * Brewery cannot take the text off a branch, so such a change is not stopped.
   */
  evaluation?: EvaluationHost;
  /** The recipe the question names, which measures that text; split-batch by default. */
  evaluationRecipe?: string;
  /** Set while a verdict is what makes a pull request ready, which its body then says. */
  awaitsVerdict?: boolean;
}

/** What the pull request's body is rendered from, read when the effect applies. */
interface BodyFrom {
  order: OrderIssue;
  /** What the batch asks the recipes with. */
  asked: Asked;
  /** The claimed target issue a sub-order of its order is part of. */
  partOf?: PullRequestTextInput['partOf'];
  reports: readonly StepReport[];
  isCommit: IsCommit;
  recipe?: string;
  /** What the batch took, for the one line of how it was brewed. */
  brewed?: Brewed;
  /** The effect that writes it, which its marker names. */
  key: BatchEffectKey;
  /** The section that names the order's other pull requests, for a sub-order's. */
  siblings?: string;
  /** Why the approved plan turned test-first off, and what the batch skipped for it. */
  testFirstOff?: PullRequestTextInput['testFirstOff'];
  /** Reads the text a model reads in the change that split-batch cannot measure. */
  unmeasuredText: (signal?: AbortSignal) => Promise<string[]>;
}

/** The base the latest merge on the line to `commit` brought in. */
type Merged = (commit: string, signal?: AbortSignal) => Promise<string | undefined>;

/** The files changed up to `commit`, since the base merged on its line or else since `start`. */
const changedUpTo = async (
  push: BranchPush,
  commit: string,
  start: string,
  merged: Merged,
  signal?: AbortSignal,
) => {
  const since = (await merged(commit, signal)) ?? start;
  return { since, files: await push.touchedFiles(since, commit, signal) };
};

/** What one of the action's effects does, as `due` worked it out. */
type ActionEffect =
  | {
      kind: 'push';
      repo: string;
      push: BranchPush;
      revision: string;
      base: string;
      branch: string;
      /** The commits other batches of the Brewery pushed to `branch`. */
      pushedBefore: readonly string[];
      /**
       * Where the batch's change starts, and the globs its files are matched against; its files
       * are also checked for what to look at before merging, and sized for the merge brief.
       */
      change?: {
        /** Where the batch started: the change starts here when no merge of the base is on the line. */
        start: string;
        merged: Merged;
        paths: readonly string[];
        unmeasured?: PullRequestRepository['unmeasured'];
      };
      /** A later round's: the commit the round before pushed, where it expects the branch. */
      previous?: string;
      /** The commit a person allowed: pushed without a scan, and only that commit. */
      allowed?: string;
    }
  | {
      kind: 'open';
      repo: string;
      request: Omit<PullRequestRequest, 'title' | 'body' | 'draft'>;
      /** The commit the batch pushed, when the ledger recorded it: its closed pull request is its own. */
      pushed?: string;
      from: BodyFrom;
    }
  /** A later round's body, rendered again on the pull request at `url`. */
  | { kind: 'body'; url: string; from: BodyFrom }
  /** The files of the change, which tell whether it holds a lens file and code. */
  | {
      kind: 'changes';
      repository: PullRequestRepository;
      revision: string;
      /** Where the batch started. */
      start: string;
      merged: Merged;
    }
  /** The text of the change, handed to an evaluation issue. */
  | { kind: 'evaluate'; host: EvaluationHost; request: EvaluationRequest }
  /** The wait for the evaluation issue of the order to be closed, or to end without a merge. */
  | {
      kind: 'wait';
      host: EvaluationHost;
      batchId: string;
      issue: number;
      /** The files handed over, which go back as the batch wrote them without a merge. */
      textFiles: readonly string[];
    };

/** What stands between a batch and its first push: the change's files, a stop, a handover, a wait. */
type Stage =
  | { kind: 'go' }
  | { kind: 'scan'; start: string }
  | { kind: 'ask'; questions: Question[] }
  | Extract<ActionEffect, { kind: 'evaluate' | 'wait' }>;

/** Where the action pushes from and opens into, or why it cannot run. */
type Plan =
  | {
      kind: 'run';
      batch: Batch;
      repository: PullRequestRepository;
      revision: string;
      /** The round of the pull request this push is. */
      round: number;
      /** The push's key: the round's, or its push after an allowance. */
      key: BatchEffectKey;
      /** The commit a person allowed, which this push sends without a scan. */
      allowed?: string;
      /** A later round's: the commit the round before pushed, where it expects the branch. */
      previous?: string;
      /** A later round's: the pull request ended while the fix ran, so nothing is pushed. */
      ended?: true;
    }
  | { kind: 'fail'; reason: string }
  /**
   * The push stopped, and the batch waits on a human: the secret scan refused it, with what it
   * found; or the branch is another's, or the remote refused the push, which `rejected` marks: a
   * retry pushes it once more.
   */
  | { kind: 'blocked'; summary: string; refused?: PushRefusal; rejected?: true };

/** The findings the blocked summary names; it counts the rest. */
const NAMED_FINDINGS = 3;

// Each commit, place and kind: never the matched text, nor findSecrets' excerpt of it. The place
// comes last, so a file named `token` never reads as an assignment the status comment leaves out.
const refusal = (batchId: string, findings: readonly ScanFinding[]): string => {
  const named = findings
    .slice(0, NAMED_FINDINGS)
    .map(({ commit, place, kind }) => `commit ${commit}, ${kind} in ${place}`);
  const more = findings.length - named.length;
  return `the push of batch ${batchId} stopped before anything left the machine: its commits hold what looks like a secret, or what the scan cannot read: ${[
    ...named,
    ...(more > 0 ? [`and ${more} more`] : []),
  ].join('; ')}`;
};

// A first push found the branch another's: whose it is, and the line to type. A retry looks at the
// branch again, so it pushes once the branch is gone.
const heldText = (batchId: string, branch: string, pullRequest: string): string =>
  `the push of batch ${batchId} stopped: the bottle branch ${branch} is not left by an ended batch, since ${pullRequest} holds it, so nothing was pushed. If it is a leftover, delete the branch with "git push origin --delete ${branch}", then run foedrum retry: it checks the branch again and pushes`;

// The remote refused a push, and said why; a retry pushes it once more.
const rejectedText = (batchId: string, branch: string, reason: string): string =>
  `the push of batch ${batchId} to ${branch} was refused by the remote, so nothing was pushed: ${reason}`;

// The URL the code host answered, which the ledger keeps for good and `batch.on_tap` carries.
const pullRequestUrl = (url: string): string => {
  if (!PullRequestUrl.safeParse(url).success) {
    throw new Error(
      `The code host answered ${JSON.stringify(url)}, which is not a pull request URL`,
    );
  }
  return url;
};

/**
 * The key of the push of `round`: the push after an allowance once the round's push of the commit a
 * person allowed was refused, with that commit; the round's own otherwise.
 */
const pushOfRound = (
  state: State,
  batch: Batch,
  round: number,
): { key: BatchEffectKey; allowed?: string } => {
  const plain = pushKey(batch.id, round);
  const refused = PushResult.safeParse(state.effects.get(effectKey.encode(plain)));
  const allowed = batch.pushAllowed?.commit;
  if (!refused.success || refused.data.refused === undefined || refused.data.commit !== allowed) {
    return { key: plain };
  }
  return { key: allowedPushKey(batch.id, round), allowed };
};

export const pullRequestActions = (options: PullRequestActionsOptions): DriverActions => {
  const { brewery, repositories, host, orderTitle, visibility, login, writerOf } = options;

  const plan = (state: State, batchId: string): Plan => {
    const batch = state.batches.get(batchId);
    if (batch === undefined) return { kind: 'fail', reason: `no batch ${batchId}` };
    try {
      const repository = repositoryOf(state, batchId, repositories);
      if (batch.taskTree === undefined) {
        return {
          kind: 'fail',
          reason: `batch ${batchId} has no commits to open a pull request with: no attempt that succeeded made a worktree`,
        };
      }
      // The base is never the start here: the task tree has moved.
      const revision = taskTreeStart(batch, { repo: repository.repo, base: repository.base });
      const round = pullRequestRound(batch);
      const { key: first, allowed } = pushOfRound(state, batch, round);
      const again = retriedPush(state, batchId, round);
      const latest = again === 0 ? first : againPushKey(batchId, round, again);
      const recorded = state.effects.get(effectKey.encode(latest));
      const pushed = recorded === undefined ? undefined : PushResult.safeParse(recorded);
      if (pushed?.success === false) {
        return {
          kind: 'fail',
          reason: `the ledger holds a push of batch ${batchId} that is not one the engine records`,
        };
      }
      // A person's retry of a push the remote refused, or a branch another held, pushes once more
      // under a key of its own.
      const retries = batch.pushRetries ?? 0;
      const retried =
        (pushed?.data?.rejected !== undefined || pushed?.data?.held !== undefined) &&
        retries > retriesPushed(state, batchId, round);
      const key = retried ? againPushKey(batchId, round, retries) : latest;
      const why = retried ? undefined : pushed?.data;
      // Recorded for good: a rewind after it does not scan again.
      if (why?.refused !== undefined) {
        return {
          kind: 'blocked',
          summary: refusal(batchId, why.refused),
          refused: { commit: why.commit, findings: why.refused },
        };
      }
      if (why?.held !== undefined) {
        return {
          kind: 'blocked',
          summary: heldText(batchId, why.branch, why.held.pullRequest),
          rejected: true,
        };
      }
      if (why?.rejected !== undefined) {
        return {
          kind: 'blocked',
          summary: rejectedText(batchId, why.branch, why.rejected),
          rejected: true,
        };
      }
      if (why?.empty === true) {
        return {
          kind: 'fail',
          reason: `batch ${batchId} has no commits beyond ${repository.base} to open a pull request with`,
        };
      }
      // The ledger keeps the push of the batch's life: a rewind after it cannot reach its branch.
      if (why !== undefined && why.from !== revision) {
        return {
          kind: 'fail',
          reason: `batch ${batchId} pushed ${why.from} for its pull request, and its task tree has moved to ${revision} since: updating an open bottle is not supported yet`,
        };
      }
      const run: Plan = {
        kind: 'run',
        batch,
        repository,
        revision,
        round,
        key,
        ...(allowed === undefined ? {} : { allowed }),
      };
      if (round === 1) return run;
      // A later round pushes on top of the round before, to the same pull request.
      const before = PushResult.safeParse(branchPushes(state, batchId)[round - 2]);
      if (!before.success) {
        return {
          kind: 'fail',
          reason: `batch ${batchId} has no push of round ${round - 1} of its pull request to push round ${round} on`,
        };
      }
      const url = openedPullRequest(state, batchId);
      const ended = url !== undefined && batch.pullRequestEnds?.[url] !== undefined;
      return { ...run, previous: before.data.commit, ...(ended ? { ended } : {}) };
    } catch (error) {
      return { kind: 'fail', reason: messageOf(error) };
    }
  };

  /**
   * What the batch waits for before its first push: the files of its change, a person's
   * answer when the change holds a lens file and code, the handover of the lens text, and with
   * the order waiting, the close of the evaluation issue.
   */
  const stageOf = (
    state: State,
    stepId: string,
    { batch, repository, revision, round, key: pushed }: Extract<Plan, { kind: 'run' }>,
  ): Stage => {
    const { evaluation } = options;
    // The change starts where a diff Taster's does; none before a start.
    const start = batch.starts?.[repository.repo.toLowerCase()]?.commit;
    // Only the first round's push carries the change, and a push in the ledger went on already. A
    // task tree that is no attempt branch (a rewind's commit) has none to take the text off, so it
    // is not asked.
    if (
      evaluation === undefined ||
      start === undefined ||
      round > 1 ||
      !isAttemptRevision(revision) ||
      state.effects.has(effectKey.encode(pushed))
    ) {
      return { kind: 'go' };
    }
    const scanned = state.effects.get(effectKey.encode(changesKey(batch.id, revision)));
    if (scanned === undefined) return { kind: 'scan', start };
    const answers = (batch.steps.get(stepId)?.inputs ?? []).flatMap((input) => input.answers);
    const { files, needing } = Changes.parse(scanned);
    const step = evaluateStep(files, answers, needing, options.evaluationRecipe);
    if (step.kind === 'proceed') return { kind: 'go' };
    if (step.kind === 'ask') return { kind: 'ask', questions: step.questions };
    const handed = state.effects.get(effectKey.encode(evaluateKey(batch.id, revision)));
    if (handed === undefined) {
      const request = { batchId: batch.id, textFiles: step.textFiles, wait: step.wait };
      return { kind: 'evaluate', host: evaluation, request };
    }
    if (!step.wait || state.effects.has(effectKey.encode(waitKey(batch.id, revision)))) {
      return { kind: 'go' };
    }
    const { issue } = Evaluated.parse(handed);
    const { textFiles } = step;
    return { kind: 'wait', host: evaluation, batchId: batch.id, issue, textFiles };
  };

  // The effect behind each key `due` gave; the driver asks `due` before it applies a key.
  const effects = new Map<string, ActionEffect>();
  const effectOf = (key: string): ActionEffect => {
    const effect = effects.get(key);
    if (effect === undefined) throw new Error(`No pull request effect ${key} is due`);
    return effect;
  };

  const render = async (from: BodyFrom, signal?: AbortSignal) => {
    const { order, partOf, reports, isCommit, recipe, brewed, key, siblings, testFirstOff } = from;
    const writer = recipe === undefined ? undefined : writerOf?.(recipe, from.asked);
    return pullRequestText({
      unmeasuredText: await from.unmeasuredText(signal),
      title: await orderTitle(order, signal),
      // Only a claimed target issue: a Brewery issue is private.
      ...(order.repo === undefined ? {} : { closes: { repo: order.repo, issue: order.issue } }),
      ...(partOf === undefined ? {} : { partOf }),
      reports,
      isCommit,
      ...(recipe === undefined ? {} : { recipe }),
      ...(writer === undefined ? {} : { writer }),
      ...(brewed === undefined ? {} : { brewed }),
      key,
      ...(siblings === undefined ? {} : { siblings }),
      ...(testFirstOff === undefined ? {} : { testFirstOff }),
      ...(login === undefined ? {} : { login }),
      awaitsVerdict: options.awaitsVerdict === true,
    });
  };

  const targetOf = (effect: ActionEffect): EffectTarget => {
    switch (effect.kind) {
      case 'push': {
        const { repo, push, revision, base, branch, pushedBefore, change, previous, allowed } =
          effect;
        // The files of the change that match a sensitive path, what to look at before merging and
        // how large the change is, read once for commits that go.
        const touched = async (commit: string, signal?: AbortSignal) => {
          if (change === undefined) return {};
          const { paths, unmeasured } = change;
          const { since, files: changed } = await changedUpTo(
            push,
            commit,
            change.start,
            change.merged,
            signal,
          );
          const size = sizeOf(await push.changedLines(since, commit, signal));
          const look = await lookOf(changed, since, commit, (at, path) =>
            push.fileAt(at, path, signal),
          );
          const files = changed.filter((file) => paths.some((glob) => matchesWithDots(file, glob)));
          // A change to the test map names the modules it adds that no coverage tool measures.
          const added =
            unmeasured !== undefined && files.includes(TEST_MAP_PATH)
              ? (await unmeasured(since, commit, signal)).slice(0, MAX_SENSITIVE)
              : [];
          return {
            ...(files.length === 0
              ? {}
              : {
                  sensitive: {
                    count: files.length,
                    files: files.slice(0, MAX_SENSITIVE),
                    ...(added.length === 0 ? {} : { unmeasured: added }),
                  },
                }),
            ...(look === undefined ? {} : { look }),
            ...(size === undefined ? {} : { size }),
          };
        };
        // The commit to push, and whether the base holds all of it: a pull request with no commits,
        // which the code host refuses, is recorded as nothing to push instead. The base as the
        // remote has it now, not the clone's origin/<base>, which may not have been fetched since
        // the base moved; the scan reads from the same commit.
        const resolve = async (signal?: AbortSignal) => {
          const commit = await push.commit(revision, signal);
          const from = await push.baseTip(base, signal);
          // Every commit of the task tree is in the base already, also when the base moved past it.
          const empty = await push.isAncestor(commit, from, signal);
          const result: PushResult = {
            branch,
            commit,
            from: revision,
            ...(empty ? { empty } : {}),
          };
          return { result, base: from };
        };
        // What a branch the batch's name found on the remote means for the first push: a tip in the
        // batch's history is its own, to push onto; any other tip is an ended batch's, to push
        // over, unless a pull request holds it: an open one, or the newest ended at another tip when
        // no other batch of this Brewery pushed the tip itself.
        const leftOnBranch = async (
          commit: string,
          signal?: AbortSignal,
        ): Promise<{ replace?: string; held?: NonNullable<PushResult['held']> }> => {
          const tip = await push.remoteTip(branch, signal);
          if (tip === undefined || (await push.isAncestor(tip, commit, signal))) return {};
          const listed = await host.find(repo, branch, signal, true);
          const [newest] = listed;
          const ours = newest?.commit === tip || pushedBefore.includes(tip);
          const holder = listed.find(({ open }) => open) ?? (ours ? undefined : newest);
          if (holder === undefined) return { replace: tip };
          return { held: { tip, pullRequest: pullRequestUrl(holder.url) } };
        };
        return {
          // Pushed by a run before that was killed before it recorded the push.
          find: async (_key, signal) => {
            const { result } = await resolve(signal);
            if (result.empty === true) return { result };
            const tip = await push.remoteTip(branch, signal);
            if (tip !== result.commit) return undefined;
            return { result: { ...result, ...(await touched(result.commit, signal)) } };
          },
          // Nothing leaves the machine before the scan of every commit it would carry.
          apply: async (_key, signal): Promise<PushResult> => {
            const { result, base: start } = await resolve(signal);
            if (result.empty === true) return result;
            // A later round pushes only onto the round before: a branch someone else pushed to,
            // or deleted, is left alone, and the pull request with it.
            if (previous !== undefined) {
              const tip = await push.remoteTip(branch, signal);
              if (tip === undefined) return { ...result, gone: true };
              if (tip !== previous) return { ...result, moved: tip };
            }
            const left = previous === undefined ? await leftOnBranch(result.commit, signal) : {};
            if (left.held !== undefined) return { ...result, held: left.held };
            if (result.commit !== allowed) {
              const found = await push.secretScan(start, result.commit, signal);
              if (found.length > 0) return { ...result, refused: found.slice(0, MAX_REFUSED) };
            }
            const matched = await touched(result.commit, signal);
            const answer =
              left.replace === undefined
                ? await push.push(result.commit, branch, signal)
                : await push.replace(result.commit, branch, left.replace, signal);
            if (answer !== undefined) return { ...result, rejected: answer.rejected };
            return {
              ...result,
              ...matched,
              ...(left.replace === undefined ? {} : { replaced: left.replace }),
            };
          },
        };
      }
      case 'open': {
        const { repo, request, pushed, from } = effect;
        return {
          // An open pull request, or one that ended at the commit this batch pushed: a closed one of
          // an ended batch of the same branch name is never this batch's own.
          find: async (_key, signal) => {
            const listed = await host.find(repo, request.head, signal);
            const found = listed.find(({ open, commit }) => open || commit === pushed);
            if (found === undefined) return undefined;
            const url = pullRequestUrl(found.url);
            // Found ready: its repository refused the draft, or a person marked it ready since.
            return { result: found.draft === false ? { url, draftless: true } : url };
          },
          apply: async (_key, signal): Promise<OpenedPullRequest> => {
            const text = await render(from, signal);
            const opened = await host.open(repo, { ...request, ...text }, signal);
            return typeof opened === 'string'
              ? pullRequestUrl(opened)
              : { ...opened, url: pullRequestUrl(opened.url) };
          },
        };
      }
      case 'body': {
        const { url, from } = effect;
        const { batchId } = from.key;
        return {
          // Updated by a run before that was killed before it recorded the update.
          find: async (key, signal) => {
            const owner = bodyOwner(batchId, await host.body(url, signal));
            return owner.kind === 'own' && owner.key === key
              ? { result: { digest: owner.digest } satisfies BodyResult }
              : undefined;
          },
          // Only a body Foedrum wrote is rendered again: a person's edit stays theirs. The title
          // and the draft state are never sent.
          apply: async (_key, signal): Promise<BodyResult> => {
            const owner = bodyOwner(batchId, await host.body(url, signal));
            if (owner.kind === 'left') return { left: owner.left };
            const { body } = await render(from, signal);
            await host.update(url, body, signal);
            const written = bodyOwner(batchId, body);
            if (written.kind !== 'own')
              throw new Error(`The body rendered for ${url} has no marker`);
            return { digest: written.digest };
          },
        };
      }
      case 'changes': {
        const { repository, revision, start, merged } = effect;
        const { push } = repository;
        return {
          find: async () => undefined,
          apply: async (_key, signal): Promise<Changes> => {
            const commit = await push.commit(revision, signal);
            const { since, files } = await changedUpTo(push, commit, start, merged, signal);
            const needing = await textNeedingCode(files, since, commit, (at, path) =>
              push.fileAt(at, path, signal),
            );
            return { since, commit, files, ...(needing.length > 0 ? { needing } : {}) };
          },
        };
      }
      case 'evaluate': {
        const { host, request } = effect;
        return {
          find: async () => undefined,
          apply: async (_key, signal): Promise<Evaluated> => {
            const { issue } = await host.run(request, signal);
            return { issue };
          },
        };
      }
      case 'wait': {
        const { host, batchId, issue, textFiles } = effect;
        return {
          find: async () => undefined,
          // A throw leaves the key for the driver's next pass.
          apply: async (_key, signal) => {
            const waits = await host.open(batchId, issue, signal);
            if (waits === true) throw new AwaitsEvaluation(issue);
            if (waits !== false) {
              try {
                await waits(textFiles, signal);
              } catch (error) {
                throw new EvaluationOver(error);
              }
            }
            return null;
          },
        };
      }
      default:
        return effect satisfies never;
    }
  };

  return {
    due: (state, { batchId, stepId }) => {
      const planned = plan(state, batchId);
      if (planned.kind !== 'run') return [];
      const { batch, repository, revision, round, key: pushed, previous, ended, allowed } = planned;
      const { repo } = repository;
      // The base merged on the line to a commit, which is only known then.
      const merged = (commit: string, signal?: AbortSignal) =>
        mergedBaseOnLine(state, batchId, {
          head: commit,
          isAncestor: (ancestor, of) => repository.push.isAncestor(ancestor, of, signal),
        });
      const stage = stageOf(state, stepId, planned);
      if (stage.kind !== 'go') {
        const staged = (key: BatchEffectKey, effect: ActionEffect): EffectKey[] => {
          effects.set(effectKey.encode(key), effect);
          return [key];
        };
        switch (stage.kind) {
          case 'ask':
            return [];
          case 'scan':
            return staged(changesKey(batchId, revision), {
              kind: 'changes',
              repository,
              revision,
              start: stage.start,
              merged,
            });
          case 'evaluate':
            return staged(evaluateKey(batchId, revision), stage);
          case 'wait':
            return staged(waitKey(batchId, revision), stage);
          default:
            return stage satisfies never;
        }
      }
      const branch = remoteBranch(brewery, bottleBranch(batchId, repo));
      // A pull request that ended while its fix ran gets no push: the action ends with it.
      if (ended === true && !state.effects.has(effectKey.encode(pushed))) {
        return [pullRequestKey(batchId)];
      }
      const order =
        batch.repo === undefined
          ? { issue: batch.issue }
          : { issue: batch.issue, repo: batch.repo };
      // The change starts where a diff Taster's does; none before a start.
      const start = batch.starts?.[repo.toLowerCase()]?.commit;
      const paths = repository.sensitivePaths ?? [];
      // The tips other batches pushed to this branch name, with or without a pull request after.
      const pushedBefore = [...state.batches.keys()]
        .filter((id) => id !== batchId)
        .flatMap((id) => {
          const pushedTo = latestPush(state, id);
          return pushedTo?.branch === branch ? [pushedTo.commit] : [];
        });
      effects.set(effectKey.encode(pushed), {
        kind: 'push',
        repo,
        push: repository.push,
        revision,
        base: repository.base,
        branch,
        pushedBefore,
        ...(start === undefined
          ? {}
          : {
              change: {
                start,
                merged,
                paths,
                ...(repository.unmeasured === undefined
                  ? {}
                  : { unmeasured: repository.unmeasured }),
              },
            }),
        ...(previous === undefined ? {} : { previous }),
        ...(allowed === undefined ? {} : { allowed }),
      });
      const siblings = siblingSection(state, batchId, visibility, brewery);
      const brewed = brewedOf(batch);
      const partOf = partOfNamed(state, batch, repo, visibility);
      // Read as the body is written, from the tip it describes: a later round may add a file.
      const unmeasuredText = async (signal?: AbortSignal) => {
        if (start === undefined) return [];
        const commit = await repository.push.commit(revision, signal);
        const { files } = await changedUpTo(repository.push, commit, start, merged, signal);
        return files.filter((file) => isText(file) && !isMeasured(file));
      };
      // A skip with a note of its own, such as the documentation step's, was not for the plan.
      const testSteps = [...(batch.skipped ?? [])].filter((id) => !batch.skipNotes?.has(id));
      const asked = askedOf(state, batchId, repositories);
      const bound = options.recipes && recipesFor(options.recipes, state, batchId, repositories);
      const from = (key: BatchEffectKey): BodyFrom => ({
        unmeasuredText,
        order,
        asked,
        ...(partOf === undefined ? {} : { partOf }),
        reports: stepReports(batch, stepLensesOf(batch, bound)),
        isCommit: knownCommits(state, batchId),
        ...(batch.recipe === undefined ? {} : { recipe: batch.recipe.name }),
        ...(brewed === undefined ? {} : { brewed }),
        key,
        ...(siblings === undefined ? {} : { siblings }),
        // Only a batch that skipped a step for it: one that ran them before the plan could turn
        // them off says nothing of it.
        ...(batch.testFirstOff === undefined || batch.plan === undefined || testSteps.length === 0
          ? {}
          : {
              testFirstOff: {
                reason: batch.testFirstOff,
                stepId: batch.plan.stepId,
                skipped: testSteps,
              },
            }),
      });
      const opened = pullRequestKey(batchId);
      const first = PushResult.safeParse(recordedPushes(state, batchId)[0]);
      effects.set(effectKey.encode(opened), {
        kind: 'open',
        repo,
        request: { head: branch, base: repository.base },
        ...(first.success ? { pushed: first.data.commit } : {}),
        from: from(opened),
      });
      // A later round renders the body again once its push went, while the pull request is open.
      const url = openedPullRequest(state, batchId);
      const went = PushResult.safeParse(state.effects.get(effectKey.encode(pushed)));
      if (
        round === 1 ||
        ended === true ||
        url === undefined ||
        !went.success ||
        went.data.moved !== undefined ||
        went.data.gone === true
      ) {
        return [pushed, opened];
      }
      const body = bodyKey(batchId, round);
      effects.set(effectKey.encode(body), { kind: 'body', url, from: from(body) });
      return [pushed, opened, body];
    },
    target: {
      find: async (key, signal) => targetOf(effectOf(key)).find(key, signal),
      apply: async (key, signal) => targetOf(effectOf(key)).apply(key, signal),
    },
    ending: (state, { batchId, stepId }): Ending => {
      const planned = plan(state, batchId);
      if (planned.kind === 'fail')
        return { kind: 'failed', retryable: false, reason: planned.reason };
      if (planned.kind === 'blocked') {
        const { summary, refused, rejected } = planned;
        return {
          kind: 'blocked',
          blockerKind: 'environment',
          summary,
          ...(refused === undefined ? {} : { refused }),
          ...(rejected === undefined ? {} : { rejected }),
        };
      }
      const stage = stageOf(state, stepId, planned);
      if (stage.kind === 'ask') return { kind: 'needs_input', questions: stage.questions };
      if (stage.kind === 'wait') {
        const { message } = new AwaitsEvaluation(stage.issue);
        return { kind: 'failed', retryable: true, reason: message };
      }
      const url = openedPullRequest(state, batchId);
      if (url === undefined) {
        return {
          kind: 'failed',
          retryable: true,
          reason: `the ledger has no pull request of batch ${batchId}`,
        };
      }
      return { kind: 'succeeded', output: { pullRequest: url } };
    },
  };
};
