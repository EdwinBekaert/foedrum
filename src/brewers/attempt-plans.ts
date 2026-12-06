// The attempt plans' shell (#148, ADR 0059): for an attempt the driver started, it finds the brewer
// of its step in the recipe the attempt was scheduled under (ADR 0309), reads the brewer's inputs and makes the settings file's
// folder, then plans the attempt through attempt-plan.ts, which decides, in the session the driver
// recorded (ADR 0116).

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type RepositoryChecks, testChangedLine } from '../checks/gravity.ts';
import { redTestFiles } from '../checks/red-tests.ts';
import { checksEnv, setupRunOf } from '../checks/setup.ts';
import { stepTests } from '../checks/step-commits.ts';
import type { ReadTestMapAt } from '../checks/test-map.ts';
import type { AttemptRef } from '../engine/attempt-key.ts';
import { mergedBaseOnLine, mergeRouteOf, startMergeOf } from '../engine/base-merge.ts';
import type { Env } from '../engine/brewer-env.ts';
import type { AttemptLimits, AttemptStart } from '../engine/brewer-runner.ts';
import { checksInput } from '../engine/check-readings.ts';
import { claimOrderOf } from '../engine/claim-orders.ts';
import { earlierSectionsInput } from '../engine/earlier-sections.ts';
import {
  attemptRecipeOf,
  type Batch,
  roundRouteOf,
  type State,
  type Step,
} from '../engine/fold.ts';
import { UNREADABLE_FRONTMATTER, withoutHandover } from '../engine/handover.ts';
import { mutantRoundBefore, mutantRoundSinceMerge } from '../engine/mutant-rounds.ts';
import type { Approval } from '../engine/order-changes.ts';
import { planEntryText } from '../engine/plan-comment.ts';
import type { PlanRepository } from '../engine/plan-touches.ts';
import { MAX_INPUT_BYTES, type StepBrewer, type StepBrewers } from '../engine/recipe-files.ts';
import { releaseInput } from '../engine/release-input.ts';
import {
  afterDriverStop,
  afterLimitStop,
  afterOverrun,
  checkoutsOf,
  commentsHeardBy,
  heardKey,
  ranIn,
} from '../engine/session-resume.ts';
import { entryOf, type MapModules, manifestsAt, modulesOf } from '../engine/system-map.ts';
import { inCurrentRun, sameRepo } from '../engine/task-tree.ts';
import type { OrderComment, OrderIssue } from '../github/order-text.ts';
import { readOutDocFile } from '../platform/bounded-read.ts';
import { checksRunUnsandboxed } from '../platform/check-sandbox.ts';
import { messageOf } from '../platform/errors.ts';
import type { RepositorySetup } from '../schemas/brewery-config.ts';
import type { Event, HeardComments, WorktreeRef } from '../schemas/events.ts';
import type { HouseYeastSelection } from '../schemas/house-yeast.ts';
import type { ModelsConfig } from '../schemas/models.ts';
import {
  FINING,
  GAUGE,
  MUTANTS,
  OutDocFrontmatter,
  POLISHING,
  PULL_REQUEST,
  TASTING,
} from '../schemas/out-doc.ts';
import { PLAN } from '../schemas/plan.ts';
import { type Command, parseRule } from '../schemas/primitives.ts';
import { attemptBranch, ownRemote, stateWorktreePath } from '../workspace/attempt-worktrees.ts';
import { ancestryIn, inClone, isAncestorIn } from '../workspace/clone-git.ts';
import type { Git, GitOptions } from '../workspace/git.ts';
import {
  answersOf,
  attemptLimits,
  changeInput,
  changeStart,
  commitsOfLog,
  earlierFindingsInput,
  earlierRoundsOf,
  earlierRoundsOfSteps,
  failedCheckRouteOf,
  findingsRouteOf,
  groupOfStep,
  type InputRead,
  inputsOf,
  joinedRouteOf,
  keptMergeInput,
  keptOutDocOf,
  type LaterRound,
  type LeftOutCommit,
  LOG_COMMIT_MARK,
  leftOutInput,
  MAX_CHANGE_INPUT_BYTES,
  MAX_ROUTE_INPUT_BYTES,
  mergeBranchOf,
  metByRoute,
  noCommitAnswersOf,
  outDocCopyOf,
  type PlannedInput,
  planAttempt,
  planLensInputs,
  type RegressionTests,
  type Resumed,
  type Reviewed,
  retryInputOf,
  rewindNoteOf,
  roundBefore,
  routeInput,
  routeOf,
  scanRetryOf,
  settingsFileOf,
  startsAfterCommittedRound,
  startsAgainOf,
} from './attempt-plan.ts';
import type { ClaudeAttemptPlan, OutDocRead } from './claude-runner.ts';
import {
  blobTexts,
  breweryRules,
  changedFilesZ,
  type PickedRules,
  pickRules,
  type RuleSource,
  ruleBlobs,
} from './house-yeast.ts';
import type { PromptInput, RandomBytes } from './prompt.ts';
import { sendBackChecks } from './send-back.ts';

