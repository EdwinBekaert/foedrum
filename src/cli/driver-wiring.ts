// The wiring a driver on the real machine runs on, shared by `foedrum serve` and `foedrum brew`:
// under a lock the caller took, the store, the state branch, the worktrees, GitHub, the effects,
// the plans, the check runner and the driver with the real runner. Each caller says which batches
// its driver takes. The rules are docs/design/engine/drivers.md's.

import { dirname, join } from 'node:path';
import { adrListReader } from '../brewers/adr-list-at.ts';
import type { AgentProgram } from '../brewers/agent.ts';
import { newSessionId, programFor, programOf } from '../brewers/agents.ts';
import { createAttemptPlans } from '../brewers/attempt-plans.ts';
import { attemptSettingsCleaner } from '../brewers/attempt-settings-cleanup.ts';
import { claudeAgent } from '../brewers/claude/agent.ts';
import { olderTestsReader } from '../brewers/older-tests-at.ts';
import { brewerSanitizer } from '../brewers/sanitizer-run.ts';
import { type CheckTree, createCheckRunner, type SentBack } from '../checks/check-runner.ts';
import { docsPartReader, markDocsFindings } from '../checks/docs-findings.ts';
import { docsGuarded } from '../checks/docs-guard.ts';
import { markGaugerFindings } from '../checks/kept-findings.ts';
import { keptTestsReader } from '../checks/kept-tests-read.ts';
import { mutated } from '../checks/mutant-run.ts';
import { checksEnv } from '../checks/setup.ts';
import { surveyed } from '../checks/survey.ts';
import { claimed as survivorClaims } from '../checks/survivor-claims.ts';
import { addedUnmeasured, sensitivePathsOf, startRefusal, testMaps } from '../checks/test-map.ts';
import { guardTests } from '../checks/tests-guard.ts';
import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import { oneCallerAt } from '../engine/audits-worktree.ts';
import { baseConflictEffects } from '../engine/base-check.ts';
import type { BrewerRunner, RunningAttempt } from '../engine/brewer-runner.ts';
import { breweryCloseEffects } from '../engine/brewery-closes.ts';
import { checksRerunEffects } from '../engine/checks-rerun.ts';
import { claimEffects } from '../engine/claim-effects.ts';
import { breweryIssueOf } from '../engine/claim-order-of.ts';
import { createCommandLog } from '../engine/command-log.ts';
import { createDocsSkip } from '../engine/docs-step.ts';
import {
  attemptOf,
  type Doing,
  type Driver,
  type DriverActions,
  type DriverNotice,
  isOver,
  openDriver,
  type RepositoryWorktrees,
} from '../engine/driver.ts';
import { type DriverLock, driverRuns } from '../engine/driver-lock.ts';
import { combineEffects, keyOwners } from '../engine/effects.ts';
import { evaluationHost } from '../engine/evaluation-host.ts';
import type { EventStore, LoopPart } from '../engine/event-store.ts';
import { attemptRecipeOf, batchOf, type State, type Taught } from '../engine/fold.ts';
import { gaugerInRecipe } from '../engine/guard-refusal.ts';
import { guestBriefEffects } from '../engine/guest-brief.ts';
import { createBumpCheck } from '../engine/guest-tasting.ts';
import { type Claimant, type ClaimHost, same } from '../engine/issue-claims.ts';
import { keepOutDocs, markOutDocs } from '../engine/kept-out-docs.ts';
import { laneLabelEffects } from '../engine/lane-labels.ts';
import {
  type BaseFiles,
  type LearningChanges,
  planLearningChanges,
} from '../engine/learning-changes.ts';
import {
  type LearningBases,
  type LearningDestination,
  learningPullRequestActions,
  shown,
} from '../engine/learning-pull-requests.ts';
import { mergeAfterEffects } from '../engine/merge-after.ts';
import { mergeBriefEffects } from '../engine/merge-brief-post.ts';
import { mutantsCapEffects } from '../engine/mutants-cap.ts';
import { createOrderCheck, type OrderCheck } from '../engine/order-changes.ts';
import { createOrderSecretGate, type OrderSanitizer } from '../engine/order-secrets.ts';
import { scoutSkipOf } from '../engine/outside-questions.ts';
import { pilotActions, pilotTrialOf } from '../engine/pilot-actions.ts';
import { planCommentOf, planEffects } from '../engine/plan-comment.ts';
import { planIssueEffects } from '../engine/plan-issues.ts';
import { preExistingIssueEffects } from '../engine/pre-existing-issues.ts';
import { type PullRequestRepository, pullRequestActions } from '../engine/pull-request-actions.ts';
import { createPullRequestHeadCheck } from '../engine/pull-request-claims.ts';
import { rackActions, withLearning, withPilot, withRack, withStocktake } from '../engine/rack.ts';
import { readyForReviewEffects } from '../engine/ready-for-review.ts';
import { recipeLabelEffects } from '../engine/recipe-label.ts';
import { writingBrewerOf } from '../engine/recipe-writer.ts';
import type { Asked, Recipes } from '../engine/recipes.ts';
import { ownRepoOf, repositoryOf } from '../engine/repository-of.ts';
import { reviewReplyEffects } from '../engine/review-reply.ts';
import { askedOf, recipesFor } from '../engine/shelf.ts';
import { siblingEffects, type VisibilityOf } from '../engine/sibling-pull-requests.ts';
import { StateBranchStopError } from '../engine/state-branch.ts';
import { STATE_BRANCH, type StartResult } from '../engine/state-branch-git.ts';
import { statusEffects } from '../engine/status-comment.ts';
import { stepRunner } from '../engine/step-runner.ts';
import { AUDITS_BRANCH, findingsPathOf, stocktakePlan } from '../engine/stocktake.ts';
import { stocktakeActions } from '../engine/stocktake-actions.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { testRunOwner, testRunsHeld } from '../engine/test-run-slots.ts';
import { verdictEffects } from '../engine/verdict-post.ts';
import { githubChecksRerun } from '../github/checks.ts';
import { githubClaimHost } from '../github/claims.ts';
import { createGitHubClient, type GitHubClient } from '../github/client.ts';
import { githubLogin } from '../github/login.ts';
import { githubIssueMarks } from '../github/marks.ts';
import { githubOpenPullRequests } from '../github/open-pull-requests.ts';
import {
  githubOrderActivity,
  githubOrderApproval,
  githubOrderTitle,
} from '../github/order-activity.ts';
import { githubOrderEdit } from '../github/order-edit.ts';
import { githubOrderParts } from '../github/order-parts.ts';
import { githubOrderComments, githubOrderText } from '../github/order-text.ts';
import {
  githubBumpReads,
  githubPullRequestDrafts,
  githubPullRequestFiles,
  githubPullRequestReads,
  githubPullRequests,
} from '../github/pull-requests.ts';
import { createGitHubReads, type GitHubReads } from '../github/reads.ts';
import { repositoryVisibilities } from '../github/repository-visibility.ts';
import { githubReviewThreads } from '../github/review-threads.ts';
import { githubStatusComments } from '../github/status-comments.ts';
import { githubSubIssues } from '../github/sub-issues.ts';
import { githubTargetTracker } from '../github/tracker.ts';
import { messageOf } from '../platform/errors.ts';
import { resolveExecutable } from '../platform/executables.ts';
import type { AwakeHold } from '../platform/keep-awake.ts';
import { CELLAR_OWNER } from '../schemas/commands.ts';
import { pullRequestOf } from '../schemas/events.ts';
import { agentOf } from '../schemas/models.ts';
import { BREWERY_DIR_VAR, TEST_RUN_OWNER_VAR } from '../schemas/runner-env.ts';
import { worktreeClonePath } from '../workspace/attempt-worktrees-git.ts';
import { openBranchRestore } from '../workspace/branch-restore-git.ts';
import { cloneCommits } from '../workspace/clone-commits.ts';
import { type Choose, chainBackups, createAgentChain, defaultAgentFor } from './agent-chain.ts';
import { attemptBrewers } from './attempt-brewers.ts';
import { generations } from './generations.ts';
import { type ProjectLoader, projectLoader } from './project-loader.ts';
import { proofBranchUrl, proofWiring } from './proof-wiring.ts';
import type { BaseFilesRead, ServeShell } from './serve.ts';
import { branchOf, repositoryIn, type SanitizerBrewer, type ServeSetup } from './serve-config.ts';

