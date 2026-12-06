// The wiring a driver on the real machine runs on (ADR 0063, ADR 0123), shared by `foedrum serve`
// and `foedrum brew`: under a lock the caller took, it opens the event store and the state branch,
// each repository's attempt worktrees, GitHub through gh, the status comments (ADR 0072) and the
// claim effects, the attempt plans, the check runner and the guards, and the driver with the real
// runner. Each caller says which batches its driver takes.

import { dirname, join } from 'node:path';
import { createAttemptPlans } from '../brewers/attempt-plans.ts';
import { attemptSettingsCleaner } from '../brewers/attempt-settings-cleanup.ts';
import { type CheckTree, createCheckRunner } from '../checks/check-runner.ts';
import { markGaugerFindings } from '../checks/kept-findings.ts';
import { keptTestsReader } from '../checks/kept-tests-read.ts';
import { mutated } from '../checks/mutant-run.ts';
import { needsTestMap } from '../checks/red-proof.ts';
import { surveyed } from '../checks/survey.ts';
import { addedUnmeasured, refusalCommit, sensitivePathsOf, testMaps } from '../checks/test-map.ts';
import { guardTests } from '../checks/tests-guard.ts';
import type { AttemptRef } from '../engine/attempt-key.ts';
import { baseConflictEffects } from '../engine/base-check.ts';
import type { BrewerRunner, RunningAttempt } from '../engine/brewer-runner.ts';
import { breweryCloseEffects } from '../engine/brewery-closes.ts';
import { checksRerunEffects } from '../engine/checks-rerun.ts';
import { claimEffects } from '../engine/claim-effects.ts';
import { breweryIssueOf } from '../engine/claim-orders.ts';
import { createCommandLog } from '../engine/command-log.ts';
import {
  type Doing,
  type Driver,
  type DriverActions,
  type DriverNotice,
  openDriver,
  type RepositoryWorktrees,
  repositoryOf,
} from '../engine/driver.ts';
import type { DriverLock } from '../engine/driver-lock.ts';
import { combineEffects } from '../engine/effects.ts';
import type { EventStore } from '../engine/event-store.ts';
import { attemptRecipeOf } from '../engine/fold.ts';
import { gaugerInRecipe } from '../engine/guard-refusal.ts';
import { type Claimant, type ClaimHost, same } from '../engine/issue-claims.ts';
import { keepOutDocs, markOutDocs } from '../engine/kept-out-docs.ts';
import { laneLabelEffects } from '../engine/lane-labels.ts';
import { mergeBriefEffects } from '../engine/merge-brief-post.ts';
import { createOrderCheck } from '../engine/order-changes.ts';
import { planCommentOf, planEffects } from '../engine/plan-comment.ts';
import { planIssueEffects } from '../engine/plan-issues.ts';
import { preExistingIssueEffects } from '../engine/pre-existing-issues.ts';
import { type PullRequestRepository, pullRequestActions } from '../engine/pull-request-actions.ts';
import { rackActions, withRack } from '../engine/rack.ts';
import { readyForReviewEffects } from '../engine/ready-for-review.ts';
import { recipeLabelEffects } from '../engine/recipe-label.ts';
import { writingBrewerOf } from '../engine/recipe-writer.ts';
import { reviewReplyEffects } from '../engine/review-reply.ts';
import { siblingEffects } from '../engine/sibling-pull-requests.ts';
import { StateBranchStopError } from '../engine/state-branch.ts';
import { STATE_BRANCH, type StartResult } from '../engine/state-branch-git.ts';
import { statusEffects } from '../engine/status-comment.ts';
import { stepRunner } from '../engine/step-runner.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { githubChecksRerun } from '../github/checks.ts';
import { githubClaimHost } from '../github/claims.ts';
import { createGitHubClient, type GitHubClient } from '../github/client.ts';
import { githubLogin } from '../github/login.ts';
import { githubIssueMarks } from '../github/marks.ts';
import { githubOrderActivity, githubOrderApproval } from '../github/order-activity.ts';
import { githubOrderComments, githubOrderText, githubOrderTitle } from '../github/order-text.ts';
import { githubPullRequestDrafts, githubPullRequests } from '../github/pull-requests.ts';
import { createGitHubReads, type GitHubReads } from '../github/reads.ts';
import { repositoryVisibilities } from '../github/repository-visibility.ts';
import { githubStatusComments } from '../github/status-comments.ts';
import { githubSubIssues } from '../github/sub-issues.ts';
import { messageOf } from '../platform/errors.ts';
import type { AwakeHold } from '../platform/keep-awake.ts';
import { worktreeClonePath } from '../workspace/attempt-worktrees-git.ts';
import { attemptBrewers } from './attempt-brewers.ts';
import type { ServeShell } from './serve.ts';
import type { ServeSetup } from './serve-config.ts';