export interface AttemptPlansOptions {
  /** The folded state: the driver's, which has recorded the attempt's start and worktree. */
  state: () => State;
  /** The brewers of the recipes' steps (`loadRecipes`). */
  brewers: StepBrewers;
  models: ModelsConfig;
  /** The toolchain rules of a repository (`foedrum.jsonc`, ADR 0023). */
  repoTools: (repo: string) => readonly string[];
  /** A repository's setup (`foedrum.jsonc`), run before every attempt's brewer (ADR 0163). */
  repoSetup?: (repo: string) => RepositorySetup | undefined;
  /**
   * A repository's checks (`foedrum.jsonc`): the checks before the end of a brewer that asks for
   * them run those it has (ADR 0381).
   */
  repoChecks?: (repo: string) => RepositoryChecks | undefined;
  /** The step a recipe's red proof proves, whose test files those checks run (ADR 0381). */
  provenStep?: (recipe: string) => string | undefined;
  /** A repository's test line (`foedrum.jsonc`), for a brewer that asks for it (ADR 0376). */
  repoTestLine?: (repo: string) => Command | null | undefined;
  /** Whether the isolation level relies on Claude Code's sandbox (ADR 0010). */
  sandbox: boolean;
  /** The clone a repository's attempt worktrees are added to: the user's, or the managed one. */
  clone: (repo: string) => string;
  /**
   * The Brewery's repositories and the base each attempt starts from (`origin/<base>`): a plan's
   * paths are checked in each once it is done (ADR 0233).
   */
  repositories?: readonly { repo: string; base: string; description?: string }[];
  /**
   * Records a repository's system map entry at its base commit (ADR 0317), read when an attempt
   * that reads the repositories (its brewer names them, or its lenses review a plan, ADR 0312) is
   * planned and the base moved since the entry recorded.
   * Without it, the map is neither read nor recorded.
   */
  recordMap?: (event: Extract<Event, { type: 'system.mapped' }>) => void;
  /** Says why a repository's map was not read, so none was recorded and the next attempt tries it. */
  mapUnread?: (repo: string, reason: string) => void;
  /** A repository's test map at a commit, whose module names the map lists (ADR 0274). */
  testMapAt?: ReadTestMapAt;
  /**
   * Fetches a repository's clone through its worktree manager, when a plan's check finds no ref of
   * its base there (ADR 0233).
   */
  fetchBase?: (repo: string) => Promise<void>;
  /** The Brewery's work root (ADR 0037). */
  workRoot: string;
  /** The brewer's minimal base environment and the runner's forced variables (ADR 0028). */
  env: { base: Env; forced: Env };
  /** Default this process's. */
  platform?: NodeJS.Platform;
  /** The text of an order's issue, untrusted. */
  orderText: (order: Extract<InputRead, { kind: 'order' }>) => Promise<string>;
  /** The comments on an order's issues that reach its brewers, oldest first, untrusted (ADR 0333). */
  orderComments: (issues: readonly OrderIssue[]) => Promise<readonly OrderComment[]>;
  /**
   * When a claimed order's issue was last approved (ADR 0368), whose comments then reach its
   * brewers (ADR 0373); without it, none of that issue's comments do.
   */
  approval?: (batch: Batch) => Promise<Approval | undefined>;
  /**
   * Whether a resumed attempt opens as a person's session, which no prompt reaches: `foedrum resume`
   * of a running batch's (ADR 0127), which reads no comments (ADR 0338).
   */
  opensResumed?: boolean;
  /**
   * Reads the change a Taster that reviews a diff is given, in its worktree (ADR 0161); a plan
   * that needs it fails without it.
   */
  git?: Git;
  /**
   * The Brewery's house-yeast rule files, read with its files, and where a repository's own rules
   * are kept (`foedrum.jsonc`, ADR 0018): a brewer that asks for house yeast gets those that match
   * its change (ADR 0169).
   */
  houseYeast?: {
    files: readonly RuleSource[];
    keptIn: (repo: string) => 'repo' | 'brewery';
  };
  /** Default the file system's: `readOutDocFile` and a recursive `mkdir`. */
  files?: {
    read: (file: string, maxBytes: number, root: string) => OutDocRead;
    makeFolder: (path: string) => void;
  };
  random?: RandomBytes;
}

export interface AttemptPlans {
  /** The plan of an attempt the driver started; rejects when it cannot be made. */
  plan(attempt: AttemptStart): Promise<ClaudeAttemptPlan>;
  /** The limits of an attempt, from the brewer of its step in the recipe it was scheduled under (ADR 0309). */
  limits(ref: AttemptRef): AttemptLimits;
  /**
   * The out doc of the brewer of an attempt's step in the recipe it was scheduled under; undefined
   * without one (ADR 0081).
   */
  outDoc(attempt: AttemptRef): string | undefined;
}

/** The tools that run a command: a brewer without one cannot use an install (ADR 0163). */
const shellTools = new Set(['Bash', 'PowerShell']);

const realFiles = {
  read: readOutDocFile,
  makeFolder: (path: string) => {
    mkdirSync(path, { recursive: true });
  },
};

/** The attempt `ref` as the driver recorded its start; undefined before. */
const startedOf = (batch: Batch | undefined, ref: AttemptRef) => {
  const started = batch?.steps.get(ref.stepId)?.attempts.get(ref.attempt);
  return started?.phase === 'started' ? started : undefined;
};

/**
 * The worktree the attempt runs in, and the attempt that made it: the one the driver recorded when
 * it started the attempt, or for a resumed attempt with none of its own, the worktree of the
 * session it continues (ADR 0117); none before it started.
 */
const worktreeOf = (
  batch: Batch | undefined,
  ref: AttemptRef,
): { worktree: WorktreeRef; madeBy: AttemptRef } | undefined => {
  const started = startedOf(batch, ref);
  const step = batch?.steps.get(ref.stepId);
  const ran = started === undefined || step === undefined ? undefined : ranIn(step, started);
  if (started === undefined || ran === undefined) return undefined;
  // A resumed attempt runs where the driver recreated that worktree (ADR 0117).
  const path = started.session?.worktree ?? ran.worktree.path;
  return { worktree: { ...ran.worktree, path }, madeBy: { ...ref, attempt: ran.attempt } };
};

/** The highest comment id per issue that `inputs` hold; none without a comment (ADR 0338). */
const heardIn = (inputs: readonly PromptInput[]): HeardComments[] | undefined => {
  const heard = new Map<string, HeardComments>();
  for (const { source } of inputs) {
    if (source.kind !== 'comment') continue;
    const { repo, issue, comment: id } = source;
    const key = heardKey(source);
    if (id > (heard.get(key)?.id ?? 0)) heard.set(key, { repo, issue, id });
  }
  return heard.size === 0 ? undefined : [...heard.values()];
};

/** How many ranges of full shas a driver's plans keep the git answers of (ADR 1390d). */
const MAX_KEPT_RANGES = 8;

/** The answers git gave about one range: the change's log and diff, its files, the rules at its start. */
interface RangeReads {
  change?: Promise<[string, string]>;
  files?: Promise<string>;
  rules?: Promise<RuleSource[]>;
}

/** What an attempt without a brewer is limited to: the plan then fails it, before it runs. */
const noBrewer: AttemptLimits = { outDoc: { file: 'out.md', schema: OutDocFrontmatter } };