/**
 * One tick of the driver, as every command that runs one ticks it: a tick that fails is reported
 * and the next one runs anyway, but a stop of the engine, such as another engine's push of the
 * state branch, is thrown.
 */
export const tick = async (
  driver: Pick<Driver, 'tick'>,
  report: (notice: DriverNotice) => void,
): Promise<void> => {
  try {
    await driver.tick();
  } catch (error) {
    if (error instanceof StateBranchStopError) throw error;
    report({ kind: 'tick_failed', error });
  }
};

/** The runner that tells `awake` of each attempt it starts and when that attempt ends. */
const heldAwake = (runner: BrewerRunner, awake: AwakeHold): BrewerRunner => ({
  start: (attempt) => {
    // Before the runner starts it: a check step's process starts inside `start`.
    awake.attemptStarted();
    const ended = () => awake.attemptEnded();
    let run: RunningAttempt;
    try {
      run = runner.start(attempt);
    } catch (error) {
      ended();
      throw error;
    }
    run.ended.then(ended, ended);
    return run;
  },
  progress: (ref) => runner.progress(ref),
});

/** The destinations the writeLearnings action writes to: the Brewery and each target repository. */
export interface LearningDestinations {
  brewery: LearningDestination;
  repositories: LearningDestination[];
  /** What each destination's clone holds at its base, for the destinations whose clone reads it. */
  files: ReadonlyMap<LearningDestination, BaseFilesRead>;
}

/** Reads the base of one of the repositories `branches` names, as the base merge reads it. */
const remoteBases =
  (branches: readonly Pick<PullRequestRepository, 'repo' | 'base' | 'push'>[]): Wired['baseOf'] =>
  async (repo, signal) => {
    const branch = branches.find((each) => sameRepo(each.repo, repo));
    if (branch === undefined) throw new Error(`${repo} is no repository of this Brewery`);
    return branch.push.baseTip(branch.base, signal);
  };

/** A repository's sensitive paths, its test map's among them where the repository keeps it. */
const sensitivePathsFor = (repository: ServeSetup['repositories'][number]): string[] =>
  sensitivePathsOf({
    ...repository,
    testMap: repository.testMap === undefined ? 'repo' : 'brewery',
  });

/**
 * The Brewery's clone and each target repository's, as the writeLearnings action has them, each
 * with its own push, which carries git's credentials and is given to no other destination; none
 * where the shell has no learning clones.
 */
export const learningDestinations = (
  setup: ServeSetup,
  shell: ServeShell,
): LearningDestinations | undefined => {
  const { learning } = shell;
  if (learning === undefined) return undefined;
  const files = new Map<LearningDestination, BaseFilesRead>();
  const { files: breweryFiles, ...own } = learning.brewery();
  const brewery: LearningDestination = { repo: setup.brewery, ...own };
  if (breweryFiles !== undefined) files.set(brewery, breweryFiles);
  const repositories = setup.repositories.map((repository) => {
    const { files: read, worktree, push } = learning.repository(repository);
    const { repo, base, setup: installs, afterRules } = repository;
    const destination: LearningDestination = {
      repo,
      base: branchOf(base),
      worktree,
      push,
      ...(installs === undefined ? {} : { setup: installs }),
      ...(afterRules === undefined ? {} : { afterRules }),
    };
    if (read !== undefined) files.set(destination, read);
    return destination;
  });
  return { brewery, repositories, files };
};

/**
 * The changes the answered learning list of the batch of an attempt makes, over the files the
 * destinations hold at their bases; the list is the batch's latest, whose lessons the answer's
 * numbers pick from. A batch that asked no list, as one whose every proposal was left out, changes
 * nothing. An attempt is planned once, as the bases and the day were at its first plan:
 * the action plans it again at every pass and at its ending, and a base that holds a pushed rule by
 * then would drop that pull request from the ending. `bases` reads those files before the plan,
 * which is synchronous; `say` is told each accepted proposal the plan leaves out.
 */
export const learningPlan = (
  setup: ServeSetup,
  destinations: LearningDestinations,
  clock: () => Date,
  say: (line: string) => void,
  visibility?: VisibilityOf,
) => {
  const { brewery, repositories, files } = destinations;
  const planned = new Map<string, LearningChanges>();
  // What the clones held at their bases, by the attempt that is planned over it.
  const read = new Map<string, ReadonlyMap<LearningDestination, BaseFiles>>();
  const listOf = (state: State, { batchId }: AttemptRef) =>
    state.batches
      .get(batchId)
      ?.taught?.findLast(
        (taught): taught is Extract<Taught, { kind: 'list' }> => taught.kind === 'list',
      );
  const bases: LearningBases = {
    unread: (state, ref) => {
      const key = attemptKey.encode(ref);
      if (files.size === 0 || planned.has(key) || read.has(key)) return false;
      return (listOf(state, ref)?.accepted.length ?? 0) > 0;
    },
    read: async (ref, signal) => {
      const held = await Promise.all(
        [...files].map(async ([destination, from]) => [destination, await from(signal)] as const),
      );
      read.set(attemptKey.encode(ref), new Map(held));
    },
  };
  const plan = (state: State, ref: AttemptRef): LearningChanges => {
    const key = attemptKey.encode(ref);
    const kept = planned.get(key);
    if (kept !== undefined) return kept;
    const list = listOf(state, ref);
    if (list === undefined) return { changes: [], leftOut: [] };
    const held = read.get(key);
    const changes = planLearningChanges({
      lessons: list.lessons,
      accepted: list.accepted,
      via: list.via,
      state,
      today: clock().toISOString().slice(0, 10),
      brewery: held?.get(brewery),
      repositories: repositories.map((destination) => ({
        repo: destination.repo,
        houseYeast: repositoryIn(setup, destination.repo)?.houseYeast ?? 'repo',
        files: held?.get(destination),
      })),
      readers:
        visibility === undefined
          ? undefined
          : {
              visibility,
              brewery: setup.brewery,
              named: [...setup.repositories.map(({ repo }) => repo), setup.brewery],
            },
    });
    planned.set(key, changes);
    read.delete(key);
    for (const { id, why } of changes.leftOut) {
      say(`batch ${ref.batchId} leaves out the accepted proposal ${shown(id)}: ${shown(why)}`);
    }
    return changes;
  };
  return { plan, bases };
};