/**
 * One tick of the driver, as every command that runs one ticks it: a tick that fails is reported
 * and the next one runs anyway, but a stop of the engine, such as another engine's push of the
 * state branch, is thrown (ADR 0027, ADR 0250).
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

/** The runner that tells `awake` of each attempt it starts and when that attempt ends (ADR 0195). */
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

/** What the wiring has opened so far, for the caller to close however far it got. */
export interface Opened {
  lock: DriverLock;
  store?: EventStore;
  driver?: Driver;
  /** Set by `closeOpened`: nothing is written to the store after it (ADR 0473). */
  closed?: boolean;
}

/** What a driver runs on once it is open. */
export interface Wired {
  store: EventStore;
  driver: Driver;
  /** One cache of conditional reads for every GitHub read (ADR 0052). */
  reads: GitHubReads;
  /** The GitHub client under them, for GraphQL (ADR 0073). */
  client: GitHubClient;
  /** The claim refs on GitHub (ADR 0043). */
  claims: ClaimHost;
  claimant: Claimant;
  /** Each repository's base and pushes, as the openPullRequest action has them (ADR 0071). */
  pushes: readonly PullRequestRepository[];
  /** The checks of a tree as the check runner reads a check step's (ADR 0203). */
  checkTree: CheckTree;
}