export function createAttemptPlans(options: AttemptPlansOptions): AttemptPlans {
  const { state, brewers, workRoot, platform = process.platform, files = realFiles } = options;

  // The brewer of an attempt's step in the recipe it was scheduled under, which the batch may have
  // left since (ADR 0309); in its batch's recipe for an attempt that recorded none, undefined without one.
  const brewerOf = (ref: AttemptRef) => {
    const recipe = attemptRecipeOf(state(), ref);
    return recipe === undefined ? undefined : brewers.find(recipe, ref.stepId);
  };

  // The out doc of an attempt's brewer in the recipe it was scheduled under, which the batch may
  // have left since (#657); in its batch's recipe for an attempt that recorded none.
  const outDocOf = (ref: AttemptRef) => brewerOf(ref)?.brewer.output.doc;

  /** An out doc as a later prompt reads it: without its handover, or why it cannot (ADR 0340). */
  const laterRead = (found: OutDocRead): OutDocRead => {
    if (found.kind !== 'text') return found;
    try {
      return { kind: 'text', text: withoutHandover(found.text) };
    } catch {
      return { kind: 'unread', reason: UNREADABLE_FRONTMATTER };
    }
  };

  /** The text of one input, untrusted. */
  const textOf = async (batch: Batch, { name, source, read }: PlannedInput): Promise<string> => {
    // A lens's text was read, and held to the limit, when the brewer loaded (ADR 0098).
    if (read.kind === 'text') return read.text;
    if (read.kind === 'order') {
      const text = await options.orderText(read);
      // Anyone who can file an issue writes its body: it gets the limit of an input file.
      if (Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES) {
        throw new Error(
          `the input "${name}" was not read: it is larger than ${MAX_INPUT_BYTES} bytes`,
        );
      }
      return text;
    }
    let file = files.read(read.path, MAX_INPUT_BYTES, read.root);
    if (file.kind === 'missing' && source.kind === 'out-doc') {
      // The batch's worktrees were cleaned: the state branch's worktree keeps the doc (ADR 0465).
      const stateRoot = stateWorktreePath(workRoot);
      file = files.read(
        join(stateRoot, keptOutDocOf(batch, source.step)),
        MAX_INPUT_BYTES,
        stateRoot,
      );
    }
    const found = source.kind === 'out-doc' || source.kind === 'plan' ? laterRead(file) : file;
    switch (found.kind) {
      case 'text':
        return found.text;
      case 'missing':
        throw new Error(`the input "${name}" was not read: it is missing`);
      case 'unread':
        throw new Error(`the input "${name}" was not read: ${found.reason}`);
      default: {
        const unhandled: never = found;
        throw new Error(`Unhandled read ${JSON.stringify(unhandled)}`);
      }
    }
  };

  /**
   * The comments that follow the order's body, each an input of its own under its name (ADR 0333):
   * on its issue, and for a claimed order on its Brewery issue once that is open. A claimed issue's
   * are those its approval approved, none without one (ADR 0373); a Brewery issue's its
   * maintainers'. With the body they are one input's worth of text, so a thread past it fails the
   * attempt rather than losing a decision.
   */
  const orderCommentsFor = async (
    name: string,
    batch: Batch,
    {
      body,
      heard,
    }: { body: string; heard?: never } | { body?: never; heard: ReadonlyMap<string, number> },
  ): Promise<PromptInput[]> => {
    const { issue, repo } = batch;
    const brewery = repo === undefined ? undefined : claimOrderOf(state(), batch.id).issue;
    const read = await options.orderComments([
      repo === undefined
        ? { issue }
        : { issue, repo, approved: (await options.approval?.(batch)) ?? null },
      ...(brewery === undefined ? [] : [{ issue: brewery }]),
    ]);
    // A resumed session holds what it was told: only what it was not counts, and is added.
    const comments =
      heard === undefined
        ? read
        : read.filter((comment) => comment.id > (heard.get(heardKey(comment)) ?? 0));
    const bytes = comments.reduce(
      (sum, { text }) => sum + Buffer.byteLength(text, 'utf8'),
      Buffer.byteLength(body ?? '', 'utf8'),
    );
    if (bytes > MAX_INPUT_BYTES) {
      const what =
        body === undefined
          ? `its ${comments.length} comments made since`
          : `its body and ${comments.length} comments`;
      throw new Error(
        `the input "${name}" was not read: ${what} are larger than ${MAX_INPUT_BYTES} bytes`,
      );
    }
    return comments.map(({ id, text, ...rest }) => ({
      name,
      source: { kind: 'comment', comment: id, ...rest },
      text,
    }));
  };

  /**
   * git in the clone of `repo`, never by discovery in a worktree, with no hook, external diff or
   * textconv a brewer could have planted there (ADR 0029, ADR 0096, ADR 0137): its stdout, or an
   * error that starts with `why` and names the call. With `keepCut`, the start of an output git
   * was stopped for past its limit.
   */
  const gitIn = (repo: string, why: string) => {
    if (options.git === undefined) throw new Error(`${why}: no git was given`);
    const git = inClone(options.git);
    const clone = options.clone(repo);
    return async (
      args: readonly string[],
      { keepCut = false, ...more }: GitOptions & { keepCut?: boolean } = {},
    ): Promise<string> => {
      const result = await git(clone, args, more);
      if (result.code === 0 || (keepCut && result.killed === 'too-much-output')) {
        return result.stdout;
      }
      const [said = ''] = result.stderr.trim().split('\n');
      throw new Error(`${why}: git ${args.join(' ')} exited with code ${result.code}: ${said}`);
    };
  };

  /**
   * What git answered about a range of full shas, kept so a group's Tasters at one tip read it once
   * (ADR 1390d): the answer of a question that names only full shas never changes, so no commit,
   * ref or clone state can make a kept one stale. The ranges last used stay, up to the bound; a
   * read that failed is not kept, so the next plan asks again. See docs/design/engine/git-use.md.
   */
  const reads = new Map<string, RangeReads>();
  const remembered = <Q extends keyof RangeReads>(
    repo: string,
    shas: readonly string[],
    question: Q,
    read: () => Required<RangeReads>[Q],
  ): Required<RangeReads>[Q] => {
    // A repository is named in any case, as `sameRepo` reads it; a sha and a name never hold the separator.
    const key = [repo.toLowerCase(), ...shas].join('\0');
    const kept: RangeReads = reads.get(key) ?? {};
    // Last used last, so the ranges the map drops are the first it holds.
    reads.delete(key);
    reads.set(key, kept);
    for (const oldest of reads.keys()) {
      if (reads.size <= MAX_KEPT_RANGES) break;
      reads.delete(oldest);
    }
    const found = kept[question];
    if (found !== undefined) return found as Required<RangeReads>[Q];
    const asked = read();
    kept[question] = asked;
    asked.catch(() => delete kept[question]);
    return asked;
  };

  /**
   * Each repository of the Brewery with the commit a plan's paths in it are checked at (ADR 0233):
   * the attempt's own at the commit its worktree started at, another at its base as its clone has
   * it. A base the clone has no ref of is fetched once, through its worktree manager; one that still
   * cannot be read is carried with why, which blocks only a plan that names its repository.
   */
  const planRepositories = async (
    worktree: { repo: string; commit: string } | undefined,
    checkouts: readonly { repo: string; commit: string }[] = [],
  ): Promise<PlanRepository[]> =>
    Promise.all(
      (options.repositories ?? []).map(async ({ repo, base }): Promise<PlanRepository> => {
        const clone = options.clone(repo);
        // The commit the attempt read it at: its worktree's, or its checkout's (ADR 0301).
        const ran = [...(worktree === undefined ? [] : [worktree]), ...checkouts].find((each) =>
          sameRepo(each.repo, repo),
        );
        if (ran !== undefined) return { repo, clone, commit: ran.commit };
        const read = gitIn(repo, `the base ${base} of ${repo} was not read`);
        const resolve = async () =>
          (await read(['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`])).trim();
        try {
          return { repo, clone, commit: await resolve() };
        } catch {
          // No ref of it yet: an attempt in that repository fetches, and none may have run.
        }
        try {
          await options.fetchBase?.(repo);
        } catch (error) {
          return {
            repo,
            clone,
            unread: `its base ${base} could not be fetched: ${messageOf(error)}`,
          };
        }
        try {
          return { repo, clone, commit: await resolve() };
        } catch (error) {
          return { repo, clone, unread: messageOf(error) };
        }
      }),
    );

  /**
   * Reads the system map again of each repository whose base commit is not the one its entry was
   * read at, and records it (ADR 0317). A base git cannot list, or was stopped or timed out on, is
   * recorded as nothing: `mapUnread` says why, and the next attempt that reads the map tries again.
   */
  const refreshMap = async (): Promise<void> => {
    const { git, recordMap } = options;
    if (git === undefined || recordMap === undefined) return;
    const read = manifestsAt(git);
    for (const at of await planRepositories(undefined)) {
      if (!('commit' in at) || state().systemMap.get(at.repo.toLowerCase())?.commit === at.commit) {
        continue;
      }
      let manifests: Awaited<ReturnType<typeof read>>;
      try {
        manifests = await read(at.clone, at.commit);
      } catch (error) {
        manifests = { again: messageOf(error) };
      }
      if ('again' in manifests) {
        options.mapUnread?.(at.repo, manifests.again);
        continue;
      }
      // A test map that cannot be read is a line of the entry, beside the manifests read.
      let modules: MapModules;
      try {
        modules = modulesOf(await options.testMapAt?.(at.repo, at.commit));
      } catch (error) {
        modules = { unread: messageOf(error) };
      }
      const entry = entryOf(manifests.files, modules, manifests.left);
      recordMap({ type: 'system.mapped', repo: at.repo, commit: at.commit, entry });
    }
  };

  /**
   * The change a Taster that reviews a diff is given (ADR 0161): the commits from `since` to `head`,
   * the commit its worktree started at, and their diff. Read in the repository's clone, never by
   * discovery in the worktree, with no hook, external diff or textconv a brewer could have planted
   * there (ADR 0029, ADR 0096, ADR 0137). A diff past git's output limit keeps its start, which the
   * input cuts anyway.
   */
  const changeFor = async (
    repo: string,
    since: string,
    head: string,
    regression: readonly RegressionTests[],
  ): Promise<PromptInput> => {
    const read = gitIn(repo, `the change since commit ${since} was not read`);
    const cut = { maxOutputBytes: 2 * MAX_CHANGE_INPUT_BYTES, keepCut: true };
    const [log, diff] = await remembered(
      repo,
      [since, head],
      'change',
      async (): Promise<[string, string]> => [
        // The first parents only: never the commits a merge of the base brought in (ADR 0164).
        await read(
          ['log', '--no-show-signature', '--first-parent', '--format=%h %s', `${since}..${head}`],
          cut,
        ),
        await read(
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
        ),
      ],
    );
    return changeInput(since, log, diff, regression);
  };

  /** Whether a commit is on the line to another in the clone of `repo`; throws when git cannot say. */
  const isAncestor =
    (repo: string) =>
    async (commit: string, of: string): Promise<boolean> => {
      if (options.git === undefined) throw new Error('the base the batch merged: no git');
      return isAncestorIn(options.git, options.clone(repo))(commit, of);
    };

  /**
   * Why commit `ancestor` is not on the line to `head` in the clone of `repo`: `off` when git says
   * it is not, or that git failed; undefined when it is.
   */
  const offLine = async (
    repo: string,
    ancestor: string,
    head: string,
    off: string,
  ): Promise<string | undefined> => {
    if (options.git === undefined) throw new Error('the change since the round before: no git');
    const answer = await ancestryIn(options.git, options.clone(repo))(ancestor, head);
    // Exit 1 alone says it is not an ancestor; any other end is git's failure (#506).
    if (typeof answer === 'boolean') return answer ? undefined : off;
    const { code, killed } = answer;
    return killed === undefined
      ? `git merge-base exited with code ${code}`
      : `git merge-base was killed (${killed})`;
  };

  /**
   * For a later round of a lens step that reviews a diff (ADR 0190): the change from the commit
   * the round before reviewed to `worktree`'s, read as the change is, and what the round is told.
   * Never a range that is not the round's own: none when that commit is not on the line to HEAD,
   * as after a rewind, or when the base `merged` since would bring what it added (ADR 0164).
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
   * For a later round of a lens step (ADR 0191): the earlier rounds' findings with their
   * dispositions, a blocked round's as its event records them (ADR 0423); none for a first round.
   */
  const earlierFindingsFor = (batch: Batch, ref: AttemptRef, of: Reviewed) => {
    const rounds = earlierRoundsOf(batch, ref);
    return rounds.length === 0 ? undefined : earlierFindingsInput(ref.stepId, rounds, of);
  };

  /**
   * For a Cellarman that writes the code again (ADR 0500): the commits of its earlier attempts in
   * the batch's current run that its branch, started at `own.commit`, does not hold, oldest first,
   * with their log and diff as git prints them; none when it holds the latest one's tip. A Gauger
   * round starts it at the Gauger's tip, so those attempts' code is off the branch (ADR 0358). Each
   * attempt's own line from where it started to its tip, never a base merge or what it brought in
   * (ADR 0164), read in the clone.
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
   * The inputs of a Cellarman that writes the code again after a Gauger round (ADR 0500): the
   * commits that round left off its branch, and the findings of every earlier round of the
   * Tasters whose findings went back to it, in the batch's current run; none when no commit was
   * left out. `tastersOf` gives the Taster steps a route from a step stands for: a parallel
   * group's route comes from its first blocked child, so it stands for every Taster of the group
   * (ADR 0349), and none for a step that is no Taster.
   */
  const writesAgainInputs = async (
    batch: Batch,
    step: Step,
    ref: AttemptRef,
    own: WorktreeRef,
    tastersOf: (stepId: string) => readonly string[],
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
    const rounds = earlierRoundsOfSteps(batch, [...tasters]);
    // Named for the steps whose rounds they are (a person's review round is of the step it went
    // back from), not for this step.
    const named = new Set(rounds.map(({ step: round }) => round.slice(0, round.lastIndexOf('#'))));
    return [
      ...(rounds.length === 0 ? [] : [earlierFindingsInput([...named].join(', '), rounds)]),
      leftOutInput(left.commits, left.diffs, ref.stepId),
    ];
  };

  /**
   * The house-yeast rules for an attempt with `stepLenses` in `repo`, whose change runs from
   * `since` to `head` (ADR 0169): the rules each lens would get apart, each once (ADR 0220), or
   * with no lens those of every lens (ADR 0268): the Brewery's, and the repository's, from the Brewery or with git in the
   * clone at `since`, so the batch's own commits never add or remove one. The files the change
   * touched are read in the clone too; with no `since`, it touched none.
   */
  const houseYeastFor = async (
    repo: string,
    since: string | undefined,
    head: string,
    stepLenses: readonly string[],
    houseYeast: NonNullable<AttemptPlansOptions['houseYeast']>,
  ): Promise<PickedRules> => {
    const keptIn = houseYeast.keptIn(repo);
    const fromBrewery = breweryRules(houseYeast.files, repo, keptIn);
    // A brewer with no lens writes the change: it follows every lens's rules (ADR 0268).
    const lens = stepLenses.length === 0 ? { everyLens: true } : { lenses: stepLenses };
    // Before an attempt recorded where the batch started, nothing changed, and no commit holds
    // the repository's own rules.
    if (since === undefined) return pickRules(fromBrewery, { files: [], ...lens });
    const why = `the house-yeast rules of ${repo} were not read`;
    const read = gitIn(repo, why);
    // A Taster of a plan reads no change, at the commit its worktree holds (ADR 0312).
    const changed =
      since === head
        ? ''
        : await remembered(repo, [since, head], 'files', () =>
            read([
              '-c',
              'core.quotePath=false',
              'diff',
              '--name-status',
              '-z',
              '--no-color',
              '--no-ext-diff',
              since,
              head,
            ]),
          );
    const repository =
      keptIn === 'brewery'
        ? fromBrewery.repository
        : await remembered(repo, [since], 'rules', () => rulesAt(read, why, since));
    const change = { files: changedFilesZ(changed), ...lens };
    return pickRules({ brewery: fromBrewery.brewery, repository }, change);
  };

  /** The rule files of `.foedrum/house-yeast/` at commit `at`, read with `read` (ADR 0169). */
  const rulesAt = async (
    read: ReturnType<typeof gitIn>,
    why: string,
    at: string,
  ): Promise<RuleSource[]> => {
    const blobs = ruleBlobs(await read(['ls-tree', '-z', at, '--', '.foedrum/house-yeast/']));
    if (blobs.length === 0) return [];
    const batch = await read(['cat-file', '--batch'], {
      stdin: `${blobs.map(({ blob }) => blob).join('\n')}\n`,
      // One byte past the limit, and kept when git is stopped there, so the check below says so.
      maxOutputBytes: MAX_INPUT_BYTES + 1,
      keepCut: true,
    });
    // The rules are one input's worth of text, as a file input is (ADR 0059).
    if (Buffer.byteLength(batch, 'utf8') > MAX_INPUT_BYTES) {
      throw new Error(`${why}: they are larger than ${MAX_INPUT_BYTES} bytes`);
    }
    try {
      return blobTexts(blobs, batch);
    } catch (error) {
      throw new Error(`${why}: ${messageOf(error)}`);
    }
  };

  /**
   * The inputs of a fresh attempt `ref` of `found`, in `worktree`: its brewer's, then for a Taster
   * that reviews a diff where the change starts (ADR 0161), then for a later round of a Taster's
   * step the earlier rounds' findings with their dispositions (ADR 0191), then for a brewer that
   * asks for house yeast the rules that match its change (ADR 0169), then the answers to its step's
   * questions,
   * then what sent it back when a route scheduled it or the attempt it continues (ADR 0128,
   * ADR 0325), and last, for a retry after the
   * secret scan failed the attempt before it, why (ADR 0187). With the rules it was given.
   */
  const inputsFor = async (
    batch: Batch,
    ref: AttemptRef,
    found: StepBrewer,
    worktree: WorktreeRef | { path: string },
    checkouts?: readonly { repo: string; path: string }[],
  ): Promise<{
    inputs: PromptInput[];
    houseYeast?: HouseYeastSelection;
    laterRound?: LaterRound;
    earlierFindings?: Reviewed;
    writesAgain?: true;
  }> => {
    // The recipe this attempt brews; an earlier attempt's out doc is named by its own (ADR 0309).
    const recipe = attemptRecipeOf(state(), ref) ?? '';
    const stepBrewer = (id: string, attempt?: number) =>
      brewers.find(
        attempt === undefined
          ? recipe
          : (attemptRecipeOf(state(), { batchId: batch.id, stepId: id, attempt }) ?? ''),
        id,
      );
    // A Brewery order's folder of checkouts is no repository's, and holds each one (ADR 0301).
    const own = 'repo' in worktree ? worktree : undefined;
    const stepLenses = found.together ?? (found.lens === undefined ? [] : [found.lens]);
    // A step whose lenses review a plan reads the batch's latest plan and the repositories, where
    // a step of a diff reads the change (ADR 0312).
    const planLens = stepLenses[0]?.startsWith('plan/') === true;
    // The system map, read again where a base moved, when the step reads the repositories (ADR 0317).
    if (planLens || found.brewer.inputs.some(({ from }) => from === 'repositories')) {
      await refreshMap();
    }
    const repositories = {
      repositories: options.repositories ?? [],
      map: state().systemMap,
      own: own?.repo,
      ...(checkouts === undefined ? {} : { checkouts }),
    };
    // A sub-order's plan entry, read from its parent's recorded plan when its brewer asks (ADR 0290).
    const asks = found.brewer.inputs.some(({ from }) => from === 'plan-entry');
    const entry = asks && batch.plan !== undefined ? planEntryText(state(), batch.plan) : undefined;
    // The releases a sub-order waited for, from the recorded releases when its brewer asks (ADR 0291).
    const asksRelease = found.brewer.inputs.some(({ from }) => from === 'release');
    const release = asksRelease ? releaseInput(state(), batch) : undefined;
    // The checks that ran on the commit the attempt starts at, when its brewer asks (ADR 0308).
    const asksChecks = found.brewer.inputs.some(({ from }) => from === 'checks');
    const checks = asksChecks ? checksInput(state(), batch, own?.commit) : undefined;
    // The sections an earlier attempt of this step wrote, read only by a brewer that asks (ADR 0353).
    const earlierSections = earlierSectionsInput(batch, ref.stepId, ref.attempt);
    // The test line of the attempt's own repository, read only by a brewer that asks (ADR 0376).
    const asksTestLine = found.brewer.inputs.some(({ from }) => from === 'test-line');
    const command =
      asksTestLine && own !== undefined ? options.repoTestLine?.(own.repo) : undefined;
    const testLine =
      own === undefined || command === undefined || command === null
        ? undefined
        : { repo: own.repo, command };
    // After a merge of the base on the line to the attempt's head, the batch's own change starts
    // at the base it merged (ADR 0164, ADR 0452). An attempt that commits has its branch for head,
    // since it merges the base at its start, after the commit it starts at; any other reads that commit.
    const merged =
      own === undefined
        ? undefined
        : await mergedBaseOnLine(state(), batch.id, {
            head:
              found.brewer.produces === 'commits' ? `refs/heads/${attemptBranch(ref)}` : own.commit,
            isAncestor: isAncestor(own.repo),
          });
    const start = own === undefined ? undefined : (merged ?? changeStart(batch, own.repo));
    // The testChanged line from where the change starts, as a check step's first green runs it
    // (ADR 0417); a later green reads from the tree an earlier green passed (ADR 1477).
    const asksChanged = found.brewer.inputs.some(({ from }) => from === 'test-changed');
    const changed = asksChanged && own !== undefined ? options.repoChecks?.(own.repo) : undefined;
    const testChanged =
      own === undefined || start === undefined || changed?.testChanged === undefined
        ? undefined
        : {
            repo: own.repo,
            base: start,
            line: testChangedLine(changed.testChanged, platform, start),
          };
    // A step a findings route sent back corrects the plan they name, as a chosen step does (ADR 0318),
    // and a fresh retry of it too (ADR 0325).
    const routedStep = batch.steps.get(ref.stepId);
    const routed = routedStep === undefined ? undefined : roundRouteOf(routedStep, ref.attempt);
    const planned = inputsOf(
      found.brewer.inputs,
      batch,
      stepBrewer,
      worktree.path,
      found.lenses,
      repositories,
      found.choices,
      found.chosenBy !== undefined || routed?.why === 'findings',
      entry,
      release,
      (id) => brewers.has(recipe, id),
      checks,
      claimOrderOf(state(), batch.id).issue,
      earlierSections,
      testLine,
      testChanged,
    );
    // A step's lenses together share one folder (ADR 0143, ADR 0220).
    const diffLens = stepLenses[0]?.startsWith('diff/') === true;
    const inputs: PromptInput[] = [];
    for (const input of [
      ...planned,
      ...(planLens ? planLensInputs(batch, stepBrewer, repositories, found.choices) : []),
    ]) {
      const text = await textOf(batch, input);
      inputs.push({ name: input.name, source: input.source, text });
      if (input.read.kind === 'order') {
        inputs.push(...(await orderCommentsFor(input.name, batch, { body: text })));
      }
    }
    // A Finer simplifies the change, and Brett mutates it, so each reads it as a Taster of a diff
    // does (ADR 0166, ADR 0311). Brett after a Taster's round reads only the change since the
    // commit the Brett attempt before it tested (ADR 0441), the whole change when the base was
    // merged in since (ADR 0488).
    const mutating = found.brewer.output.schema === MUTANTS;
    const mutantRound =
      own === undefined || !mutating
        ? undefined
        : await mutantRoundSinceMerge(
            mutantRoundBefore(state(), ref),
            merged,
            isAncestor(own.repo),
          );
    // The fine and the polish read the batch's whole change, the polish to list every round's
    // changes and removed checks in its out doc (ADR 1510).
    const finer = found.brewer.output.schema === FINING || found.brewer.output.schema === POLISHING;
    const since = diffLens || finer || mutating ? (mutantRound?.commit ?? start) : undefined;
    let laterRound: LaterRound | undefined;
    if (since !== undefined && own !== undefined) {
      // The regression tests the batch's steps named, for the test-design lens (ADR 0170).
      const regression = [...batch.steps.keys()].flatMap((step) => {
        const names = stepTests(batch, step)?.regressionTests ?? [];
        return names.length === 0 ? [] : [{ step, names }];
      });
      inputs.push(await changeFor(own.repo, since, own.commit, regression));
      // A later round of a lens step reviews the change since the round before (ADR 0190).
      if (diffLens) {
        const round = await roundFor(batch, ref, own, merged);
        if (round.input !== undefined) inputs.push(round.input);
        laterRound = round.laterRound;
      }
    }
    // A later round of a Taster's step gets what the earlier rounds found (ADR 0191).
    const reviews: Reviewed = planLens ? 'plan' : 'change';
    const earlier =
      found.brewer.output.schema === TASTING ? earlierFindingsFor(batch, ref, reviews) : undefined;
    if (earlier !== undefined) inputs.push(earlier);
    // A Cellarman that writes the code again after a Gauger round is given the commits that round
    // left off its branch, and the findings of the Tasters whose findings went back to it (ADR 0500).
    const rewrite =
      own !== undefined && routedStep !== undefined && found.brewer.output.schema === PULL_REQUEST
        ? await writesAgainInputs(batch, routedStep, ref, own, (id) => {
            const isTaster = (of: string) => stepBrewer(of)?.brewer.output.schema === TASTING;
            if (!isTaster(id)) return [];
            const group = groupOfStep(stepBrewer(id))?.group;
            return group === undefined
              ? [id]
              : [...batch.steps.keys()].filter(
                  (of) => isTaster(of) && groupOfStep(stepBrewer(of))?.group === group,
                );
          })
        : [];
    inputs.push(...rewrite);
    // Only where the driver gives the Brewery's rules: serve always does (ADR 0169).
    const { houseYeast } = options;
    const rules =
      found.brewer.houseYeast && houseYeast !== undefined && own !== undefined
        ? await houseYeastFor(
            own.repo,
            planLens ? own.commit : start,
            own.commit,
            stepLenses,
            houseYeast,
          )
        : undefined;
    if (rules !== undefined) inputs.push(...rules.inputs);
    const again = startsAgainOf(batch, ref);
    if (again !== undefined) inputs.push(again);
    const answers = answersOf(batch, ref.stepId);
    if (answers !== undefined) inputs.push(answers);
    const route = routeOf(
      batch,
      ref,
      (id, attempt) => stepBrewer(id, attempt)?.brewer.output.doc,
      (of) => startMergeOf(state(), of),
      // The other children of a group's round back (ADR 0349).
      (id, attempt) => groupOfStep(stepBrewer(id, attempt)),
      // A brewer the tests guard binds reads the findings on the Gauger's tests as answered (ADR 0528).
      found.brewer.guards.includes('testsUnchanged'),
    );
    if (route !== undefined) {
      const { outDoc } = route;
      const read =
        outDoc === undefined
          ? undefined
          : laterRead(files.read(outDoc.path, MAX_INPUT_BYTES, outDoc.root));
      inputs.push(routeInput(route, read));
    }
    // A findings round of a review round takes on the reviews recorded while it brewed, with the
    // Taster's findings its route input holds (ADR 0534); a review round's own route input names them.
    const joined = route?.source.why === 'findings' ? joinedRouteOf(batch, ref, true) : undefined;
    if (joined !== undefined) inputs.push(routeInput(joined));
    // What a person wants from the step they rewound the batch to (ADR 0470).
    const rewound = rewindNoteOf(batch, ref);
    if (rewound !== undefined) inputs.push(rewound);
    // Its commits are gone: it writes what the scan named another way (ADR 0187).
    const scanned = scanRetryOf(batch, ref);
    if (scanned !== undefined) inputs.push(scanned);
    // Any other failure: its reason, which only the engine may know (ADR 0248).
    const failed = retryInputOf(batch, ref);
    if (failed !== undefined) inputs.push(failed);
    return {
      inputs,
      ...(rules === undefined ? {} : { houseYeast: rules.record }),
      ...(laterRound === undefined ? {} : { laterRound }),
      ...(earlier === undefined ? {} : { earlierFindings: reviews }),
      ...(rewrite.length === 0 ? {} : { writesAgain: true as const }),
    };
  };

  return {
    plan: async ({ ref }) => {
      const { batchId, stepId, attempt } = ref;
      const batch = state().batches.get(batchId);
      const ranIn = worktreeOf(batch, ref);
      const started = startedOf(batch, ref);
      const session = started?.session;
      // A Brewery order's read-only attempt runs in its folder of checkouts, of every repository
      // and of none its own (ADR 0301).
      const step = batch?.steps.get(stepId);
      const checkouts =
        step === undefined || session === undefined
          ? undefined
          : checkoutsOf(step, session.id)?.checkouts;
      const inFolder = checkouts !== undefined;
      if (batch === undefined || (ranIn === undefined && !inFolder)) {
        throw new Error(`attempt ${stepId}#${attempt} of batch ${batchId} has no worktree`);
      }
      if (session === undefined) {
        throw new Error(`attempt ${stepId}#${attempt} of batch ${batchId} has no session`);
      }
      const own = ranIn?.worktree;
      const worktree = own ?? { path: session.worktree };
      const recipe = attemptRecipeOf(state(), ref) ?? '';
      const found = brewers.find(recipe, stepId);
      if (found === undefined) throw new Error(`recipe ${recipe} has no step ${stepId}`);
      // A resumed session holds the inputs its first attempt read and the answers of the rounds
      // before, so an answered attempt gets this round's alone (ADR 0118). Only a retry or an
      // answered attempt resumes one, which no route scheduled (ADR 0117).
      const answered = started?.answered === true;
      // A retry after a turn overrun finishes the work with the out doc it left (ADR 0175).
      const overran = afterOverrun(batch, ref);
      const resumes: Resumed | undefined =
        session.resumes === undefined
          ? undefined
          : answered
            ? 'answered'
            : overran
              ? 'turns'
              : 'retry';
      // So does a retry after a deadline, a hung process or a stopped driver, which killed the run
      // (ADR 0457, ADR 0529).
      const outDocFrom =
        resumes === 'turns' ||
        (resumes !== undefined && (afterLimitStop(batch, ref) || afterDriverStop(batch, ref)))
          ? outDocCopyOf(settingsFileOf(workRoot, { ...ref, attempt: attempt - 1 }))
          : undefined;
      // A retry's session is told why the attempt before it failed (ADR 0248).
      const latest = answered ? answersOf(batch, stepId, 'latest') : retryInputOf(batch, ref);
      // A resumed fix is told the files its kept merge still has unmerged (ADR 0244).
      const merging = mergeRouteOf(batch, ref);
      const kept =
        resumes === undefined || merging === undefined
          ? undefined
          : keptMergeInput(
              startMergeOf(state(), ref),
              mergeBranchOf(batch, merging),
              stepId,
              metByRoute(batch, stepId),
            );
      // A resumed session reads no inputs again, but hears the comments made since it last read
      // them, when any prompt reaches it and it reads the order at all (ADR 0338).
      const orderInput = found.brewer.inputs.find(({ from }) => from === 'order');
      const hears =
        resumes !== undefined &&
        step !== undefined &&
        orderInput !== undefined &&
        options.opensResumed !== true;
      const since = hears
        ? await orderCommentsFor(orderInput.name, batch, {
            heard: commentsHeardBy(step, session.id),
          })
        : [];
      // A review the round took on in this attempt (ADR 0534), which its session did not read.
      const joined = joinedRouteOf(batch, ref);
      const { inputs, houseYeast, laterRound, earlierFindings, writesAgain } =
        resumes === undefined
          ? await inputsFor(batch, ref, found, worktree, checkouts)
          : {
              inputs: [
                latest,
                kept,
                joined === undefined ? undefined : routeInput(joined),
                ...since,
              ].filter((input) => input !== undefined),
            };
      const commentsHeard = heardIn(inputs);
      const settingsFile = settingsFileOf(workRoot, ref);
      files.makeFolder(dirname(settingsFile));
      const planned = planAttempt({
        brewer: found.brewer,
        instructions: found.instructions,
        worktree: worktree.path,
        inputs,
        models: options.models,
        repoTools: own === undefined ? [] : options.repoTools(own.repo),
        sandbox: options.sandbox,
        settingsFile,
        sessionId: session.id,
        ...(resumes === undefined ? {} : { resumes }),
        ...(outDocFrom === undefined ? {} : { outDocFrom }),
        ...(laterRound === undefined ? {} : { laterRound }),
        ...(earlierFindings === undefined ? {} : { earlierFindings }),
        ...(writesAgain === undefined ? {} : { writesAgain }),
        ...(found.interactive === undefined ? {} : { interactive: found.interactive }),
        ...(found.together === undefined ? {} : { together: found.together }),
        env: { ...options.env, platform },
        ...(options.random === undefined ? {} : { random: options.random }),
      });
      // The rules it was given go with its end onto its step.finished (ADR 0169).
      const plan = {
        ...planned,
        ...(houseYeast === undefined ? {} : { houseYeast }),
        ...(commentsHeard === undefined ? {} : { commentsHeard }),
      };
      // Every attempt's worktree gets its repository's dependencies before the brewer starts: a
      // resumed one too, since the driver may have added its worktree again. Not for a brewer
      // that cannot run a command, such as a read-only Taster: it could not use them (ADR 0163).
      const shell = plan.permissions.allow.some((rule) => shellTools.has(parseRule(rule).tool));
      const setup = shell && own !== undefined ? options.repoSetup?.(own.repo) : undefined;
      const prepared =
        setup === undefined || started === undefined
          ? plan
          : {
              ...plan,
              setup: {
                run: setupRunOf(setup, platform),
                deadlineAt: started.deadlineAt,
                env: checksEnv(options.env, platform),
              },
            };
      // A Taster of a change reviewed its worktree's head; a plan lens's reviewed a plan (ADR 0312).
      const [lens] = found.together ?? (found.lens === undefined ? [] : [found.lens]);
      const reviewsHead =
        found.brewer.output.schema === TASTING && lens?.startsWith('plan/') !== true;
      const checked =
        found.brewer.output.schema === PLAN
          ? {
              ...prepared,
              touches: await planRepositories(own, own === undefined ? checkouts : []),
            }
          : reviewsHead && own !== undefined
            ? // Its findings are checked at the head it reviewed, in its clone (ADR 0421).
              { ...prepared, reviewed: { clone: options.clone(own.repo), commit: own.commit } }
            : prepared;
      if (found.brewer.produces !== 'commits') return checked;
      // Its commits are counted on its branch in the clone, built from the attempt that made the
      // worktree as the worktree's is, never from the recorded branch or the worktree's own git
      // files (ADR 0037, ADR 0117).
      if (own === undefined || ranIn === undefined) {
        throw new Error(
          `attempt ${stepId}#${attempt} of batch ${batchId} commits in no repository`,
        );
      }
      const commits = { clone: options.clone(own.repo), branch: attemptBranch(ranIn.madeBy) };
      // In a batch that waited for a release, the lockfiles its commits leave behind are refreshed
      // in the setup's sandbox and environment once it succeeds (ADR 0412).
      const committed =
        started === undefined || releaseInput(state(), batch) === undefined
          ? { ...checked, commits }
          : {
              ...checked,
              commits,
              refresh: {
                own: ownRemote(workRoot, own.repo),
                deadlineAt: started.deadlineAt,
                env: checksEnv(options.env, platform),
                unsandboxed: checksRunUnsandboxed(platform),
              },
            };
      // A brewer that writes code runs the repository's quick checks before its end, and is sent
      // back once on a failure (ADR 0381).
      const repoChecks =
        found.brewer.checksBeforeEnd === true ? options.repoChecks?.(own.repo) : undefined;
      if (repoChecks === undefined || started === undefined) return committed;
      const redTests =
        options.git === undefined || options.testMapAt === undefined
          ? []
          : await redTestFiles({
              git: options.git,
              clone: commits.clone,
              head: `refs/heads/${commits.branch}`,
              testMap: options.testMapAt,
              state: state(),
              batch,
              repo: own.repo,
              of: options.provenStep?.(recipe),
              platform,
            });
      const sendBack = {
        checks: sendBackChecks(repoChecks, platform),
        redTests,
        deadlineAt: started.deadlineAt,
        env: checksEnv(options.env, platform),
        unsandboxed: checksRunUnsandboxed(platform),
      };
      return { ...committed, sendBack };
    },
    limits: (ref) => {
      const found = brewerOf(ref);
      if (found === undefined) return noBrewer;
      // The commit its worktree started at, which a done of a brewer that commits needs one after.
      const batch = state().batches.get(ref.batchId);
      const start = worktreeOf(batch, ref)?.worktree.commit;
      const lenses = found.together ?? (found.lens === undefined ? undefined : [found.lens]);
      const choices = found.choices?.map(({ name }) => name);
      const findingsRoute =
        batch &&
        findingsRouteOf(batch, ref, (stepId, attempt) =>
          groupOfStep(brewerOf({ batchId: ref.batchId, stepId, attempt })),
        );
      // The Cellarman's, the brewer whose out doc is the pull request's and who holds the tests
      // guard, round with no commit may go on after a Gauger round that committed and after the
      // first failure of a check on its tree (ADR 1415).
      const cellarman =
        found.brewer.output.schema === PULL_REQUEST &&
        found.brewer.guards.includes('testsUnchanged')
          ? batch
          : undefined;
      const gauger = (stepId: string, attempt: number) =>
        brewerOf({ batchId: ref.batchId, stepId, attempt })?.brewer.output.schema === GAUGE;
      const failedCheck = cellarman && failedCheckRouteOf(cellarman, ref);
      return {
        ...attemptLimits(found.brewer, start, found.blocking, lenses, choices),
        ...(batch === undefined || findingsRoute === undefined
          ? {}
          : { findingsRoute, answers: noCommitAnswersOf(batch, ref) }),
        ...(failedCheck
          ? { findingsRoute: failedCheck, answers: ['not-this-changes' as const] }
          : {}),
        ...(cellarman && startsAfterCommittedRound(cellarman, ref, gauger)
          ? { afterCommittedRound: true as const }
          : {}),
      };
    },
    outDoc: outDocOf,
  };
}