/**
 * The sanitizer that runs a sanitizer brewer on the shell's brewer runner: the one `askedBy` says
 * for the batch of the claimed issue, which is its repository's own file at the commit it records
 * when it has one. A Brewery whose files hold no such brewer fails the check of each claimed issue,
 * naming it.
 */
export const sanitizerOf = (
  setup: ServeSetup,
  shell: Pick<ServeShell, 'runner' | 'clock'>,
  askedBy?: (batchId: string) => Asked,
  choose?: Choose,
): OrderSanitizer => {
  // One run for each brewer file, so a failure's cooldown holds for the files that failed.
  const runs = new Map<object, OrderSanitizer>();
  const runOf = (sanitizer: SanitizerBrewer): OrderSanitizer => {
    const kept = runs.get(sanitizer);
    if (kept !== undefined) return kept;
    const made = brewerSanitizer({
      brewer: sanitizer,
      ...(sanitizer.path?.startsWith('.foedrum/') === true ? { held: true as const } : {}),
      // The block of the Brewery's agent, or of its backup while that agent is out.
      models: () => defaultAgentFor(choose, setup, (each) => each.models.standard),
      sandbox: setup.sandbox,
      env: setup.brewerEnv,
      workRoot: setup.workRoot,
      claude: setup.claude,
      runner: shell.runner,
      clock: shell.clock,
    });
    runs.set(sanitizer, made);
    return made;
  };
  return async (parts, signal, batch) => {
    const own =
      askedBy === undefined || batch === undefined
        ? undefined
        : setup.sanitizerAt?.(askedBy(batch.id));
    const found = own ?? setup.sanitizer;
    if (found === undefined) {
      throw new Error('the Brewery has no sanitizer brewer: its files and the defaults hold none');
    }
    return runOf(found)(parts, signal);
  };
};

/** What the wiring has opened so far, for the caller to close however far it got. */
export interface Opened {
  lock: DriverLock;
  store?: EventStore;
  driver?: Driver;
  /** Set by `closeOpened`: nothing is written to the store after it. */
  closed?: boolean;
}

/** What a driver runs on once it is open. */
export interface Wired {
  store: EventStore;
  driver: Driver;
  /** One cache of conditional reads for every GitHub read. */
  reads: GitHubReads;
  /** The GitHub client under them, for GraphQL. */
  client: GitHubClient;
  /** The claim refs on GitHub. */
  claims: ClaimHost;
  claimant: Claimant;
  /**
   * The commit the remote's base of a repository is at, which a choice of a recipe records, with the
   * repository's own files at it read.
   */
  baseOf: (repo: string, signal?: AbortSignal) => Promise<string>;
  /** What reads the files each batch works with, from git. */
  projects: ProjectLoader;
  /** Each repository's base and pushes, as the openPullRequest action has them. */
  pushes: readonly PullRequestRepository[];
  /** The checks of a tree as the check runner reads a check step's. */
  checkTree: CheckTree;
  /** What changed on a claimed order's issue since it was approved, as the driver asks it. */
  orderCheck: OrderCheck;
  /** The recipes of the setup of the moment, which the state machine decides by. */
  recipes: Recipes;
}

export interface WiringOptions {
  /** Whether the driver takes a free batch. */
  takes: (batchId: string) => boolean;
  /** Which batches its owner held at its start it drives on; every one by default. */
  drivesOn?: (batchId: string) => boolean;
  /**
   * Whether an attempt's retry resumes its session: by default when its brewer's `retryMode` is
   * `resume`; `foedrum resume` of a running batch, always. An answer resumes it whatever this says.
   */
  resumes?: (attempt: AttemptRef) => boolean;
  /** Whether a resumed attempt opens as a person's session: `foedrum resume`'s. */
  opensResumed?: boolean;
  /**
   * The object asked whether each new session starts with an id; by default the one of the kind of
   * the agent the attempt starts on.
   */
  agent?: AgentProgram;
  /** Whether the driver goes on with a batch it may hold; every one by default. */
  holds?: (batchId: string) => boolean;
  /** Whether it opens an interactive step's session: `foedrum brew` on a terminal. */
  sessions?: boolean;
  /**
   * Told the store before the state branch starts; what it returns runs with the start's result
   * once the store is caught up, before the setup that takes long; a promise it returns is awaited.
   */
  starting?: (store: EventStore) => (started: StartResult) => unknown;
  /** Runs a start step that writes to the store, which serve retries while the store is busy; default once. */
  free?: <T>(run: () => Promise<T>) => Promise<T>;
  /** Prints one line of the driver's own, a notice or a report. */
  say: (line: string) => void;
  /** Reports a driver's notice. */
  report: (notice: DriverNotice) => void;
  /** Told what the driver is about to spend time on, for a live line to name. */
  doing?: (what: Doing) => void;
  /** Told how long each drive of a batch took, for serve's slow loop line. */
  drove?: (batchId: string, ms: number) => void;
  /** Told how long the other parts of a tick took, for serve's slow loop line. */
  timed?: (part: LoopPart) => void;
  /**
   * The setup each step works with from its start on; the one given to `wireDriver` by default.
   * What only a restart changes is the same in every one.
   */
  live?: () => ServeSetup;
}

/**
 * Opens the store, the state branch and the driver under `opened.lock`, noting each in `opened`
 * as it goes: on a throw, the caller closes what is there with `closeOpened`.
 */