export interface WiringOptions {
  /** Whether the driver takes a free batch (ADR 0044). */
  takes: (batchId: string) => boolean;
  /** Which batches its owner held at its start it drives on; every one by default (ADR 0123). */
  drivesOn?: (batchId: string) => boolean;
  /**
   * Whether an attempt's retry resumes its session: by default when its brewer's `retryMode` is
   * `resume` (ADR 0117); `foedrum resume` of a running batch, always (ADR 0127). An answer resumes
   * it whatever this says (ADR 0486).
   */
  resumes?: (attempt: AttemptRef) => boolean;
  /** Whether a resumed attempt opens as a person's session: `foedrum resume`'s (ADR 0338). */
  opensResumed?: boolean;
  /** Whether the driver goes on with a batch it may hold; every one by default (ADR 0127). */
  holds?: (batchId: string) => boolean;
  /** Whether it opens an interactive step's session: `foedrum brew` on a terminal (ADR 0222). */
  sessions?: boolean;
  /**
   * Told the store before the state branch starts; what it returns runs with the start's result
   * once the store is caught up, before the setup that takes long.
   */
  starting?: (store: EventStore) => (started: StartResult) => void;
  /** Prints one line of the driver's own, a notice or a report. */
  say: (line: string) => void;
  /** Reports a driver's notice. */
  report: (notice: DriverNotice) => void;
  /** Told what the driver is about to spend time on, for a live line to name (ADR 0346). */
  doing?: (what: Doing) => void;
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
    say,
    report,
    doing,
  }: WiringOptions,
): Promise<Wired> => {
  const { signal, clock } = shell;
  const { lock } = opened;
  const store = shell.openStore(setup.store);
  opened.store = store;
  // Rebuilds or catches up the store from the branch (ADR 0011, ADR 0024).
  const stateBranch = shell.stateBranch(store);
  const caughtUp = starting?.(store);
  const started = await stateBranch.start();
  caughtUp?.(started);
  const worktrees: RepositoryWorktrees[] = [];
  // Each repository's fetch, by its worktree manager: a plan's base it has no ref of (ADR 0233).
  const fetches = new Map<string, () => Promise<void>>();
  const pushes: PullRequestRepository[] = [];
  for (const repository of setup.repositories) {
    const { repo, base, alias } = repository;
    const manager = await shell.worktrees(repository);
    fetches.set(repo.toLowerCase(), () => manager.fetch());
    // The pull request goes into the branch the attempts start from (ADR 0071).
    const into = base.slice(base.indexOf('/') + 1);
    const push = shell.push(repository);
    // The last check before the pull request merges that branch as the push fetches it (ADR 0164).
    const merge = { base: into, push, worktree: shell.merge(repository) };
    worktrees.push({ repo, base, ...(alias === undefined ? {} : { alias }), manager, merge });
    // The test map is a sensitive path where the repository keeps it (ADR 0274).
    const sensitivePaths = sensitivePathsOf({
      ...repository,
      testMap: repository.testMap === undefined ? 'repo' : 'brewery',
    });
    pushes.push({
      repo,
      base: into,
      push,
      ...(sensitivePaths.length === 0 ? {} : { sensitivePaths }),
      unmeasured: async (since, commit, signal) =>
        addedUnmeasured(await mapAt(repo, since, signal), await mapAt(repo, commit, signal)),
    });
  }
  const client = createGitHubClient({
    exec: shell.gh,
    hostname: setup.github.hostname,
    // GitHub's rate-limit pause runs on the driver's clock, which also decides when to poll.
    now: () => clock().getTime(),
  });
  // One cache of conditional reads for the intake, the marks and the orders' text (ADR 0052).
  const reads = createGitHubReads(client);
  const claims = githubClaimHost(client);
  // gh's login: the status comments and the claim marks count only its own (ADR 0072, ADR 0073).
  const login = await githubLogin(client, signal);
  const claimant: Claimant = { brewery: setup.brewery, login };
  const comments = githubStatusComments({ client, reads, login });
  // Where both comments link a plan's out doc, on the Brewery's state branch (ADR 0266).
  const stateBranchUrl = `https://${setup.github.hostname}/${setup.brewery}/blob/${STATE_BRANCH}`;
  const status = statusEffects({
    brewery: setup.brewery,
    comments,
    recipes: setup.recipes,
    clock,
    stateBranchUrl,
    login,
    // The plan comment, on the batch's Brewery issue, which the status comment links (ADR 0275).
    planComment: (state, batchId) => {
      const batch = state.batches.get(batchId);
      const comment = planCommentOf(state, batchId);
      const issue = batch === undefined ? undefined : breweryIssueOf(state, batch);
      return comment === undefined || issue === undefined
        ? undefined
        : `https://${setup.github.hostname}/${setup.brewery}/issues/${issue}#issuecomment-${comment}`;
    },
  });
  // Each order's plan, one comment on its issue edited in place (ADR 0233).
  const planComments = planEffects({
    brewery: setup.brewery,
    comments,
    stateBranchUrl,
    login,
  });
  const marks = githubIssueMarks({ client, reads, login });
  // Each Brewery issue's lane label, through the ledger as its status comment (ADR 0154).
  const labels = laneLabelEffects({ brewery: setup.brewery, host: marks });
  // The recipe an answer to the Innkeeper chose, as a label on the issue, once (ADR 0232).
  const recipeLabels = recipeLabelEffects({ brewery: setup.brewery, host: marks });
  // A claimed batch the store has keeps its marks and release due, intake or not (ADR 0050).
  const claimed = [
    ...createCommandLog({ store, recipes: setup.recipes }).state().batches.values(),
  ].some((batch) => batch.repo !== undefined);
  // A conflict with a base that moved, posted on its pull request (ADR 0198), and a failing check
  // on its merged tree, which says when the recipe sends the batch back to fix it (ADR 0226).
  const conflicts = baseConflictEffects({ marks, recipes: setup.recipes });
  // A ready pull request's merge brief, on it, its title read as an issue's (ADR 0225).
  const briefs = mergeBriefEffects({
    host: {
      find: comments.find,
      create: comments.create,
      title: marks.title,
      hidden: comments.hidden,
      hide: comments.hide,
    },
    recipes: setup.recipes,
    redProof: (recipe) => setup.checks.redProof(recipe)?.id,
    login,
  });
  // What a review round did with each remark, replied on the pull request (ADR 0432).
  const replies = reviewReplyEffects({ host: { find: comments.find, create: comments.create } });
  // The failed checks a round's brewer judged not this change's, run again once (ADR 0432).
  const reruns = checksRerunEffects({ host: githubChecksRerun(client) });
  // An approved plan's sub-orders, as Brewery sub-issues through the ledger (ADR 0285), first, so
  // a pass opens them all before the comments that name them are written.
  const subIssues = githubSubIssues({ client, brewery: setup.brewery, login });
  const planIssues = planIssueEffects({ subIssues });
  // A merged batch's pre-existing findings, as Brewery issues before the status comment that links
  // them is written (ADR 0356).
  const preExisting = preExistingIssueEffects({
    host: { ...subIssues, createLabel: marks.createLabel },
    brewery: setup.brewery,
  });
  const pullRequests = githubPullRequests({ client, reads, login: async () => login });
  // A pull request is ready for review while its merge brief is current, else a draft (ADR 0350).
  const drafts = readyForReviewEffects({ host: githubPullRequestDrafts({ client, reads }) });
  // Who can read each repository, read now and, while it could not be, after each tick: a pull
  // request names no sibling in a repository fewer people can read (ADR 0300).
  const visibilities = repositoryVisibilities(
    client,
    setup.repositories.map(({ repo }) => repo),
  );
  await visibilities.read(signal);
  // Each sub-order pull request's section naming its order's others, as they open and end (ADR 0292).
  const siblings = siblingEffects({ host: pullRequests, visibility: visibilities.of });
  // A Brewery issue whose batch's pull requests merged, closed with a comment (ADR 0296).
  const closes = breweryCloseEffects({ marks, brewery: setup.brewery, login });
  // Who approves a claimed order's issue, and by which labels (ADR 0359, ADR 0368).
  const approvers = {
    users: setup.intake.users,
    filterOf: (repo: string) =>
      setup.intake.repositories.find((each) => same(each.repo, repo))?.filter,
  };
  // A claim's effects only where a batch can be claimed: one list, so no source is left out of one.
  const effects = combineEffects(
    planIssues,
    preExisting,
    status,
    planComments,
    labels,
    recipeLabels,
    conflicts,
    briefs,
    replies,
    reruns,
    drafts,
    siblings,
    closes,
    ...(setup.intake.repositories.length > 0 || claimed
      ? [
          claimEffects({
            claimant,
            marks,
            claims,
            // A repository with no intake filter has no label: no issue carries it, so a cancel
            // finds it removed already (ADR 0466).
            intakeLabel: (repo) => approvers.filterOf(repo)?.labels[0] ?? '',
          }),
        ]
      : []),
  );
  // The login was read at the start, for the status comments (ADR 0072).
  const pullRequestAction = pullRequestActions({
    brewery: setup.brewery,
    repositories: pushes,
    host: pullRequests,
    orderTitle: githubOrderTitle(reads, setup.brewery),
    visibility: visibilities.of,
    login,
    writerOf: (recipe) => writingBrewerOf(setup.recipes, setup.brewers, recipe),
  });
  const tools = new Map(setup.repositories.map(({ repo, tools }) => [repo.toLowerCase(), tools]));
  let driver: Driver | undefined;
  const state = () => {
    if (driver === undefined) throw new Error('the driver is not open yet');
    return driver.state();
  };
  const repositoryNamed = (repo: string) =>
    setup.repositories.find((repository) => sameRepo(repository.repo, repo));
  // The clone a repository's worktrees are added to: where git reads an attempt's commits, never
  // its worktree (ADR 0074, ADR 0078).
  const repositoryCalled = (repo: string) => {
    const repository = repositoryNamed(repo);
    if (repository === undefined) throw new Error(`${repo} is no repository of this Brewery`);
    return repository;
  };
  const clone = (repo: string) => worktreeClonePath(setup.workRoot, repositoryCalled(repo));
  // A repository's test map at a commit of its clone, or the Brewery's for it (ADR 0274).
  const mapKeptIn = (repo: string) =>
    repositoryNamed(repo)?.testMap === undefined ? 'repo' : 'brewery';
  const mapAt = testMaps({
    git: shell.git,
    clone,
    keptIn: mapKeptIn,
    brewery: (repo) => repositoryNamed(repo)?.testMap?.text,
  });
  const mapLog = createCommandLog({ store, recipes: setup.recipes });
  // Rack's actions beside the pull request's, where the state branch archives (ADR 0383).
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
            state,
            store,
            shelf: { shelve, dates, drop },
            issueState: marks.issueState,
            // The Brewery's .foedrum/tmp, beside its store.
            temporary: join(dirname(setup.store), 'tmp'),
            clock,
          }),
        );
  const plans = createAttemptPlans({
    state,
    brewers: setup.brewers,
    models: setup.models,
    repoTools: (repo) => tools.get(repo.toLowerCase()) ?? [],
    // Every attempt of a brewer with a shell gets its repository's dependencies first (ADR 0163).
    repoSetup: (repo) => repositoryNamed(repo)?.setup,
    // The Maltster reads the test line it maps the reports of (ADR 0376).
    repoTestLine: (repo) => repositoryNamed(repo)?.checks.test,
    // A brewer that writes code runs the quick checks before its end, the red step's tests among
    // them (ADR 0381).
    repoChecks: (repo) => repositoryNamed(repo)?.checks,
    provenStep: (recipe) => setup.checks.redProof(recipe)?.of,
    // Where a commit-producing attempt's commits are counted (ADR 0074).
    clone,
    // A plan's paths are checked in each repository once it is done (ADR 0233).
    repositories: setup.repositories,
    // A base its clone has no ref of yet is fetched once, by its worktree manager (ADR 0233).
    fetchBase: async (repo) => {
      const fetch = fetches.get(repo.toLowerCase());
      if (fetch === undefined) throw new Error(`${repo} is no repository of this Brewery`);
      await fetch();
    },
    sandbox: setup.sandbox,
    workRoot: setup.workRoot,
    env: setup.brewerEnv,
    orderText: githubOrderText(reads, setup.brewery),
    orderComments: githubOrderComments(reads, setup.brewery, login),
    // A claimed order's comments are those its approval approved, read as the order check reads it
    // (ADR 0373).
    approval: githubOrderApproval(reads, approvers),
    ...(opensResumed === undefined ? {} : { opensResumed }),
    // A Taster's change is read by the engine, so the Taster runs no git (ADR 0161).
    git: shell.git,
    // The system map is recorded where a base moved, its modules from the test map (ADR 0317).
    recordMap: (event) => {
      const decision = mapLog.issue({ kind: 'record', event }, clock());
      if (decision.kind !== 'accepted')
        say(`the system map of ${event.repo} was not recorded: ${decision.reason}`);
    },
    testMapAt: mapAt,
    mapUnread: (repo, reason) => say(`the system map of ${repo} was not read: ${reason}`),
    // A brewer that asks for house yeast gets the rules that match its change (ADR 0169).
    houseYeast: {
      files: setup.houseYeast ?? [],
      keptIn: (repo) => repositoryNamed(repo)?.houseYeast ?? 'repo',
    },
  });
  // A check step's commands run in the brewers' environment, without a token variable (ADR 0069);
  // as the same OS user they can still start gh, which answers from its login (ADR 0073, #204).
  const checks = createCheckRunner({
    state,
    checks: setup.checks,
    repositoryChecks: (repo) => repositoryNamed(repo)?.checks,
    testReport: (repo) => repositoryNamed(repo)?.testReport,
    // A Brewery-kept map that is stale is named, never failed for: a batch cannot change it (ADR 0282).
    testMap: { at: mapAt, keptIn: mapKeptIn },
    // The Cellarman's step is the one whose brewer keeps the red proof's tests (ADR 0474).
    cellarman: (recipe, stepId) =>
      setup.brewers.find(recipe, stepId)?.brewer.guards.includes('testsUnchanged') === true,
    exec: shell.exec,
    // A repository's setup installs before the checks, with the network (ADR 0140).
    setup: { of: (repo) => repositoryNamed(repo)?.setup, exec: shell.setup },
    git: shell.git,
    clone,
    env: setup.brewerEnv,
    clock,
  });
  // What the batch's recipe schedules next, a check or a red proof, is the batch's (ADR 0309).
  const recipeOf = (batchId: string) => state().batches.get(batchId)?.recipe?.name;
  // An attempt's brewer is the one of the recipe it was scheduled under, as its plan's (ADR 0310).
  const attempts = attemptBrewers({ state, brewers: setup.brewers, models: setup.models });
  // A survey needs no session for a fresh map, or one the Brewery keeps; the Maltster's commits
  // change the test map only (ADR 0298).
  const surveying = surveyed({
    runner: shell.runner(setup.claude, plans.plan),
    state,
    surveys: attempts.surveys,
    mapOnly: (ref) => attempts.guarded(ref, 'testMapOnly'),
    testMap: mapAt,
    keptIn: mapKeptIn,
    git: shell.git,
    clone,
    clock,
  });
  // The brewer of a step with the testsUnchanged guard keeps the red proof's tests (ADR 0078, ADR 0274).
  const guarded = guardTests({
    runner: surveying,
    state,
    // The attempt's brewer has the guard; the batch's recipe says which step's tests it proves red.
    protects: (ref) =>
      attempts.guarded(ref, 'testsUnchanged')
        ? setup.checks.redProof(recipeOf(ref.batchId) ?? '')?.of
        : undefined,
    git: shell.git,
    clone,
    // Where a repository's map lists modules, every line the red step added to a test file stays.
    testMap: mapAt,
    clock,
  });
  // A Brett attempt's mutants run in scratch trees once its session ends (ADR 0313).
  const { commitTree } = shell;
  const mutating =
    commitTree === undefined
      ? guarded
      : mutated({
          runner: guarded,
          state,
          mutates: attempts.mutates,
          git: shell.git,
          clone,
          testMap: mapAt,
          tree: (repo) => commitTree(repositoryCalled(repo)),
          testRun: checks.testRun,
          clock,
        });
  // A Taster's findings that name a place the Gauger's tests guard keeps go back to the Gauger, in
  // the recipe the attempt was scheduled under (ADR 0528, ADR 0310).
  const brewer = markGaugerFindings({
    runner: mutating,
    keptOf: keptTestsReader({
      state,
      provenOf: (ref) => gaugerInRecipe(setup.recipes, attemptRecipeOf(state(), ref), ref.stepId),
      git: shell.git,
      clone,
      testMap: mapAt,
    }),
  });
  const isCheck = ({ batchId, stepId }: AttemptRef) => {
    const recipe = recipeOf(batchId);
    return recipe !== undefined && setup.checks.find(recipe, stepId) !== undefined;
  };
  const runner = stepRunner({
    brewer,
    check: checks,
    isCheck,
    // A batch whose red proof would run needs a test map from the start, or a survey that proposes
    // one, so no brewer spends tokens on a batch that cannot prove its tests red (ADR 0297).
    refuse: (ref) => {
      const { batchId } = ref;
      const current = state();
      const batch = current.batches.get(batchId);
      const name = batch?.recipe?.name;
      const proof = name === undefined ? undefined : setup.checks.redProof(name);
      if (batch === undefined || name === undefined || proof === undefined) return undefined;
      if (setup.recipes.find(name)?.skip(batch, proof.id) !== undefined) return undefined;
      let repo: string;
      try {
        repo = repositoryOf(current, batchId, worktrees).repo;
      } catch {
        // The driver fails the attempt with the reason when it makes its worktree.
        return undefined;
      }
      // A survey cannot write the Brewery: its map is there from the start, or never (ADR 0282).
      if (mapKeptIn(repo) === 'brewery') {
        return repositoryNamed(repo)?.testMap?.text === undefined
          ? needsTestMap(name, repo, 'brewery')
          : undefined;
      }
      // A repository that keeps its test map has its survey propose one (ADR 0298).
      const survey = setup.checks.surveyCheck?.(name);
      if (survey !== undefined && setup.recipes.find(name)?.skip(batch, survey.id) === undefined) {
        return undefined;
      }
      // Read where the batch started, or where this attempt did while none succeeded there: a map
      // that cannot be read is the red proof's to name (ADR 0274).
      const at = refusalCommit(batch, ref, repo);
      if (at === undefined) return undefined;
      return mapAt(repo, at).then((read) =>
        read.kind === 'none' ? needsTestMap(name, repo, 'repo') : undefined,
      );
    },
  });
  const inner = await openDriver({
    store,
    // Each out doc read is kept for the state branch before its step.finished (ADR 0103).
    runner: keepOutDocs({
      runner: markOutDocs(shell.awake === undefined ? runner : heldAwake(runner, shell.awake)),
      store,
      closed: () => opened.closed === true,
      report: (error, { batchId, stepId, attempt }) =>
        say(
          `the out doc of ${batchId} ${stepId}#${attempt} was not kept for the state branch: ${messageOf(error)}`,
        ),
    }),
    recipes: setup.recipes,
    clock,
    lock: () => lock,
    takes,
    ...(drivesOn === undefined ? {} : { drivesOn }),
    ...(holds === undefined ? {} : { holds }),
    // The Brewery's cap on check steps that run at once (ADR 0526).
    ...(setup.checkConcurrency === undefined ? {} : { checkConcurrency: setup.checkConcurrency }),
    // A Brett step's mutants run the repository's tests, so its attempt takes a check slot too.
    takesCheckSlot: attempts.mutates,
    ...(sessions === undefined ? {} : { sessions }),
    stateBranch,
    limits: plans.limits,
    openOrders: setup.intake.openOrders,
    outDoc: plans.outDoc,
    worktrees,
    // A check step runs no claude, so it has no session (ADR 0116).
    brews: (ref) => !isCheck(ref),
    // A brewer that only reads plans a Brewery order in a checkout of every repository, in the
    // recipe its attempt was scheduled under (ADR 0301).
    reads: attempts.reads,
    // The family of the model the brewer's step runs on says which
    // closed usage window holds it (ADR 0215).
    family: attempts.family,
    // A retry continues the session of a brewer that resumes (ADR 0117), but an interactive
    // step's: its session opens anew, with the whole prompt (ADR 0222). An answer continues it
    // for every brewer, with no say of this (ADR 0486).
    resumes: resumes ?? attempts.resumes,
    alsoCleans: [attemptSettingsCleaner(setup.workRoot)],
    effects,
    actions: rackOf(pullRequestAction),
    // Before each attempt of a claimed order, what changed on its issue since someone in users
    // approved it: anything asks the engineer (ADR 0368).
    orderCheck: createOrderCheck({
      activity: githubOrderActivity(reads, client),
      login,
      ...approvers,
    }),
    report,
    ...(doing === undefined ? {} : { doing }),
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
  return { store, driver, reads, client, claims, claimant, pushes, checkTree: checks.checkTree };
};

/** Closes what `opened` holds: the driver, which stops its runs and lets the lock go, or the lock. */
export const closeOpened = (opened: Opened): void => {
  const { lock, store, driver } = opened;
  opened.closed = true;
  if (driver === undefined) lock.release();
  else driver.close();
  store?.close();
};
