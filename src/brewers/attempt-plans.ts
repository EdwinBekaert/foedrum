// The attempt plans' shell: for an attempt the driver started, it finds the brewer of its step,
// reads git, the files and the issues the brewer's inputs need, through the modules it wires
// (clone-reads.ts, attempt-repositories.ts, attempt-changes.ts, attempt-house-yeast.ts,
// attempt-input-texts.ts, attempt-input-list.ts, attempt-rebuilds.ts), and makes the settings
// file's folder; attempt-plan.ts and the pure modules its header names decide the plan. The rules
// are docs/design/recipes/how-a-brewer-runs.md's.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { redTestFiles } from '../checks/red-tests.ts';
import { checksEnv, setupRunOf } from '../checks/setup.ts';
import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import { mergeResults, mergeRouteOf, startMergeOf } from '../engine/base-merge.ts';
import type { AttemptLimits, AttemptStart } from '../engine/brewer-runner.ts';
import { attemptRecipeOf, type Batch, brewerRefOf, proofOf, roundRouteOf } from '../engine/fold.ts';
import { mayQuoteIn } from '../engine/learning-changes.ts';
import { checkLayers, checkProposals, type ProposalCheck } from '../engine/learning-list.ts';
import { type BaseRule, lessonFactsOf, recordedSources } from '../engine/learnings.ts';
import { SHELL_WORDS } from '../engine/outside-paths.ts';
import { outsideQuestionsOf } from '../engine/outside-questions.ts';
import { panelBoundsOf } from '../engine/pilot-actions.ts';
import { ranIn } from '../engine/ran-in.ts';
import { reviewsAPlan, type StepBrewer } from '../engine/recipe-files.ts';
import { releaseInput } from '../engine/release-input.ts';
import { scopeAt } from '../engine/scope-review.ts';
import {
  afterAnswer,
  afterDriverStop,
  afterLimitStop,
  afterMove,
  afterOverrun,
  afterRefusedOutDoc,
  checkoutsOf,
  commentsHeardBy,
  heardKey,
  lostSessionFolder,
  mapsReadIn,
  startsAs,
  switchesLogin,
  usageRecordedOn,
} from '../engine/session-resume.ts';
import { askedOf } from '../engine/shelf.ts';
import { agentOfStep } from '../engine/step-agents.ts';
import { stocktakePlan } from '../engine/stocktake.ts';
import { walkedFindings } from '../engine/stocktake-decisions.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { readOutDocFile } from '../platform/bounded-read.ts';
import { checksRunUnsandboxed } from '../platform/check-sandbox.ts';
import type { AttemptReads, HeardComments, WorktreeRef } from '../schemas/events.ts';
import type { Proposed } from '../schemas/learning-list.ts';
import { BREWERY } from '../schemas/lesson.ts';
import { chainOf, type ModelLevel } from '../schemas/models.ts';
import { GAUGE, OutDocFrontmatter, PULL_REQUEST, TASTING } from '../schemas/out-doc.ts';
import { ORDER_SCHEMAS, PILOT_PANEL } from '../schemas/pilot-panel.ts';
import { type RecipesOf, STOCKTAKE_PLAN } from '../schemas/plan.ts';
import { parseRule } from '../schemas/primitives.ts';
import { attemptBranch, ownRemote, stateWorktreePath } from '../workspace/attempt-worktrees.ts';
import type { AttemptPlan } from './agent.ts';
import { createChangeReads } from './attempt-changes.ts';
import { batchReadBy, heldTo } from './attempt-held.ts';
import { createHouseYeastReads } from './attempt-house-yeast.ts';
import { createInputsFor } from './attempt-input-list.ts';
import { createInputTexts } from './attempt-input-texts.ts';
import { answersOf } from './attempt-notes.ts';
import { planAttempt } from './attempt-plan.ts';
import type { AttemptPlansOptions } from './attempt-plans-options.ts';
import { createRebuilds } from './attempt-rebuilds.ts';
import { listOf, otherRepositories, repositoriesListed } from './attempt-recipe-lists.ts';
import { createRepositoryReads } from './attempt-repositories.ts';
import { handBackInputOf, retryInputOf } from './attempt-retries.ts';
import {
  docsTakeOf,
  failedCheckRouteOf,
  findingsRouteOf,
  groupOfStep,
  joinedRouteOf,
  keptMergeInput,
  mergeBranchOf,
  metByRoute,
  noCommitAnswersOf,
  routeInput,
  startsAfterCommittedRound,
} from './attempt-routes.ts';
import {
  attemptLimits,
  digestOf,
  outDocCopyOf,
  type Resumed,
  scoutFolderOf,
  settingsFileOf,
} from './attempt-session.ts';
import { knowsAccountSwitch } from './claude/command.ts';
import { createCloneReads } from './clone-reads.ts';
import { breweryLayers } from './house-yeast.ts';
import type { PromptInput } from './prompt.ts';
import { recordedIn, runRecordInput } from './run-record.ts';
import { sendBackChecks } from './send-back.ts';