export const wireDriver = async (
  setup: ServeSetup,
  shell: ServeShell,
  opened: Opened,
  {
    takes,
    drivesOn,
    resumes,
    opensResumed,
    holds,
    sessions,
    starting,
    agent,
    free = (run) => run(),
    say,
    report,
    doing,
    drove,
    timed,
    live = () => setup,
  }: WiringOptions,
): Promise<Wired> => {
  const { signal, clock } = shell;
  const { lock } = opened;
  const store = shell.openStore(setup.store);
  opened.store = store;
  const stateBranch = shell.stateBranch(store);
  const caughtUp = starting?.(store);
  const started = await free(() => stateBranch.start());
  await caughtUp?.(started);
  const worktrees: RepositoryWorktrees[] = [];
  // Each repository's fetch, by its worktree manager: a plan's base it has no ref of.
  const fetches = new Map<string, () => Promise<void>>();
  const branches: Pick<PullRequestRepository, 'repo' | 'base' | 'push'>[] = [];
  for (const repository of setup.repositories) {
    const { repo, base, alias } = repository;
    const manager = await shell.worktrees(repository);
    fetches.set(repo.toLowerCase(), () => manager.fetch());
    // The pull request goes into the branch the attempts start from.
    const into = branchOf(base);
    const push = shell.push(repository);
    // The last check before the pull request merges that branch as the push fetches it.
    const merge = { base: into, push, worktree: shell.merge(repository) };
    worktrees.push({ repo, base, ...(alias === undefined ? {} : { alias }), manager, merge });
    branches.push({ repo, base: into, push });
  }
  const client = createGitHubClient({
    exec: shell.gh,
    hostname: setup.github.hostname,
    // GitHub's rate-limit pause runs on the driver's clock, which also decides when to poll.
    now: () => clock().getTime(),
  });
  // One cache of conditional reads for the intake, the marks and the orders' text.
  const reads = createGitHubReads(client);
  const claims = githubClaimHost(client);
  // gh's login: the status comments and the claim marks count only its own.
  const login = await githubLogin(client, signal);
  const claimant: Claimant = { brewery: setup.brewery, login };
  const comments = githubStatusComments({ client, reads, login });
  // Where both comments link a plan's out doc, on the Brewery's state branch.
  const stateBranchUrl = `https://${setup.github.hostname}/${setup.brewery}/blob/${STATE_BRANCH}`;
  // Where both comments link a Lab tech's proof, on the Brewery's proof branch.
  const proofUrl = proofBranchUrl(setup.github.hostname, setup.brewery);
  // Who can read each repository, read now and, while it could not be, after each tick: a pull
  // request names no sibling in a repository fewer people can read. The Brewery's too, whose
  // issues name the pull requests others wait for.
  const visibilities = repositoryVisibilities(client, [
    ...setup.repositories.map(({ repo }) => repo),
    setup.brewery,
  ]);
  await visibilities.read(signal);
  // What the state machine decides by: the recipes of the setup of the moment.
  const recipes: Recipes = {
    find: (name, asked) => live().recipes.find(name, asked),
    turnedOff: (name, asked) => live().recipes.turnedOff?.(name, asked),
    // Only a shelf that reads repositories' files says whether they count.
    ...(setup.recipes.projectFiles === undefined
      ? {}
      : { projectFiles: (repo: string) => live().recipes.projectFiles?.(repo) === true }),
    broken: (asked) => live().recipes.broken?.(asked),
    origin: (name, asked) => live().recipes.origin?.(name, asked),
  };
  // The files each batch works with are read before the driver decides anything for one.
  const projects = projectLoader(shell.git, live);
  setup.projects?.clear();
  await projects.readFor(
    createCommandLog({ store, recipes, repositories: setup.repositories }).state(),
    signal,
  );
  const orderText = githubOrderText(reads, setup.brewery);
  // The stocktake's read of the last findings file and its report's commit share the audits
  // branch's worktree, which every open builds again: one for every setup.
  let audits: LearningDestination | undefined;
  // A measuring step's next attempt may run under another setup than the one that sent it back.
  const sentBack: SentBack = new Map();
  // A pull request is ready for review while its merge brief is current, else a draft. One for
  // every setup: it remembers the draft marks it started, so a retry knows the draft it made.
  const drafts = readyForReviewEffects({
    host: githubPullRequestDrafts({ client, reads }),
    recipes,
    get repositories() {
      return live().repositories;
    },
  });
  let driver: Driver | undefined;
  const state = () => {
    if (driver === undefined) throw new Error('the driver is not open yet');
    return driver.state();
  };
  // The clone a repository's worktrees are added to: where git reads an attempt's commits, never
  // its worktree.
  const repositoryCalled = (repo: string) => {
    const repository = repositoryIn(setup, repo);
    if (repository === undefined) throw new Error(`${repo} is no repository of this Brewery`);
    return repository;
  };
  const clone = (repo: string) => worktreeClonePath(setup.workRoot, repositoryCalled(repo));
  const baseOf = projects.pinning(remoteBases(branches));
  // One for the driver: it keeps what claude answered and what the log holds against each agent.
  const choose = createAgentChain({
    setup,
    exec: shell.asks ?? shell.exec,
    clock,
    events: (after) => store.eventsAfter(after),
  });
  /** Everything a step works with that comes from the Brewery's files, built from one setup. */
  const build = (setup: ServeSetup) => {
    const { repositories } = setup;
    const askedBy = (batchId: string) => askedOf(state(), batchId, repositories);
    const repositoryNamed = (repo: string) => repositoryIn(setup, repo);
    // A repository's test map at a commit of its clone, or the Brewery's for it.
    const mapKeptIn = (repo: string) =>
      repositoryNamed(repo)?.testMap === undefined ? 'repo' : 'brewery';
    const mapAt = testMaps({
      git: shell.git,
      clone,
      keptIn: mapKeptIn,
      brewery: (repo) => repositoryNamed(repo)?.testMap?.text,
    });
    const pushes: PullRequestRepository[] = branches.map((branch) => {
      const sensitivePaths = setup.repositories
        .filter((repository) => sameRepo(repository.repo, branch.repo))
        .flatMap(sensitivePathsFor);
      return {
        ...branch,
        ...(sensitivePaths.length === 0 ? {} : { sensitivePaths }),
        unmeasured: async (since, commit, signal) =>
          addedUnmeasured(
            await mapAt(branch.repo, since, signal),
            await mapAt(branch.repo, commit, signal),
          ),
      };
    });
    // Where both comments link a repository's and the Brewery's files.
    const githubUrl = `https://${setup.github.hostname}`;
    const status = statusEffects({
      githubUrl,
      brewery: setup.brewery,
      comments,
      recipes: setup.recipes,
      repositories,
      clock,
      stateBranchUrl,
      proofUrl,
      login,
      visibility: visibilities.of,
      unread: (batchId) => projects.failure(batchId),
      // The plan comment, on the batch's Brewery issue, which the status comment links.
      planComment: (state, batchId) => {
        const batch = state.batches.get(batchId);
        const comment = planCommentOf(state, batchId);
        const issue = batch && breweryIssueOf(state, batch);
        return comment === undefined || issue === undefined
          ? undefined
          : `https://${setup.github.hostname}/${setup.brewery}/issues/${issue}#issuecomment-${comment}`;
      },
    });
    // Each order's plan, one comment on its issue edited in place.
    const planComments = planEffects({
      brewery: setup.brewery,
      comments,
      stateBranchUrl,
      login,
    });
    const marks = githubIssueMarks({ client, reads, login });
    // Each Brewery issue's lane label, through the ledger as its status comment.
    const labels = laneLabelEffects({
      brewery: setup.brewery,
      host: marks,
      recipes: setup.recipes,
      repositories,
    });
    // The recipe an answer to the Innkeeper chose, as a label on the issue, once.
    const recipeLabels = recipeLabelEffects({
      brewery: setup.brewery,
      host: marks,
      recipes: setup.recipes,
      repositories,
    });
    // A claimed batch the store has keeps its marks and release due, intake or not.
    const claimed = [
      ...createCommandLog({ store, recipes: setup.recipes, repositories }).state().batches.values(),
    ].some((batch) => batch.repo !== undefined);
    // A conflict with a base that moved, posted on its pull request, and a failing check on its
    // merged tree, which says when the recipe sends the batch back to fix it.
    const conflicts = baseConflictEffects({ marks, recipes: setup.recipes, repositories });
    // A ready pull request's merge brief, on it, its title read as an issue's.
    const briefs = mergeBriefEffects({
      host: {
        find: comments.find,
        create: comments.create,
        title: marks.title,
        hidden: comments.hidden,
        hide: comments.hide,
      },
      recipes: setup.recipes,
      repositories,
      redProof: (recipe, asked) => setup.checks.redProof(recipe, asked)?.id,
      login,
      proofUrl,
      githubUrl,
      // Set, a brief waits for a verdict; it names the pull request as `foedrum ready` takes it.
      ...(setup.barkeeperDecidesReady
        ? {
            awaitsVerdict: (url: string) => {
              const { repo, number } = pullRequestOf(url);
              const alias = repositoryNamed(repo)?.alias;
              return alias === undefined ? url : `${alias}#${number}`;
            },
          }
        : {}),
    });
    // What each pull request that waits for another one says of it.
    const awaits = mergeAfterEffects({
      host: { find: comments.find, create: comments.create },
      visibility: visibilities,
    });
    const named = [...repositories.map(({ repo }) => repo), setup.brewery];
    // The message of each verdict, which names a repository only where its readers may know it.
    const verdicts = verdictEffects({
      host: { find: comments.find, create: comments.create },
      recipes: setup.recipes,
      repositories,
      visibility: repositoryVisibilities(client, named),
      named,
    });
    // A claimed pull request's guest brief, posted on it once a person answers post.
    const guestBriefs = guestBriefEffects({
      host: {
        find: comments.find,
        create: comments.create,
        title: marks.title,
        changedFiles: githubPullRequestFiles(reads),
        hidden: comments.hidden,
        hide: comments.hide,
      },
      recipes: setup.recipes,
      repositories,
      login,
      proofUrl,
      systemRun: (repo) => repositoryNamed(repo)?.systemRun,
      runsSystem: (recipe, stepId, asked) =>
        setup.checks.runsSystem?.(recipe, stepId, asked) === true,
    });
    // What a review round did with each remark, replied on the pull request.
    const replies = reviewReplyEffects({
      host: { find: comments.find, create: comments.create },
      threads: githubReviewThreads({ client, login }),
      login,
    });
    // The failed checks a round's brewer judged not this change's, run again once.
    const reruns = checksRerunEffects({ host: githubChecksRerun(client) });
    // An approved plan's sub-orders, as Brewery sub-issues through the ledger, first, so
    // a pass opens them all before the comments that name them are written.
    const subIssues = githubSubIssues({ client, brewery: setup.brewery, login });
    const planIssues = planIssueEffects({ subIssues });
    // A merged batch's pre-existing security findings, as Brewery issues before the status comment
    // that links them is written.
    const preExisting = preExistingIssueEffects({
      host: { ...subIssues, createLabel: marks.createLabel },
      brewery: setup.brewery,
      recipes: setup.recipes,
      repositories,
    });
    // What a merged batch leaves in each repository, in that repository's leftovers issue, and the
    // note on the pull request of the survivors a blocking Brett step left, before the status comment
    // shows the batch's end.
    const mutantsCaps = mutantsCapEffects({
      host: { ...marks, find: comments.find, create: comments.create },
      recipes: setup.recipes,
      repositories,
      subOrderLines: setup.subOrderLines,
    });
    const pullRequests = githubPullRequests({ client, reads, login: async () => login });
    // Each sub-order pull request's section naming its order's others, as they open and end.
    const siblings = siblingEffects({
      host: pullRequests,
      visibility: visibilities.of,
      brewery: setup.brewery,
    });
    // A Brewery issue whose batch's pull requests merged, closed with a comment.
    const closes = breweryCloseEffects({
      marks,
      brewery: setup.brewery,
      login,
      recipes: setup.recipes,
      repositories,
    });
    // Who approves a claimed order's issue, and by which labels.
    const approvers = {
      users: setup.intake.users,
      filterOf: (repo: string) =>
        setup.intake.repositories.find((each) => same(each.repo, repo))?.filter,
    };
    // A claim's effects only where a batch can be claimed: one list, so no source is left out of one.
    const effects = combineEffects(
      planIssues,
      preExisting,
      mutantsCaps,
      status,
      planComments,
      labels,
      recipeLabels,
      conflicts,
      // Before the briefs: a failed effect ends the batch's pass, and a brief that cannot be hidden
      // or posted must not keep a pull request ready on a head with no verdict.
      drafts,
      verdicts,
      briefs,
      awaits,
      guestBriefs,
      replies,
      reruns,
      siblings,
      closes,
      ...(setup.intake.repositories.length > 0 || claimed
        ? [
            claimEffects({
              claimant,
              marks,
              claims,
              // A repository with no intake filter has no label: no issue carries it, so a cancel
              // finds it removed already.
              intakeLabel: (repo) => approvers.filterOf(repo)?.labels[0] ?? '',
              visibility: visibilities.of,
            }),
          ]
        : []),
    );
    const pullRequestAction = pullRequestActions({
      brewery: setup.brewery,
      repositories: pushes,
      host: pullRequests,
      orderTitle: githubOrderTitle(reads, setup.brewery, approvers),
      visibility: visibilities.of,
      login,
      recipes: setup.recipes,
      writerOf: (recipe, asked) => writingBrewerOf(setup.recipes, setup.brewers, recipe, asked),
      // The lens text of a mixed change, which a person may have evaluated in an issue of its own.
      evaluationRecipe: setup.evaluationRecipe,
      awaitsVerdict: setup.barkeeperDecidesReady === true,
      evaluation: evaluationHost({
        recipe: setup.evaluationRecipe,
        state: () => state(),
        repositories: pushes,
        brewery: setup.brewery,
        issues: subIssues,
        log: createCommandLog({ store, recipes, repositories, brewery: setup.brewery }),
        blockers: (issue, signal) =>
          githubTargetTracker(reads).blockers(setup.brewery, issue, signal),
        restore: (repo, revision, base, paths, message, signal) =>
          openBranchRestore({ git: shell.git, clone: clone(repo) })(
            revision,
            base,
            paths,
            message,
            signal,
          ),
        now: clock,
      }),
    });
    // The writeLearnings action, where the shell has the clones it writes to.
    const learning = learningDestinations(setup, shell);
    const learningAction =
      learning === undefined
        ? undefined
        : learningPullRequestActions({
            brewery: learning.brewery,
            repositories: learning.repositories,
            host: pullRequests,
            exec: shell.setup,
            platform: process.platform,
            // As a setup runs: the brewers' environment, without a token variable.
            env: checksEnv(setup.brewerEnv, process.platform),
            now: clock,
            ...learningPlan(setup, learning, clock, say, visibilities.of),
          });
    // The writeReport action: the comment always, and the findings file where the shell has the
    // Brewery's clone to commit it in.
    audits ??=
      learning === undefined
        ? undefined
        : {
            ...learning.brewery,
            worktree: oneCallerAt(learning.brewery.worktree, AUDITS_BRANCH),
          };
    const stocktakeAction = stocktakeActions({
      audits,
      marks,
      brewery: setup.brewery,
      isCommit: () => false,
      plan: stocktakePlan,
    });
    // The writeFindings action: a branch per Brewery issue in the Brewery's clone, where the shell
    // has it, and the comment always.
    const pilotAction = pilotActions({
      clone: learning?.brewery,
      marks,
      brewery: setup.brewery,
      isTrial: pilotTrialOf(setup.brewers, repositories),
    });
    const mapLog = createCommandLog({ store, recipes, repositories, brewery: setup.brewery });
    // Rack's actions beside the pull request's, where the state branch archives.
    const { shelve, dates, drop } = stateBranch;
    const rackOf = (actions: DriverActions): DriverActions =>
      shelve === undefined || dates === undefined || drop === undefined
        ? actions
        : withRack(
            setup.recipes,
            actions,
            rackActions({
              brewery: setup.brewery,
              recipes: setup.recipes,
              repositories,
              state,
              store,
              shelf: { shelve, dates, drop },
              proof: proof.shelf,
              issueState: marks.issueState,
              // The Brewery's .foedrum/tmp, beside its store.
              temporary: join(dirname(setup.store), 'tmp'),
              clock,
            }),
            repositories,
          );
    // What changed on a claimed order's issue since someone in users approved it: before each
    // attempt anything asks the engineer, and a plan refuses a body changed since.
    const orderCheck = createOrderCheck({
      activity: githubOrderActivity(reads, client),
      login,
      ...approvers,
    });
    const plans = createAttemptPlans({
      state,
      brewers: setup.brewers,
      recipes: setup.recipes,
      models: setup.models,
      agents: setup.agents,
      claudeVersion: choose.claudeVersion,
      repoTools: (repo) =>
        setup.repositories
          .filter((repository) => sameRepo(repository.repo, repo))
          .flatMap(({ tools }) => tools),
      // Every attempt of a brewer with a shell gets its repository's dependencies first.
      repoSetup: (repo) => repositoryNamed(repo)?.setup,
      // The Maltster reads the test line it maps the reports of.
      repoTestLine: (repo) => repositoryNamed(repo)?.checks.test,
      // A brewer that writes code runs the quick checks before its end, the red step's tests among
      // them.
      repoChecks: (repo) => repositoryNamed(repo)?.checks,
      provenStep: (recipe, asked) => setup.checks.redProof(recipe, asked)?.of,
      // Where a commit-producing attempt's commits are counted.
      clone,
      // A plan's paths are checked in each repository once it is done; the brewers that read the
      // repositories see each one's sensitive paths.
      repositories: setup.repositories.map((repository) => ({
        ...repository,
        sensitivePaths: sensitivePathsFor(repository),
      })),
      // A base its clone has no ref of yet is fetched once, by its worktree manager.
      // Every repository of the Brewery has its fetch; `repositoryCalled` refuses any other.
      fetchBase: async (repo) => {
        await fetches.get(repositoryCalled(repo).repo.toLowerCase())?.();
      },
      sandbox: setup.sandbox,
      // A learning list offers the proposals this many batches cite.
      lessonRepeats: setup.lessonRepeats,
      readers: { visibility: visibilities.of, brewery: setup.brewery, named },
      subOrderLines: setup.subOrderLines,
      subOrderMostLines: setup.subOrderMostLines,
      workRoot: setup.workRoot,
      env: setup.brewerEnv,
      orderText,
      orderCheck,
      orderComments: githubOrderComments(reads, setup.brewery, login, setup.intake.users),
      // A claimed order's comments are those its approval approved, read as the order check reads it.
      approval: githubOrderApproval(reads, approvers),
      // The Brewery's other orders and the open pull requests of a target repository, for the brewer
      // that judges an order against them: the parts as the order check reads them, and only the
      // pull requests of a login in users.
      orderParts: githubOrderParts(reads, client, { login, ...approvers }),
      openPullRequests: githubOpenPullRequests(reads, setup.intake.users),
      users: setup.intake.users,
      ...(opensResumed === undefined ? {} : { opensResumed }),
      // A Taster's change is read by the engine, so the Taster runs no git.
      git: shell.git,
      // A repository's recipes are listed from its files at the commit the attempt reads them at.
      readFiles: (asked) => projects.readAsked(asked),
      // The system map is recorded where a base moved, its modules from the test map.
      recordMap: (event) => {
        const decision = mapLog.issue({ kind: 'record', event }, clock());
        if (decision.kind !== 'accepted')
          say(`the system map of ${event.repo} was not recorded: ${decision.reason}`);
      },
      testMapAt: mapAt,
      // The Gauger is told which older test files its change reaches, or why the list is missing.
      olderTestsAt: olderTestsReader({ git: shell.git, clone, testMap: mapAt, say }),
      // The design-conformance lens is given the decision records the change asks its reader for.
      adrListAt: adrListReader({ git: shell.git, clone }),
      mapUnread: (repo, reason) => say(`the system map of ${repo} was not read: ${reason}`),
      // A brewer that asks for house yeast gets the rules that match its change.
      houseYeast: {
        files: setup.houseYeast ?? [],
        keptIn: (repo) => repositoryNamed(repo)?.houseYeast ?? 'repo',
      },
    });
    const { commitTree } = shell;
    const scratchTree =
      commitTree === undefined ? undefined : (repo: string) => commitTree(repositoryCalled(repo));
    // A check step's commands run in the brewers' environment, without a token variable; as the
    // same OS user they can still start gh, which answers from its login.
    const checks = createCheckRunner({
      state,
      checks: setup.checks,
      repositoryChecks: (repo) => repositoryNamed(repo)?.checks,
      testReport: (repo) => repositoryNamed(repo)?.testReport,
      // A Brewery-kept map that is stale is named, never failed for: a batch cannot change it.
      testMap: { at: mapAt, keptIn: mapKeptIn },
      // The Cellarman's step is the one whose brewer keeps the red proof's tests.
      cellarman: (recipe, stepId, asked) =>
        setup.brewers.find(recipe, stepId, asked)?.brewer.guards.includes('testsUnchanged') ===
        true,
      testsTaster: (recipe, stepId, asked) =>
        setup.recipes.find(recipe, asked)?.proofBefore(stepId) !== undefined,
      repositories,
      pullRequestRecipe: setup.pullRequestRecipe,
      // A red proof applies a survivor's edit in a scratch tree to prove a round Brett sent back.
      ...(scratchTree === undefined ? {} : { tree: scratchTree }),
      exec: shell.exec,
      // A repository's setup installs before the checks, with the network.
      setup: { of: (repo) => repositoryNamed(repo)?.setup, exec: shell.setup },
      systemRun: (repo) => repositoryNamed(repo)?.systemRun,
      git: shell.git,
      clone,
      env: setup.brewerEnv,
      clock,
      // A claimed pull request's head runs only on a sandboxed machine, whatever the agent's level.
      sandbox: setup.checksSandbox ?? setup.sandbox,
      ...(shell.textMeasure === undefined ? {} : { textMeasure: shell.textMeasure }),
      sentBack,
    });
    // A brewer's test run finds the Brewery's slots from its folder, beside the store, and holds one
    // under its attempt's owner.
    const planWithSlots = async (start: Parameters<typeof plans.plan>[0]) => {
      const plan = await plans.plan(start);
      const env = {
        ...plan.env,
        [BREWERY_DIR_VAR]: dirname(dirname(setup.store)),
        [TEST_RUN_OWNER_VAR]: testRunOwner(start.ref),
      };
      return { ...plan, env };
    };
    // What the batch's recipe schedules next, a check or a red proof, is the batch's.
    const recipeOf = (batchId: string) => state().batches.get(batchId)?.recipe?.name;
    // The repository a batch's attempts work in.
    const repositoryOfBatch = (batchId: string) => repositoryOf(state(), batchId, worktrees).repo;
    // An attempt's brewer is the one of the recipe it was scheduled under, as its plan's.
    const attempts = attemptBrewers({ state, brewers: setup.brewers, repositories });
    // The Lab tech's proof: rack's shelf, and the runner that stops a step without agent-browser and
    // writes the files of one that ran.
    const proof = proofWiring({
      workRoot: setup.workRoot,
      clone: dirname(dirname(setup.store)),
      cloneOf: ({ batchId }) => clone(repositoryOfBatch(batchId)),
      stateWorktree: setup.stateWorktree,
      git: shell.git,
      state,
      labTech: attempts.labTechs,
      resolve: resolveExecutable,
    });
    // A survey needs no session for a fresh map, or one the Brewery keeps; the Maltster's commits
    // change the test map only.
    const surveying = surveyed({
      runner: shell.runner(setup.claude, planWithSlots),
      state,
      surveys: attempts.surveys,
      mapOnly: (ref) => attempts.guarded(ref, 'testMapOnly'),
      testMap: mapAt,
      keptIn: mapKeptIn,
      git: shell.git,
      clone,
      clock,
    });
    // The documentation step's commits change documentation only.
    const documenting = docsGuarded({
      runner: surveying,
      state,
      docsOnly: (ref) => attempts.guarded(ref, 'docsOnly'),
      mapAt,
      git: shell.git,
      clone,
      clock,
    });
    // The brewer of a step with the testsUnchanged guard keeps the red proof's tests.
    const guarded = guardTests({
      runner: documenting,
      state,
      // The attempt's brewer has the guard; the batch's recipe says which step's tests it proves red.
      protects: (ref) =>
        attempts.guarded(ref, 'testsUnchanged')
          ? setup.checks.redProof(recipeOf(ref.batchId) ?? '', askedBy(ref.batchId))?.of
          : undefined,
      git: shell.git,
      clone,
      // Where a repository's map lists modules, every line the red step added to a test file stays.
      testMap: mapAt,
      clock,
    });
    // A Brett attempt's mutants run in scratch trees once its session ends.
    const mutating =
      scratchTree === undefined
        ? guarded
        : mutated({
            runner: guarded,
            state,
            mutates: attempts.mutates,
            git: shell.git,
            clone,
            testMap: mapAt,
            tree: scratchTree,
            testRun: checks.testRun,
            clock,
          });
    // A brewer's claim that a test file catches a survivor runs the mutant in a scratch tree too.
    const claiming =
      scratchTree === undefined
        ? mutating
        : survivorClaims({
            runner: mutating,
            state,
            git: shell.git,
            clone,
            testMap: mapAt,
            tree: scratchTree,
            testRun: checks.testRun,
            clock,
          });
    // A Taster's findings that name a place the Gauger's tests guard keeps go back to the Gauger, in
    // the recipe the attempt was scheduled under (docs/design/checks/red-proof.md).
    const gaugerMarked = markGaugerFindings({
      runner: claiming,
      keptOf: keptTestsReader({
        state,
        provenOf: (ref) => {
          const bound = recipesFor(setup.recipes, state(), ref.batchId, repositories);
          return gaugerInRecipe(bound, attemptRecipeOf(state(), ref), ref.stepId);
        },
        git: shell.git,
        clone,
        testMap: mapAt,
      }),
    });
    // And those that name a file of the base's docs part go to the docs step when all of them do.
    const brewer = markDocsFindings({
      runner: gaugerMarked,
      docsOf: docsPartReader({
        state,
        // A Brewery order with no repository of its own, in a Brewery of several, has no one map.
        repository: (batchId) =>
          worktrees.length > 1 && ownRepoOf(state(), batchId) === undefined
            ? undefined
            : repositoryOfBatch(batchId),
        mapAt,
      }),
    });
    const isCheck = ({ batchId, stepId }: AttemptRef) => {
      const recipe = recipeOf(batchId);
      return (
        recipe !== undefined && setup.checks.find(recipe, stepId, askedBy(batchId)) !== undefined
      );
    };
    const unproven = startRefusal({
      batch: (batchId) => state().batches.get(batchId),
      asked: askedBy,
      redProof: (recipe, asked) => setup.checks.redProof(recipe, asked)?.id,
      survey: (recipe, asked) => setup.checks.surveyCheck?.(recipe, asked)?.id,
      skip: (recipe, batch, stepId, asked) =>
        setup.recipes.find(recipe, asked)?.skip(batch, stepId),
      repository: repositoryOfBatch,
      keptIn: mapKeptIn,
      breweryHasMap: (repo) => repositoryNamed(repo)?.testMap?.text !== undefined,
      mapAt,
    });
    // A claimed pull request's head is a stranger's code, so a brewer reads it only in a sandbox.
    // The check runner holds its own steps to one.
    const unsandboxed = (ref: AttemptRef) =>
      !setup.sandbox &&
      !isCheck(ref) &&
      state().batches.get(ref.batchId)?.claimedPullRequest !== undefined;
    const runner = stepRunner({
      brewer: proof.runner(brewer),
      check: checks,
      isCheck,
      refuse: (ref) =>
        unsandboxed(ref)
          ? "the head of a claimed pull request is a stranger's code and this agent's brewers run at the permissions-only level here: serve it at the sandboxed level"
          : unproven(ref),
    });
    return {
      pushes,
      runner,
      isCheck,
      plans,
      agents: setup.agents,
      attempts,
      checkTree: checks.checkTree,
      effects,
      status,
      recipes: setup.recipes,
      actions: withPilot(
        setup.recipes,
        pilotAction,
        withStocktake(
          setup.recipes,
          stocktakeAction,
          learningAction === undefined
            ? rackOf(pullRequestAction)
            : withLearning(setup.recipes, learningAction, rackOf(pullRequestAction), repositories),
          repositories,
        ),
        repositories,
      ),
      orderCheck,
      // The documentation step, the one whose brewer keeps to the docs, runs only with a doc to judge.
      docsSkip: createDocsSkip({
        state,
        docsStep: (ref) => attempts.guarded(ref, 'docsOnly'),
        repository: repositoryOfBatch,
        keptIn: mapKeptIn,
        mapAt,
        git: shell.git,
        clone,
      }),
      // A Hop scout runs only with an outside question to look up and the Brewery's web access on.
      scoutSkip: (ref: AttemptRef) => {
        const batch = state().batches.get(ref.batchId);
        return batch !== undefined && attempts.scouts(ref)
          ? scoutSkipOf(batch, setup.webAccess)
          : undefined;
      },
      runsSystem: (ref: AttemptRef) => {
        const recipe = attemptRecipeOf(state(), ref);
        const asked = askedBy(ref.batchId);
        return (
          recipe !== undefined && setup.checks.runsSystem?.(recipe, ref.stepId, asked) === true
        );
      },
      // Then the secret scan of the text its brewers read, a commit of the repository's clone being no key.
      orderSecrets: createOrderSecretGate({
        parts: githubOrderParts(reads, client, { login, ...approvers }),
        commits: (repo, words, signal) => cloneCommits(shell.git, clone(repo))(words, signal),
        // Then the sanitizer brewer over what the scan passed, and Foedrum's edit of what it changed.
        sanitize: shell.sanitize ?? sanitizerOf(setup, shell, askedBy, choose),
        edit: githubOrderEdit(client),
      }),
    };
  };
  const built = generations(live, build, (ref) => isOver(attemptOf(state(), ref)));
  const first = built.current();
  const dispatch: BrewerRunner = {
    start: (attempt) => built.begin(attempt.ref).runner.start(attempt),
    progress: (ref) => built.of(ref).runner.progress(ref),
  };
  const effectOwners = keyOwners();
  const actionOwners = keyOwners();
  let unlooked = false;
  const orderCheck: OrderCheck = (...args) => built.current().orderCheck(...args);
  const backups = chainBackups({
    choose,
    agents: () => live().agents,
    began: (ref) => {
      const { plans, agents } = built.begin(ref);
      return { agents, level: plans.level(ref) };
    },
    step: (ref) => batchOf(state(), ref.batchId).steps.get(ref.stepId),
    clock,
    say,
  });
  /** What the caller's `holds` says of a batch; with none, every batch is held. */
  const callerHolds = (batchId: string): boolean => holds?.(batchId) ?? true;
  const inner = await openDriver({
    store,
    backups,
    // Each out doc read is kept for the state branch before its step.finished.
    runner: keepOutDocs({
      runner: markOutDocs(shell.awake === undefined ? dispatch : heldAwake(dispatch, shell.awake)),
      store,
      closed: () => opened.closed === true,
      report: (error, { batchId, stepId, attempt }) =>
        say(
          `the out doc of ${batchId} ${stepId}#${attempt} was not kept for the state branch: ${messageOf(error)}`,
        ),
    }),
    recipes,
    // Pins the setup at the attempt's start, so its start records the files it runs with.
    recipesOf: (ref) => built.begin(ref).recipes,
    ...(shell.committed === undefined ? {} : { committed: shell.committed }),
    get repositories() {
      return live().repositories;
    },
    clock,
    lock: () => lock,
    sessionId: (name) =>
      newSessionId(
        agent ?? programFor(agentOf(live().agents, name)?.kind, { agent: claudeAgent, programOf }),
      ),
    takes,
    ...(drivesOn === undefined ? {} : { drivesOn }),
    // A batch whose files cannot be read waits, and no other version of them is used.
    holds: (batchId: string) =>
      // Asked while the driver opens, before there is one to read the state from: the files of the
      // batches are read by then.
      (driver === undefined || projects.unread(driver.state(), batchId) === undefined) &&
      callerHolds(batchId),
    // It still says in its status comment why it waits.
    waiting: {
      waits: (batchId) => projects.failure(batchId) !== undefined && callerHolds(batchId),
      effects: {
        due: (state, batchId) => {
          const { status } = built.current();
          return effectOwners.noting(status.target, () => status.due(state, batchId));
        },
        target: effectOwners.target,
      },
    },
    reading: (batchId) => projects.readOf(state(), batchId, signal),
    ...(setup.checkConcurrency === undefined ? {} : { checkConcurrency: setup.checkConcurrency }),
    // A Brett step's mutants run the repository's tests, so its attempt takes a check slot too.
    takesCheckSlot: (ref) => built.of(ref).attempts.mutates(ref),
    // So does a brewer's own test run, which holds a lock in the work root.
    testRuns: () => testRunsHeld(setup.workRoot),
    serveRuns: () => {
      try {
        const runs = driverRuns(setup.workRoot, CELLAR_OWNER);
        unlooked = false;
        return runs;
      } catch (error) {
        // A lock that cannot be looked at counts as serve's: a brew queues behind it, never fails its
        // drive over it. Said once, until a look works again.
        if (!unlooked)
          say(
            `could not tell whether serve runs, so a check queues as if it does: ${messageOf(error)}`,
          );
        unlooked = true;
        return true;
      }
    },
    ...(sessions === undefined ? {} : { sessions }),
    stateBranch,
    free,
    limits: (ref) => built.of(ref).plans.limits(ref),
    get openOrders() {
      return live().intake.openOrders;
    },
    get lessonRepeats() {
      return live().lessonRepeats;
    },
    brewery: setup.brewery,
    outDoc: (ref) => built.of(ref).plans.outDoc(ref),
    worktrees,
    basesOf: (ref) =>
      Promise.all(
        built
          .of(ref)
          .plans.otherRepositories(ref)
          .map(async (repo) => ({ repo, commit: await baseOf(repo, signal) })),
      ),
    // A check step runs no claude, so it has no session.
    brews: (ref) => !built.of(ref).isCheck(ref),
    get agent() {
      return live().agent;
    },
    // Read at each start, so a step's changed agent counts from its next attempt.
    stepAgent: (ref) => built.of(ref).plans.stepAgent(ref),
    // A brewer that only reads plans a Brewery order in a checkout of every repository, in the
    // recipe its attempt was scheduled under.
    reads: (ref) => built.of(ref).attempts.reads(ref),
    // A retry continues the session of a brewer that resumes, but an interactive step's: its
    // session opens anew, with the whole prompt, unless its out doc was refused. An answer
    // continues it for every brewer except an interactive step's, with no say of this.
    resumes: resumes ?? ((ref) => built.of(ref).attempts.resumes(ref)),
    alsoCleans: [attemptSettingsCleaner(setup.workRoot)],
    effects: {
      ...first.effects,
      due: (state, batchId) => {
        const { effects } = built.current();
        return effectOwners.noting(effects.target, () => effects.due(state, batchId));
      },
      target: effectOwners.target,
      recorded: (state, batchId) => built.current().effects.recorded(state, batchId),
    },
    // What reads the order of a stocktake batch: the body of its Brewery issue.
    stocktake: {
      orderText: async (batchId) => orderText({ issue: batchOf(state(), batchId).issue }),
      // The last stocktake's findings file, on the audits branch as the remote holds it now.
      earlierText: async (repo) => {
        if (audits === undefined) return undefined;
        // Named before the open: a throw between open and read would keep the branch held.
        const file = findingsPathOf(repo);
        const path = await audits.worktree.open(AUDITS_BRANCH);
        return audits.worktree.read(path, file);
      },
    },
    actions: {
      due: (state, ref) => {
        const { actions } = built.begin(ref);
        return actionOwners.noting(actions.target, () => actions.due(state, ref));
      },
      ending: (state, ref) => built.of(ref).actions.ending(state, ref),
      target: actionOwners.target,
    },
    orderCheck,
    // Before any attempt of a pull request a person claimed, whether it is still at the head they
    // approved.
    headCheck: createPullRequestHeadCheck({ reads: githubPullRequestReads(reads) }),
    docsSkip: (ref) => built.of(ref).docsSkip(ref),
    scoutSkip: (ref) => built.of(ref).scoutSkip(ref),
    // And whether it is a Dependabot bump whose Tasters need not run, and whose system run does.
    bumpCheck: createBumpCheck(githubBumpReads(reads)),
    runsSystem: (ref) => built.of(ref).runsSystem(ref),
    orderSecrets: (...args) => built.current().orderSecrets(...args),
    report,
    ...(doing === undefined ? {} : { doing }),
    ...(drove === undefined ? {} : { drove }),
    ...(timed === undefined ? {} : { timed }),
  });
  driver = {
    ...inner,
    // After the tick, which renews the leases, so a slow GitHub delays none of them.
    tick: async () => {
      await inner.tick();
      await visibilities.read(signal);
    },
  };
  opened.driver = driver;
  const checkTree: CheckTree = (...args) => built.current().checkTree(...args);
  return {
    store,
    driver,
    reads,
    client,
    claims,
    claimant,
    baseOf,
    projects,
    pushes: first.pushes,
    checkTree,
    orderCheck,
    recipes,
  };
};

/** Closes what `opened` holds: the driver, which stops its runs and lets the lock go, or the lock. */
export const closeOpened = (opened: Opened): void => {
  const { lock, store, driver } = opened;
  opened.closed = true;
  if (driver === undefined) lock.release();
  else driver.close();
  store?.close();
};