export interface AttemptPlans {
  /** The plan of an attempt the driver started; rejects when it cannot be made. */
  plan(attempt: AttemptStart): Promise<AttemptPlan>;
  /** The agent the step of an attempt names in that recipe, if it names one. */
  stepAgent(ref: AttemptRef): string | undefined;
  /** The model level of the brewer of an attempt's step, undefined without one. */
  level(ref: AttemptRef): ModelLevel | undefined;
  /** The limits of an attempt, from the brewer of its step in the recipe it was scheduled under. */
  limits(ref: AttemptRef): AttemptLimits;
  /**
   * The out doc of the brewer of an attempt's step in the recipe it was scheduled under; undefined
   * without one.
   */
  outDoc(attempt: AttemptRef): string | undefined;
  /**
   * The other repositories whose base the start of an attempt in one repository's worktree records,
   * for the recipe lists it is given.
   */
  otherRepositories(attempt: AttemptRef): string[];
  /**
   * The inputs a finished attempt read, made again from the batch as it stood when the attempt
   * started: each out doc and the plan is the state branch's copy of the attempt it read, without
   * its handover, and the order's comments are those up to the attempt's `commentsHeard`. The
   * change, its round's change and the earlier findings are read from git and the batch as they
   * stood then. An input no copy holds any more is left out; it rejects for an attempt the store
   * does not hold, and for what it cannot read.
   */
  rebuildInputs(ref: AttemptRef): Promise<PromptInput[]>;
}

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
 * it started the attempt, or for one with none of its own, the worktree its session took over or
 * continues; none before it started.
 */
const worktreeOf = (
  batch: Batch | undefined,
  ref: AttemptRef,
): { worktree: WorktreeRef; madeBy: AttemptRef } | undefined => {
  const started = startedOf(batch, ref);
  const step = batch?.steps.get(ref.stepId);
  const ran = started === undefined || step === undefined ? undefined : ranIn(step, started);
  if (started === undefined || ran === undefined) return undefined;
  // An attempt with no worktree of its own runs where the driver recreated that one.
  const path = started.session?.worktree ?? ran.worktree.path;
  return { worktree: { ...ran.worktree, path }, madeBy: { ...ref, attempt: ran.attempt } };
};

/** The highest comment id per issue that `inputs` hold; none without a comment. */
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

/**
 * The digests of what the brewer reads: its file as loaded, each input by name, each
 * comment by id and each rule by id, in the order the prompt holds them.
 */
const readsOf = (
  { brewer, instructions }: StepBrewer,
  inputs: readonly PromptInput[],
): AttemptReads => ({
  brewer: digestOf(JSON.stringify([brewer, instructions])),
  // Every named input, the engine's own too (`retry`, `route`): a name may repeat, so compare in order.
  inputs: inputs.flatMap(({ name, source, text }) =>
    name === undefined || source.kind === 'comment' || source.kind === 'house-yeast'
      ? []
      : [{ name, digest: digestOf(text) }],
  ),
  comments: inputs.flatMap(({ source, text }) =>
    source.kind === 'comment'
      ? [{ repo: source.repo, issue: source.issue, id: source.comment, digest: digestOf(text) }]
      : [],
  ),
  rules: inputs.flatMap(({ source, text }) =>
    source.kind === 'house-yeast' ? [{ id: source.rule, digest: digestOf(text) }] : [],
  ),
});

/** What an attempt without a brewer is limited to: the plan then fails it, before it runs. */
const noBrewer: AttemptLimits = { outDoc: { file: 'out.md', schema: OutDocFrontmatter } };

export function createAttemptPlans(options: AttemptPlansOptions): AttemptPlans {
  const { state, brewers, workRoot, platform = process.platform, files = realFiles } = options;

  // The brewer of an attempt's step in the recipe it was scheduled under, which the batch may have
  // left since; in its batch's recipe for an attempt that recorded none, undefined without one. A
  // prove attempt has the brewer of the attempt it proves, not of its own step.
  const brewerOf = (ref: AttemptRef) => {
    const of = brewerRefOf(state(), ref);
    const recipe = attemptRecipeOf(state(), of);
    return recipe === undefined
      ? undefined
      : brewers.find(recipe, of.stepId, askedOf(state(), of.batchId, options.repositories));
  };

  const outDocOf = (ref: AttemptRef) => brewerOf(ref)?.brewer.output.doc;

  const stateRoot = stateWorktreePath(workRoot);

  // The rules each attempt's learnings input listed, which its curations are held to: both runners
  // plan an attempt, a resumed one too, before they read its out doc.
  const listedFor = new Map<string, { ref: AttemptRef; rules: readonly BaseRule[] }>();

  // An ended attempt's out doc is not read again, so its list is dropped: a serve lives long.
  const forgetEnded = () => {
    for (const [key, { ref }] of listedFor) {
      if (startedOf(state().batches.get(ref.batchId), ref) === undefined) listedFor.delete(key);
    }
  };

  // The layers and the store's word on a learning list's proposals, read when its out doc is.
  const { lessonRepeats } = options;
  const checkOfList =
    (ref: AttemptRef) =>
    (proposals: readonly Proposed[]): ProposalCheck => {
      const { houseYeast, repositories = [] } = options;
      // The layers the Brewery's files hold need no plan.
      const listed =
        listedFor.get(attemptKey.encode(ref))?.rules ??
        (houseYeast === undefined ? [] : breweryLayers(houseYeast, repositories));
      const layered = checkLayers(proposals, listed);
      if (lessonRepeats === undefined) return layered;
      const now = state();
      const counted = checkProposals(
        recordedSources(now, layered.kept),
        lessonFactsOf(now),
        lessonRepeats,
      );
      return {
        kept: counted.kept,
        refused: [...layered.refused, ...counted.refused],
        store: now,
        // The list's question goes to the Brewery issue's status comment.
        mayQuote: mayQuoteIn(options.readers, BREWERY),
      };
    };

  const cloneReads = createCloneReads(options);
  const { planRepositories, refreshMap } = createRepositoryReads(options, cloneReads);
  const changeReads = createChangeReads(cloneReads);
  const houseYeastReads = createHouseYeastReads(cloneReads, options);
  const inputTexts = createInputTexts(options, { files, stateRoot });
  const { orderCommentsFor } = inputTexts;
  const { inputsFor, testChangedFor, curatableFor } = createInputsFor(options, {
    platform,
    files,
    refreshMap,
    ...inputTexts,
    ...changeReads,
    ...houseYeastReads,
    isAncestor: cloneReads.isAncestor,
  });
  const { rebuilt, proofInputs } = createRebuilds(options, {
    brewerOf,
    inputsFor,
    ...houseYeastReads,
  });

  return {
    plan: async ({ ref }) => {
      forgetEnded();
      const { batchId, stepId, attempt } = ref;
      const batch = state().batches.get(batchId);
      const ranIn = worktreeOf(batch, ref);
      const started = startedOf(batch, ref);
      const session = started?.session;
      // A Brewery order's read-only attempt runs in its folder of checkouts, of every repository
      // and of none its own.
      const step = batch?.steps.get(stepId);
      // Its own, or those of the session it resumes.
      const checkouts =
        started?.checkouts ??
        (step === undefined || session?.resumes === undefined
          ? undefined
          : checkoutsOf(step, session.resumes)?.checkouts);
      const inFolder = checkouts !== undefined;
      if (batch === undefined || (ranIn === undefined && !inFolder)) {
        throw new Error(`attempt ${stepId}#${attempt} of batch ${batchId} has no worktree`);
      }
      if (session === undefined) {
        throw new Error(`attempt ${stepId}#${attempt} of batch ${batchId} has no session`);
      }
      // Empty for a new session of an agent that picks its own id.
      const sessionId = session.id ?? '';
      const own = ranIn?.worktree;
      const worktree = own ?? { path: session.worktree };
      const recipe = attemptRecipeOf(state(), ref) ?? '';
      const found = brewerOf(ref);
      if (found === undefined) {
        // A prove attempt's brewer is its source's, in the source's recipe.
        const of = brewerRefOf(state(), ref);
        throw new Error(`recipe ${attemptRecipeOf(state(), of) ?? ''} has no step ${of.stepId}`);
      }
      const proof = proofOf(state(), ref);
      // Read for a resumed attempt too, whose out doc is checked against these lists.
      for (const each of repositoriesListed(options, found, batch, ref) ?? []) {
        await options.readFiles?.(each);
      }
      // A resumed session holds the inputs its first attempt read and the answers of the rounds
      // before, so an answered attempt gets this round's alone. Only a retry or an answered attempt
      // resumes one, which no route scheduled.
      const answered = afterAnswer(batch, ref);
      // A retry after a turn overrun finishes the work with the out doc it left.
      const overran = afterOverrun(batch, ref);
      const resumes: Resumed | undefined =
        session.resumes === undefined
          ? undefined
          : answered
            ? 'answered'
            : overran
              ? 'turns'
              : afterDriverStop(batch, ref)
                ? 'stopped'
                : found.interactive !== undefined && afterRefusedOutDoc(batch, ref)
                  ? 'refused'
                  : 'retry';
      // So does a retry after a deadline, a hung process or a stopped driver, which killed the run,
      // and one after a move to a backup.
      const cutOff =
        afterLimitStop(batch, ref) || afterMove(batch, ref) || afterDriverStop(batch, ref);
      const outDocFrom =
        resumes === 'turns' || (resumes !== undefined && cutOff)
          ? outDocCopyOf(settingsFileOf(workRoot, { ...ref, attempt: startsAs(step, attempt) - 1 }))
          : undefined;
      // A retry's session is told why the attempt before it failed.
      const latest = answered ? answersOf(batch, stepId, 'latest') : retryInputOf(batch, ref);
      // A resumed fix is told the files its kept merge still has unmerged.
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
      // them, when any prompt reaches it and it reads the order at all. A prove attempt hears none:
      // its batch's issue is not the order its brewer reads.
      const orderInput = found.brewer.inputs.find(({ from }) => from === 'order');
      const hears =
        resumes !== undefined &&
        proof === undefined &&
        step !== undefined &&
        orderInput !== undefined &&
        options.opensResumed !== true;
      const since = hears
        ? await orderCommentsFor(orderInput.name, batch, {
            heard: commentsHeardBy(step, sessionId),
          })
        : [];
      // A review the round took on in this attempt, which its session did not read.
      const joined = joinedRouteOf(batch, ref);
      // A resumed session reads no inputs again, but its curations are still held to the layers
      // it was shown.
      const again =
        resumes === undefined
          ? undefined
          : await curatableFor(found, checkouts, undefined, step && mapsReadIn(step, sessionId));
      const { inputs, listed, houseYeast, laterRound, earlierFindings, writesAgain, maps } =
        resumes === undefined
          ? proof === undefined
            ? await inputsFor(batch, ref, found, worktree, checkouts)
            : await proofInputs(batch, proof, worktree.path, started?.proofApproved?.upTo)
          : {
              inputs: [
                latest,
                kept,
                joined === undefined ? undefined : routeInput(joined),
                ...since,
              ].filter((input) => input !== undefined),
              listed: again?.rules,
            };
      if (listed !== undefined) listedFor.set(attemptKey.encode(ref), { ref, rules: listed });
      // A new session in the worktree of an earlier one is handed what was done there.
      const taken = session.workingCopyOf;
      const done =
        taken === undefined || step === undefined ? undefined : recordedIn(step, taken, attempt);
      const given = done === undefined ? inputs : [...inputs, runRecordInput(stepId, done)];
      const commentsHeard = heardIn(given);
      // The line the brewer is told to run is allowed to its shell: a resumed session holds it from
      // its first attempt, which no input of this one carries.
      const testChanged =
        resumes === undefined
          ? given.find(({ source }) => source.kind === 'test-changed')?.text
          : ranIn === undefined
            ? undefined
            : await testChangedFor(batch, ranIn.madeBy, found, ranIn.worktree);
      const settingsFile = settingsFileOf(workRoot, ref);
      files.makeFolder(dirname(settingsFile));
      const scratch = scoutFolderOf(found.brewer.output.schema, batchId, session);
      if (scratch !== undefined) files.makeFolder(scratch);
      const planned = planAttempt({
        brewer: found.brewer,
        instructions: found.instructions,
        worktree: scratch ?? worktree.path,
        inputs: given,
        ...(taken === undefined ? {} : { takenOver: true as const }),
        // On a backup, the block of the agent that runs; else the step's.
        models: agentOfStep(
          session.asked === undefined ? found.agent : session.agent,
          options.models,
          options.agents,
        ),
        repoTools: own === undefined ? [] : options.repoTools(own.repo),
        sandbox: options.sandbox,
        settingsFile,
        sessionId,
        ...(testChanged === undefined ? {} : { testChanged }),
        ...(resumes === undefined ? {} : { resumes }),
        answeredVia: step?.inputs.at(-1)?.via,
        ...(outDocFrom === undefined ? {} : { outDocFrom }),
        ...(laterRound === undefined ? {} : { laterRound }),
        ...(earlierFindings === undefined ? {} : { earlierFindings }),
        ...(writesAgain === undefined ? {} : { writesAgain }),
        ...(found.interactive === undefined ? {} : { interactive: found.interactive }),
        ...(found.together === undefined ? {} : { together: found.together }),
        ...(found.held === undefined ? {} : { held: true as const }),
        env: { ...options.env, platform },
        ...(options.random === undefined ? {} : { random: options.random }),
      });
      // The runner writes the prompt there, and the session's settings add the folder.
      if (planned.interactive !== undefined) files.makeFolder(dirname(planned.interactive.file));
      // A resumed run's modelUsage covers its whole session: the runner takes from it what the
      // attempts before already recorded.
      const earlier =
        session.resumes === undefined || step === undefined
          ? undefined
          : usageRecordedOn(step, sessionId);
      const lostIn =
        found.interactive === undefined || step === undefined
          ? undefined
          : lostSessionFolder(step, attempt);
      // claude refuses to resume a session of another login: allowed only from one agent of a backup
      // chain to another, which naming the backup consented to. The claude that takes the flag is
      // the one asked now: a run that was cut off reported no version.
      const switches =
        step !== undefined &&
        started !== undefined &&
        switchesLogin(
          step,
          started,
          chainOf(options.agents ?? {}, session.asked ?? session.agent),
        ) &&
        knowsAccountSwitch(await options.claudeVersion?.());
      // The rules it was given go with its end onto its step.finished.
      const plan = {
        ...planned,
        ...(switches ? { call: { ...planned.call, allowAccountSwitch: true as const } } : {}),
        // What a refused or a switched model's reason says.
        asked: { level: found.brewer.model, agent: session.agent },
        ...(lostIn === undefined ? {} : { lostIn }),
        ...(earlier === undefined ? {} : { earlier }),
        ...(houseYeast === undefined ? {} : { houseYeast }),
        ...(commentsHeard === undefined ? {} : { commentsHeard }),
        read: { ...readsOf(found, given), ...(maps === undefined ? {} : { maps }) },
      };
      // Every attempt's worktree gets its repository's dependencies before the brewer starts: a
      // resumed one too, since the driver may have added its worktree again. Not for a brewer
      // that cannot run a command, such as a read-only Taster: it could not use them.
      const shell = plan.permissions.allow.some((rule) => SHELL_WORDS.has(parseRule(rule).tool));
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
      // A Taster of a change reviewed its worktree's head; a plan lens's reviewed a plan.
      const reviewsHead = found.brewer.output.schema === TASTING && !reviewsAPlan(found);
      // A panel's orders name their paths as a plan's sub-orders do. A held step's name its
      // repository alone.
      const checked = ORDER_SCHEMAS.includes(found.brewer.output.schema)
        ? {
            ...prepared,
            touches: heldTo(
              await planRepositories(own, own === undefined ? checkouts : []),
              found.held,
            ).map((each) => (found.held === undefined ? each : { ...each, only: true as const })),
          }
        : reviewsHead && own !== undefined
          ? // Its findings are checked at the head it reviewed, in its clone.
            { ...prepared, reviewed: { clone: options.clone(own.repo), commit: own.commit } }
          : prepared;
      if (found.brewer.produces !== 'commits') return checked;
      // Its commits are counted on its branch in the clone, built from the attempt that made the
      // worktree as the worktree's is, never from the recorded branch or the worktree's own git
      // files.
      if (own === undefined || ranIn === undefined) {
        throw new Error(
          `attempt ${stepId}#${attempt} of batch ${batchId} commits in no repository`,
        );
      }
      const commits = {
        clone: options.clone(own.repo),
        branch: attemptBranch(ranIn.madeBy),
        baseMerges: mergeResults(state(), batchId).flatMap(({ merge }) =>
          merge.merged === undefined ? [] : [{ base: merge.base, merged: merge.merged }],
        ),
      };
      // In a batch that waited for a release, the lockfiles its commits leave behind are refreshed
      // in the setup's sandbox and environment once it succeeds.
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
      // back once on a failure.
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
              of: options.provenStep?.(recipe, askedOf(state(), ref.batchId, options.repositories)),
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
      // Asked when the out doc is read, by then with the commits the attempt's start recorded.
      const recipesOf: RecipesOf = (repo) => {
        const now = state().batches.get(ref.batchId);
        const listed = now && repositoriesListed(options, found, now, ref);
        const asked = listed?.find((each) => sameRepo(each.repo, repo));
        if (asked === undefined) return undefined;
        const { list } = listOf(brewers, asked);
        return 'broken' in list ? list : list.choices.map(({ name }) => name);
      };
      const docsStep = found.brewer.guards.includes('docsOnly');
      const findingsRoute =
        batch &&
        findingsRouteOf(
          batch,
          ref,
          (stepId, attempt) => groupOfStep(brewerOf({ batchId: ref.batchId, stepId, attempt })),
          docsStep,
          docsTakeOf(found),
        );
      // The Cellarman is the brewer whose out doc is the pull request's and who holds the tests
      // guard. A round of his or of the Gauger's that no route brought back may end done with no
      // commit.
      const cellarman =
        found.brewer.output.schema === PULL_REQUEST &&
        found.brewer.guards.includes('testsUnchanged')
          ? batch
          : undefined;
      const gauger = (stepId: string, attempt: number) =>
        brewerOf({ batchId: ref.batchId, stepId, attempt })?.brewer.output.schema === GAUGE;
      const failedCheck = cellarman && failedCheckRouteOf(cellarman, ref);
      // A round a route brought back answers each finding or commits. A Gauger's round a failed
      // red proof brought back has no finding to answer: its tests may pass on the code already.
      // Nor need a round that asked for the base commit: the merge at its start, which is not
      // counted as its commit, may be all it needed.
      const routedStep = batch?.steps.get(ref.stepId);
      const route = routedStep === undefined ? undefined : roundRouteOf(routedStep, ref.attempt);
      const forBase = route?.why === 'findings' && route.needsBase === true;
      const sentBack =
        route !== undefined && !forBase && (cellarman !== undefined || route.why !== 'failed');
      // The docs step may find nothing stale.
      const mayFindNothing =
        cellarman !== undefined || found.brewer.output.schema === GAUGE || docsStep;
      // The walk-through decides each finding it was listed, so its out doc is read against them.
      const open =
        found.brewer.output.schema === STOCKTAKE_PLAN
          ? walkedFindings(stocktakePlan(state(), ref).findings).length
          : undefined;
      const panel =
        found.brewer.output.schema === PILOT_PANEL
          ? panelBoundsOf(state(), ref.batchId)
          : undefined;
      return {
        ...attemptLimits({
          brewer: found.brewer,
          start,
          blocking: found.blocking,
          lenses,
          choices,
          recipesOf,
          origins: new Map([...(found.sources ?? [])].map(([name, { recipe }]) => [name, recipe])),
          check: checkOfList(ref),
          repositories: options.repositories?.map(({ repo }) => repo),
          open,
          verdicts: found.verdicts,
          doneWhenChecks: found.doneWhenChecks,
          // The only scope a batch approves is its pilot's; an approved plan gives none.
          approved: batch?.approval && scopeAt(batch, batch.approval),
          panel,
          outside: {
            most: found.outsideQuestions ?? 0,
            names: (options.repositories ?? []).flatMap(({ repo, alias }) => [
              ...repo.split('/'),
              ...(alias === undefined ? [] : [alias]),
            ]),
          },
          // Those its inputs hold: a held scout is given none asked before the limits.
          questions:
            batch &&
            outsideQuestionsOf(batchReadBy(found, state(), batch, brewers, options.repositories)),
        }),
        ...(batch === undefined || findingsRoute === undefined
          ? {}
          : { findingsRoute, answers: noCommitAnswersOf(batch, ref) }),
        ...(failedCheck
          ? { findingsRoute: failedCheck, answers: ['not-this-changes' as const] }
          : {}),
        // The retry of a guard hand-over keeps the lines the Gauger's round committed, so it may have
        // nothing left to commit, whichever brewer it is.
        ...((cellarman && startsAfterCommittedRound(cellarman, ref, gauger)) ||
        (batch && handBackInputOf(batch, ref) !== undefined)
          ? { afterCommittedRound: true as const }
          : {}),
        ...(mayFindNothing && !sentBack ? { mayCommitNothing: true as const } : {}),
      };
    },
    outDoc: outDocOf,
    stepAgent: (ref) => brewerOf(ref)?.agent,
    level: (ref) => brewerOf(ref)?.brewer.model,
    otherRepositories: (ref) => {
      const found = brewerOf(ref);
      const batch = state().batches.get(ref.batchId);
      return found && batch ? otherRepositories(options, found, batch, ref) : [];
    },
    rebuildInputs: async (ref) => (await rebuilt(ref)).inputs,
  };
}
