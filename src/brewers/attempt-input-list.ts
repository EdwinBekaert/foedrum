// The inputs of an attempt in the order its prompt gives them, the engine's own among them, and
// the same list made again for a finished attempt.

import { testChangedLine } from '../checks/gravity.ts';
import { mapPaths } from '../checks/older-tests.ts';
import { stepTests } from '../checks/step-commits.ts';
import type { AttemptRef } from '../engine/attempt-key.ts';
import { mergedBaseOnLine, startMergeOf } from '../engine/base-merge.ts';
import { checksInput } from '../engine/check-readings.ts';
import { claimOrderOf } from '../engine/claim-order-of.ts';
import { confirmedDocs } from '../engine/docs-step.ts';
import { earlierSectionsInput } from '../engine/earlier-sections.ts';
import {
  attemptRecipeOf,
  type Batch,
  inRewindRound,
  mapEntryKey,
  roundRouteOf,
  type State,
} from '../engine/fold.ts';
import { laterGuestRound } from '../engine/guest-rounds.ts';
import { type BaseRule, learningsInput } from '../engine/learnings.ts';
import { mutantRoundBefore, mutantRoundSinceMerge } from '../engine/mutant-rounds.ts';
import {
  type OpenPullRequestsInput,
  openPullRequestsInput,
} from '../engine/open-pull-requests-input.ts';
import type { OrderPartText } from '../engine/order-secrets.ts';
import { type OrdersInput, ordersInput, ordersListed } from '../engine/orders-input.ts';
import { outsideTexts } from '../engine/outside-questions.ts';
import {
  firstPlanLines,
  planEntryPaths,
  planEntryText,
  planNotesText,
  planRestText,
} from '../engine/plan-comment.ts';
import { changedFilesText, earlierFindingsText } from '../engine/recheck-input.ts';
import {
  inputLensesOf,
  MAX_INPUT_BYTES,
  reviewsAPlan,
  type StepBrewer,
} from '../engine/recipe-files.ts';
import type { Asked } from '../engine/recipes.ts';
import { releaseInput } from '../engine/release-input.ts';
import { madeBy } from '../engine/session-resume.ts';
import { askedOf } from '../engine/shelf.ts';
import { stocktakePlan } from '../engine/stocktake.ts';
import { walkThroughText } from '../engine/stocktake-decisions.ts';
import { earlierRecorded, recordedStocktake } from '../engine/stocktake-record.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { bounded, MAX_ROUTE_INPUT_BYTES } from '../formats/input-text.ts';
import type { BrewerFrontmatter } from '../schemas/brewer.ts';
import type { CheckoutRef, WorktreeRef } from '../schemas/events.ts';
import type { HouseYeastSelection } from '../schemas/house-yeast.ts';
import {
  AUDIT,
  FINING,
  MUTANTS,
  POLISHING,
  PULL_REQUEST,
  STOCKTAKING,
  TASTING,
} from '../schemas/out-doc.ts';
import { PLAN } from '../schemas/plan.ts';
import { SCOUTING } from '../schemas/scouting.ts';
import { attemptBranch } from '../workspace/attempt-worktrees.ts';
import type { createChangeReads } from './attempt-changes.ts';
import { batchReadBy, heldState, heldTo } from './attempt-held.ts';
import type { createHouseYeastReads, ExpectedPaths } from './attempt-house-yeast.ts';
import type { createInputTexts } from './attempt-input-texts.ts';
import {
  classesInput,
  type DocsPartInput,
  docsPartText,
  inputsOf,
  planLensInputs,
  type RecheckInputs,
  type WalkThroughInput,
} from './attempt-inputs.ts';
import {
  answerNoteOf,
  answersOf,
  decisionsOf,
  rewindNoteOf,
  startsAgainOf,
} from './attempt-notes.ts';
import type { AttemptPlansOptions } from './attempt-plans-options.ts';
import { listOf, repositoriesListed } from './attempt-recipe-lists.ts';
import type { createRepositoryReads } from './attempt-repositories.ts';
import { handBackInputOf, retryInputOf, scanRetryOf } from './attempt-retries.ts';
import {
  carriedFindingsInput,
  changeStart,
  type LaterRound,
  type Reviewed,
  rewoundFindingsInput,
  roundsBeforeRewind,
} from './attempt-rounds.ts';
import {
  docsTakeOf,
  type GroupOf,
  groupOfStep,
  joinedRouteOf,
  planRouteOf,
  routeInput,
  routeOf,
} from './attempt-routes.ts';
import { scoutFolderOf } from './attempt-session.ts';
import type { createCloneReads } from './clone-reads.ts';
import { breweryLayers } from './house-yeast.ts';
import type { PromptInput } from './prompt.ts';

/** What a rebuild of a finished attempt reads from the state as it stood when that attempt started. */
interface Rebuilding {
  /** When the attempt started, ms since the epoch: the learnings hold only what finished by then, and the lists answered by then. */
  startedAt: number;
  /** The highest comment id per issue it heard, by `heardKey`. */
  until: ReadonlyMap<string, number>;
  /** Each comment made by then was heard, ms since the epoch: a limit stop recorded no mark. */
  heardBefore: number | undefined;
  /** The base commit of each system map entry its repositories input held. */
  maps: readonly { repo: string; commit: string }[];
  /** The tip its end recorded; the cleanup has removed its branch. */
  tip: string | undefined;
  /** What a person's continue approved of its issue for the prove attempt that runs it again. */
  approvedUpTo: string | undefined;
}

export function createInputsFor(
  options: Pick<
    AttemptPlansOptions,
    | 'state'
    | 'brewers'
    | 'repositories'
    | 'repoTestLine'
    | 'repoChecks'
    | 'olderTestsAt'
    | 'adrListAt'
    | 'subOrderLines'
    | 'subOrderMostLines'
    | 'houseYeast'
    | 'orderParts'
    | 'openPullRequests'
    | 'users'
    | 'testMapAt'
    | 'now'
    | 'readFiles'
  >,
  {
    platform,
    files,
    refreshMap,
    textOf,
    keptInput,
    laterRead,
    orderCommentsFor,
    changeFor,
    branchPoint,
    sinceReviewed,
    changedFilesFor,
    roundFor,
    earlierFindingsFor,
    writesAgainInputs,
    stepRulesFor,
    repositoryLayers,
    isAncestor,
  }: { platform: NodeJS.Platform; files: NonNullable<AttemptPlansOptions['files']> } & Pick<
    ReturnType<typeof createRepositoryReads>,
    'refreshMap'
  > &
    ReturnType<typeof createInputTexts> &
    ReturnType<typeof createChangeReads> &
    ReturnType<typeof createHouseYeastReads> &
    Pick<ReturnType<typeof createCloneReads>, 'isAncestor'>,
) {
  const { state, brewers, now = Date.now } = options;

  /** The lenses the inputs of `found` name, by name, as the batch that asks with `asked` gets them. */
  const lensesOf = (found: StepBrewer, asked: Asked): StepBrewer['lenses'] => {
    if (brewers.lens === undefined) return found.lenses;
    const named = found.brewer.inputs.flatMap(({ from }) => inputLensesOf(from));
    return new Map(
      named.flatMap((name) => {
        const lens = brewers.lens?.(name, asked);
        return lens === undefined ? [] : [[name, lens] as const];
      }),
    );
  };

  /**
   * The Brewery's other orders and the open pull requests of the batch's repository, read from
   * GitHub for a brewer that asks for them: a rebuild reads neither, and a read that fails fails the
   * plan.
   */
  const listsFor = async (
    batch: Batch,
    inputs: BrewerFrontmatter['inputs'],
    // The state as it stands before any read: a check recorded after an issue was read never
    // vouches for the text read, which may be older than what it checked.
    folded: State,
  ) => {
    const { orderParts, openPullRequests, users } = options;
    const asks = (from: string) => inputs.some((input) => input.from === from);
    const at = now();
    let orders: OrdersInput | undefined;
    if (asks('orders') && orderParts !== undefined) {
      const issues = new Map<string, OrderPartText>();
      for (const order of ordersListed(folded, batch, at)) {
        const issue = (await orderParts(order)).find(({ part }) => part.what === 'issue');
        if (issue !== undefined) issues.set(order.id, issue);
      }
      orders = ordersInput(folded, batch, at, ({ id }) => issues.get(id));
    }
    let pulls: OpenPullRequestsInput | undefined;
    if (asks('open-pull-requests') && openPullRequests !== undefined && batch.repo !== undefined) {
      pulls = openPullRequestsInput(folded, batch, await openPullRequests(batch.repo), users);
    }
    return { orders, pulls };
  };

  /**
   * Where the batch's own change starts for attempt `ref` of `found` in the worktree `own`: `merged`,
   * the base of the last merge of the base on the line to the attempt's head, and `start`, that or
   * else where the change began. An attempt that commits has for head the branch it commits on,
   * that of the attempt that made its worktree, since a merge of the base at a start comes after the
   * commit the worktree started at; any other reads that commit. A rebuild's
   * branch is gone: its head is the tip the original ended at, else the base its own start merge
   * brought in, else the commit it started at.
   */
  const changeBaseOf = async (
    batch: Batch,
    ref: AttemptRef,
    found: StepBrewer,
    own: WorktreeRef | undefined,
    rebuilding?: Rebuilding,
  ): Promise<{ merged: string | undefined; start: string | undefined }> => {
    const commits = found.brewer.produces === 'commits';
    const ownMerge =
      rebuilding !== undefined && commits && rebuilding.tip === undefined
        ? startMergeOf(state(), ref)
        : undefined;
    const merged =
      own === undefined
        ? undefined
        : ownMerge?.merged !== undefined
          ? ownMerge.base
          : await mergedBaseOnLine(state(), batch.id, {
              head:
                rebuilding !== undefined
                  ? (rebuilding.tip ?? own.commit)
                  : commits
                    ? `refs/heads/${attemptBranch(madeBy(batch, ref))}`
                    : own.commit,
              isAncestor: isAncestor(own.repo),
            });
    const claimed = batch.claimedPullRequest;
    const start =
      own === undefined
        ? undefined
        : (merged ??
          (claimed === undefined
            ? changeStart(batch, own.repo)
            : await branchPoint(own.repo, own.commit, claimed.base)));
    return { merged, start };
  };

  // The testChanged line from where the change starts, as a check step's first green runs it; a
  // later green reads from the tree an earlier green passed.
  const testChangedOf = (
    found: StepBrewer,
    own: WorktreeRef | undefined,
    start: string | undefined,
  ) => {
    const asksChanged = found.brewer.inputs.some(({ from }) => from === 'test-changed');
    const changed = asksChanged && own !== undefined ? options.repoChecks?.(own.repo) : undefined;
    return own === undefined || start === undefined || changed?.testChanged === undefined
      ? undefined
      : {
          repo: own.repo,
          base: start,
          line: testChangedLine(changed.testChanged, platform, start),
        };
  };

  /**
   * The testChanged line a resumed attempt's session was told, made again for the attempt `made`
   * that began it: the session holds its inputs, so its shell needs the rule for that line.
   */
  const testChangedFor = async (
    batch: Batch,
    made: AttemptRef,
    found: StepBrewer,
    own: WorktreeRef,
  ): Promise<string | undefined> =>
    testChangedOf(found, own, (await changeBaseOf(batch, made, found, own)).start)?.line;

  /**
   * The rules a curation can be about, of each layer: those the Brewery's files hold, and those of
   * each repository that keeps its own, read at its base: the commit of its checkout, else for a
   * rebuild or a resumed attempt the one the original's map recorded, else the base itself, which
   * a rebuild never reads. None without the Brewery's rules; undefined for a brewer that asks for
   * no learnings.
   */
  const curatableFor = async (
    found: StepBrewer,
    checkouts: readonly CheckoutRef[] | undefined,
    rebuilding?: Rebuilding,
    // What a resumed attempt's session was shown.
    resumed?: Rebuilding['maps'],
  ) => {
    if (!found.brewer.inputs.some(({ from }) => from === 'learnings')) return undefined;
    const { houseYeast } = options;
    const repositories = heldTo(options.repositories ?? [], found.held);
    if (houseYeast === undefined) return { rules: [], unread: [] };
    const own = repositories.filter(({ repo }) => houseYeast.keptIn(repo) === 'repo');
    const read = await repositoryLayers(
      own.map(({ repo, base }) => {
        const checkout = checkouts?.find((each) => sameRepo(each.repo, repo));
        const recorded = (rebuilding?.maps ?? resumed)?.find((each) => sameRepo(each.repo, repo));
        return {
          repo,
          at: checkout?.commit ?? recorded?.commit ?? (rebuilding === undefined ? base : undefined),
        };
      }),
    );
    return {
      rules: [...breweryLayers(houseYeast, repositories), ...read.rules],
      unread: read.unread,
    };
  };

  /**
   * The docs-part input of an attempt in the worktree `own` whose change starts at `start`: none
   * without a confirmed docs part.
   */
  const docsPartFor = async (
    batch: Batch,
    own: WorktreeRef | undefined,
    start: string | undefined,
  ): Promise<DocsPartInput | undefined> => {
    const { testMapAt } = options;
    if (own === undefined || start === undefined || testMapAt === undefined) return undefined;
    const docs = await confirmedDocs(batch, own.repo, testMapAt);
    if (docs === undefined) return undefined;
    const { names, cut } = await changedFilesFor(own.repo, start, own.commit);
    return { repo: own.repo, since: start, text: docsPartText(docs, names, cut) };
  };

  /**
   * The inputs of attempt `ref` of `found`, in `worktree`, in the order its prompt gives them, with
   * the house-yeast rules it was given. The inputs are docs/design/recipes/brewers.md's. With
   * `rebuilding`, the attempt is a finished one made again: `batch` is as it stood when that attempt
   * started, and the list ends with the change and the earlier findings.
   */
  const inputsFor = async (
    recorded: Batch,
    ref: AttemptRef,
    found: StepBrewer,
    worktree: WorktreeRef | { path: string },
    checkouts?: readonly CheckoutRef[],
    rebuilding?: Rebuilding,
  ): Promise<{
    inputs: PromptInput[];
    /** The rules the `learnings` input of a brewer that asks for it lists. */
    listed?: BaseRule[];
    houseYeast?: HouseYeastSelection;
    laterRound?: LaterRound;
    earlierFindings?: Reviewed | 'audit';
    writesAgain?: true;
    maps?: { repo: string; commit: string }[];
    /** With `rebuilding`: the paths the rules of a test-writing attempt are chosen for. */
    expected?: ExpectedPaths;
  }> => {
    const { held } = found;
    const batch = batchReadBy(found, state(), recorded, brewers, options.repositories);
    /** The state as this step reads the words of batches in it. */
    const seen = (): State =>
      held === undefined ? state() : heldState(state(), batch, held, options.repositories);
    // The recipe this attempt brews; an earlier attempt's out doc is named by its own.
    const recipe = attemptRecipeOf(state(), ref) ?? '';
    const asked = askedOf(state(), batch.id, options.repositories);
    const stepBrewer = (id: string, attempt?: number) =>
      brewers.find(
        attempt === undefined
          ? recipe
          : (attemptRecipeOf(state(), { batchId: batch.id, stepId: id, attempt }) ?? ''),
        id,
        asked,
      );
    // A Brewery order's folder of checkouts is no repository's, and holds each one.
    const own = 'repo' in worktree ? worktree : undefined;
    const stepLenses = found.together ?? (found.lens === undefined ? [] : [found.lens]);
    // A step whose lenses review a plan reads the batch's latest plan and the repositories, where
    // a step of a diff reads the change.
    const planLens = reviewsAPlan(found);
    // The system map, read again where a base moved, when the step reads the repositories; a
    // rebuild reads none and records none, and holds the entries its original's prompt held.
    const readsMap = planLens || found.brewer.inputs.some(({ from }) => from === 'repositories');
    if (readsMap && rebuilding === undefined) await refreshMap();
    const map: State['systemMap'] =
      rebuilding === undefined
        ? state().systemMap
        : new Map(
            rebuilding.maps.flatMap(({ repo, commit }) => {
              const entry = state().mapHistory?.get(mapEntryKey(repo, commit));
              return entry === undefined ? [] : [[repo.toLowerCase(), { commit, entry }] as const];
            }),
          );
    const repositories = {
      repositories: heldTo(options.repositories ?? [], held),
      map,
      own: own?.repo,
      ...(checkouts === undefined ? {} : { checkouts }),
    };
    const maps = (readsMap ? repositories.repositories : []).flatMap(({ repo }) => {
      const commit = map.get(repo.toLowerCase())?.commit;
      return commit === undefined ? [] : [{ repo, commit }];
    });
    const asks = found.brewer.inputs.some(({ from }) => from === 'plan-entry');
    // A held step's entry and release come from the whole record, cut to what it may read.
    const bare = held !== undefined;
    const entry =
      asks && batch.plan !== undefined ? planEntryText(state(), batch.plan, bare) : undefined;
    const asksRelease = found.brewer.inputs.some(({ from }) => from === 'release');
    const release = asksRelease ? releaseInput(state(), batch, bare) : undefined;
    const asksChecks = found.brewer.inputs.some(({ from }) => from === 'checks');
    const checks = asksChecks ? checksInput(state(), batch, own?.commit) : undefined;
    // Read only by a brewer that asks for them.
    const earlierSections = earlierSectionsInput(batch, ref.stepId, ref.attempt);
    const asksTestLine = found.brewer.inputs.some(({ from }) => from === 'test-line');
    const command =
      asksTestLine && own !== undefined ? options.repoTestLine?.(own.repo) : undefined;
    const testLine =
      own === undefined || command === undefined || command === null
        ? undefined
        : { repo: own.repo, command };
    const { merged, start } = await changeBaseOf(batch, ref, found, own, rebuilding);
    const testChanged = testChangedOf(found, own, start);
    // A step a findings route sent back corrects the plan they name, as a chosen step does, and a
    // fresh retry of it too.
    const routedStep = batch.steps.get(ref.stepId);
    const routed = routedStep === undefined ? undefined : roundRouteOf(routedStep, ref.attempt);
    const lists =
      rebuilding === undefined ? await listsFor(batch, found.brewer.inputs, seen()) : undefined;
    // A stocktake that rechecks the last one: its open findings, and for a brewer that asks, the
    // names of the files changed since its commit, read from git between two full shas.
    const asksFrom = (from: string) => found.brewer.inputs.some((input) => input.from === from);
    const earlierStock =
      asksFrom('earlier-findings') || asksFrom('changed-files')
        ? earlierRecorded(state(), batch.id)
        : undefined;
    const filesRead =
      earlierStock === undefined ||
      own === undefined ||
      !asksFrom('changed-files') ||
      // A step to be read in full gets no list to keep to.
      recordedStocktake(state(), batch.id)?.steps.some(
        ({ step, inFull }) => step === ref.stepId && inFull,
      )
        ? undefined
        : await changedFilesFor(own.repo, earlierStock.commit, own.commit);
    const recheck: RecheckInputs | undefined =
      earlierStock === undefined || own === undefined
        ? undefined
        : {
            commit: earlierStock.commit,
            head: own.commit,
            // A Stocktaker rechecks its own step's findings; the sceptic answers for all of them.
            findings: earlierFindingsText(
              earlierStock.findings,
              found.brewer.output.schema === STOCKTAKING ? ref.stepId : undefined,
            ),
            ...(filesRead === undefined
              ? {}
              : { changedFiles: changedFilesText(filesRead.names, filesRead.cut) }),
          };
    // The walk-through of a stocktake: what the report left open, as the batch's steps settled it.
    const stocked = asksFrom('stocktake-findings') ? stocktakePlan(seen(), ref) : undefined;
    const walkThrough: WalkThroughInput | undefined =
      stocked === undefined
        ? undefined
        : { commit: stocked.commit, findings: walkThroughText(stocked.findings) };
    const curatable = await curatableFor(found, checkouts, rebuilding);
    const listed = repositoriesListed(options, found, batch, ref);
    // Read by the caller for a fresh attempt; a rebuild reads them here.
    for (const each of rebuilding === undefined ? [] : (listed ?? [])) {
      await options.readFiles?.(each);
    }
    const apart = listed?.map((each) => listOf(brewers, each));
    // The documentation step's brewer: it reads the base's docs part against the whole change.
    const documenting = asksFrom('docs-part');
    const docsPart = documenting ? await docsPartFor(batch, own, start) : undefined;
    const planned = inputsOf({
      inputs: found.brewer.inputs,
      batch,
      stepBrewer,
      worktree: worktree.path,
      lenses: lensesOf(found, asked),
      brewery: repositories,
      choices: found.choices,
      sources: found.sources,
      apart,
      corrects: found.chosenBy !== undefined || routed?.why === 'findings',
      planEntry: entry,
      release,
      recipeHas: (id) => brewers.has(recipe, id, asked),
      checks,
      breweryIssue: claimOrderOf(state(), batch.id).issue,
      earlierSections,
      testLine,
      testChanged,
      // Only a brewer that asks for it reads the model text of the batches since the last
      // answered list, within a budget, and the rules a curation is about.
      learnings:
        curatable === undefined
          ? undefined
          : learningsInput(
              seen(),
              curatable.rules,
              rebuilding?.startedAt,
              undefined,
              curatable.unread,
            ),
      subOrderLines: options.subOrderLines,
      subOrderMostLines: options.subOrderMostLines,
      planLenses: found.planLenses,
      firstPlanLines: firstPlanLines(batch),
      orders: lists?.orders,
      openPullRequests: lists?.pulls,
      recheck,
      walkThrough,
      docsPart,
      hunters: found.hunters,
      childrenOf: found.childrenOf,
      outside: outsideTexts(
        batch,
        [...batch.steps.keys()].find((id) => stepBrewer(id)?.brewer.output.schema === SCOUTING),
      ),
    });
    // A Hop scout is given the outside questions and what its own attempts need, never the
    // Brewery's rules, a person's notes or decisions on the order, or a route's findings: a web
    // page could get it to send them on.
    const scouting = found.brewer.output.schema === SCOUTING;
    // A step's lenses together share one folder. A Stocktaker reads the code as it stands through
    // its diff/ lens, so it gets no change.
    const diffLens =
      stepLenses[0]?.startsWith('diff/') === true && found.brewer.output.schema !== STOCKTAKING;
    const inputs: PromptInput[] = [];
    let mapDoc: string | undefined;
    for (const input of [
      ...planned,
      ...(found.classes === undefined ? [] : [classesInput(found.classes)]),
      ...(planLens
        ? planLensInputs(
            batch,
            stepBrewer,
            repositories,
            found.choices,
            options.subOrderLines,
            options.subOrderMostLines,
            apart,
            found.sources,
          )
        : []),
    ]) {
      const text = await textOf(
        batch,
        rebuilding === undefined ? input : keptInput(batch, input),
        rebuilding,
      );
      if (text === undefined) continue;
      inputs.push({ name: input.name, source: input.source, text });
      if (input.source.kind === 'out-doc' && input.source.step === 'map') mapDoc = text;
      if (input.read.kind === 'order') {
        const comments =
          rebuilding === undefined
            ? { body: text }
            : { body: text, until: rebuilding.until, before: rebuilding.heardBefore };
        inputs.push(...(await orderCommentsFor(input.name, batch, comments)));
      }
    }
    // Every brewer that reads its plan entry gets what is around it, each input apart from the entry,
    // which alone is its scope; a held step gets none of it, which is of the plan's other parts.
    if (entry !== undefined && batch.plan !== undefined && !bare) {
      const origin = batch.plan;
      const rest = planRestText(state(), origin);
      const notes = planNotesText(state(), origin);
      if (rest !== undefined) {
        inputs.push({
          name: 'restOfPlan',
          source: { kind: 'plan-rest', origin },
          text: bounded(rest, MAX_ROUTE_INPUT_BYTES, 'rest of the plan'),
        });
      }
      if (notes !== undefined) {
        inputs.push({
          name: 'planNotes',
          source: { kind: 'plan-notes', origin },
          text: bounded(notes, MAX_ROUTE_INPUT_BYTES, 'plan notes'),
        });
      }
    }
    // The paths the order is expected to touch: the map's, else a sub-order's plan entry's.
    const touchedPaths = (): string[] | undefined =>
      mapDoc !== undefined
        ? mapPaths(mapDoc)
        : batch.plan === undefined
          ? undefined
          : planEntryPaths(state(), batch.plan);
    const expected = (): string[] => touchedPaths() ?? [];
    // The base's test files those paths reach, read at the base `{testChanged}` starts from; left
    // out when none does.
    const olderTests = found.brewer.inputs.find(({ from }) => from === 'older-tests');
    if (
      olderTests !== undefined &&
      options.olderTestsAt !== undefined &&
      own !== undefined &&
      start !== undefined
    ) {
      const touched = touchedPaths();
      const files =
        touched === undefined ? [] : await options.olderTestsAt(own.repo, start, touched);
      if (files.length > 0) {
        inputs.push({
          name: olderTests.name,
          source: {
            kind: 'older-tests',
            repo: own.repo,
            base: start,
            reaches: mapDoc !== undefined ? 'map' : 'plan-entry',
          },
          text: files.join('\n'),
        });
      }
    }
    // What follows is the engine's own: the change, the findings, the rules, the notes of a retry.
    // A Finer simplifies the change, and Brett mutates it, so each reads it as a Taster of a diff
    // does. Brett after a Taster's round reads only the change since the commit the Brett attempt
    // before it tested, the whole change when the base was merged in since.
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
    // changes and removed checks in its out doc.
    const finer = found.brewer.output.schema === FINING || found.brewer.output.schema === POLISHING;
    // A guest Taster of a pull request tasted before reads only what came after that head.
    const tasting = found.brewer.output.schema === TASTING;
    const guest = tasting ? laterGuestRound(state(), batch) : undefined;
    const reviewed =
      guest === undefined || own === undefined || start === undefined
        ? undefined
        : await sinceReviewed(own.repo, guest.reviewed, own.commit, start);
    const reading = diffLens || finer || mutating || documenting;
    const since = reading ? (reviewed ?? mutantRound?.commit ?? start) : undefined;
    let laterRound: LaterRound | undefined;
    if (since !== undefined && own !== undefined) {
      // The regression tests the batch's steps named, for the test-design lens.
      const regression = [...batch.steps.keys()].flatMap((step) => {
        const names = stepTests(batch, step)?.regressionTests ?? [];
        return names.length === 0 ? [] : [{ step, names }];
      });
      inputs.push(await changeFor(own.repo, since, own.commit, regression));
      if (diffLens) {
        const round = await roundFor(batch, ref, own, merged);
        if (round.input !== undefined) inputs.push(round.input);
        laterRound = round.laterRound;
      }
    }
    // The decision records the change asks its reader for, for every step that reviews through the
    // design-conformance lens, from the start of the change input's range; a brewer that reads every
    // diff lens has no change input, and the change starts where its worktree began.
    const listSince = since ?? start;
    if (
      options.adrListAt !== undefined &&
      own !== undefined &&
      listSince !== undefined &&
      found.brewer.output.schema !== STOCKTAKING &&
      found.brewer.inputs.some(({ from }) =>
        inputLensesOf(from).includes('diff/design-conformance'),
      )
    ) {
      inputs.push({
        source: { kind: 'adr-list', repo: own.repo, since: listSince },
        text: await options.adrListAt(own.repo, listSince, own.commit),
      });
    }
    const reviews: Reviewed = planLens ? 'plan' : 'change';
    const judges = guest !== undefined && guest.findings.length > 0;
    if (guest !== undefined) laterRound = { kind: 'guest', since: reviewed, judges };
    const carried = judges
      ? carriedFindingsInput(
          ref.stepId,
          guest.findings.map(({ finding }) => finding),
        )
      : undefined;
    const auditing = found.brewer.output.schema === AUDIT;
    const groupOf: GroupOf = (id, attempt) => groupOfStep(stepBrewer(id, attempt));
    // The carried findings have their own text, so they are not the batch's earlier rounds'.
    const earlier =
      carried ??
      (tasting || auditing
        ? earlierFindingsFor(batch, ref, reviews, auditing, groupOf)
        : undefined);
    if (earlier !== undefined) inputs.push(earlier);
    // The rules, the retry's notes and the route are the engine's own from here, which a rebuild
    // does not make.
    if (rebuilding !== undefined) return { inputs, expected };
    const isTaster = (of: string) => stepBrewer(of)?.brewer.output.schema === TASTING;
    const reviewsPlan = (of: string) => {
      const reviewer = stepBrewer(of);
      return (reviewer?.together ?? [reviewer?.lens])[0]?.startsWith('plan/') === true;
    };
    const rewrite =
      own !== undefined && routedStep !== undefined && found.brewer.output.schema === PULL_REQUEST
        ? await writesAgainInputs(
            batch,
            routedStep,
            ref,
            own,
            (id) => {
              if (!isTaster(id)) return [];
              const group = groupOfStep(stepBrewer(id))?.group;
              return group === undefined
                ? [id]
                : [...batch.steps.keys()].filter(
                    (of) => isTaster(of) && groupOfStep(stepBrewer(of))?.group === group,
                  );
            },
            groupOf,
          )
        : [];
    inputs.push(...rewrite);
    // Only where the driver gives the Brewery's rules: serve always does.
    const rules = scouting
      ? undefined
      : await stepRulesFor(
          found,
          own,
          ({ commit }) => (planLens ? commit : start),
          stepLenses,
          options.houseYeast,
          expected,
        );
    if (rules !== undefined) inputs.push(...rules.inputs);
    const again = startsAgainOf(batch, ref);
    if (again !== undefined) inputs.push(again);
    const answers = answersOf(batch, ref.stepId);
    if (answers !== undefined) inputs.push(answers);
    // A plan's findings come from the record alone: only the major ones, of every lens of the round.
    const planRoute =
      found.brewer.output.schema === PLAN && !scouting ? planRouteOf(batch, ref) : undefined;
    const route = scouting
      ? undefined
      : (planRoute ??
        routeOf(
          batch,
          ref,
          (id, attempt) => stepBrewer(id, attempt)?.brewer.output.doc,
          (of) => startMergeOf(state(), of),
          // The other children of a group's round back.
          groupOf,
          // A brewer the tests guard binds reads the findings on the Gauger's tests as answered.
          found.brewer.guards.includes('testsUnchanged'),
          // The findings that name a doc are the docs step's, where one runs before the Taster.
          found.brewer.guards.includes('docsOnly'),
          docsTakeOf(found),
          (id, { attempt, session }) =>
            session &&
            scoutFolderOf(stepBrewer(id, attempt)?.brewer.output.schema, batch.id, session),
        ));
    if (route !== undefined) {
      const { outDoc } = route;
      const read =
        outDoc === undefined
          ? undefined
          : laterRead(files.read(outDoc.path, MAX_INPUT_BYTES, outDoc.root));
      inputs.push(routeInput(route, read));
    }
    // A Cellarman a person rewound to has no findings route: it gets the findings of the last taste
    // round before the rewind that ended with findings, as a findings route gives them.
    if (
      route === undefined &&
      found.brewer.output.schema === PULL_REQUEST &&
      inRewindRound(batch, ref.stepId, ref.attempt)
    ) {
      // The findings of the change: a plan Taster's are the plan's, which the code no longer answers.
      const tasted = roundsBeforeRewind(
        batch,
        [...batch.steps.keys()].filter((of) => isTaster(of) && !reviewsPlan(of)),
      );
      if (tasted !== undefined) {
        const via = batch.rewinds.at(-1)?.via;
        inputs.push(rewoundFindingsInput(ref.stepId, tasted.from, tasted.rounds, via));
      }
    }
    // A findings round of a review round takes on the reviews recorded while it brewed, with the
    // Taster's findings its route input holds; a review round's own route input names them.
    const joined = route?.source.why === 'findings' ? joinedRouteOf(batch, ref, true) : undefined;
    if (joined !== undefined) inputs.push(routeInput(joined));
    const rewound = scouting ? undefined : rewindNoteOf(batch, ref);
    if (rewound !== undefined) inputs.push(rewound);
    const chosenWith = scouting ? undefined : answerNoteOf(batch, ref);
    if (chosenWith !== undefined) inputs.push(chosenWith);
    const decisions = scouting ? undefined : decisionsOf(batch);
    if (decisions !== undefined) inputs.push(decisions);
    // Its commits are gone: it writes what the scan named another way.
    const scanned = scanRetryOf(batch, ref);
    if (scanned !== undefined) inputs.push(scanned);
    // The Gauger's round a guard hand-over came back from: its lines are the ones to keep.
    const handedBack = handBackInputOf(batch, ref);
    if (handedBack !== undefined) inputs.push(handedBack);
    // Any other failure: its reason, which only the engine may know.
    const failed = retryInputOf(batch, ref);
    if (failed !== undefined) inputs.push(failed);
    return {
      inputs,
      ...(curatable === undefined ? {} : { listed: curatable.rules }),
      ...(rules === undefined ? {} : { houseYeast: rules.record }),
      ...(laterRound === undefined ? {} : { laterRound }),
      ...(earlier === undefined ? {} : { earlierFindings: auditing ? 'audit' : reviews }),
      ...(rewrite.length === 0 ? {} : { writesAgain: true as const }),
      ...(maps.length === 0 ? {} : { maps }),
    };
  };

  return { inputsFor, testChangedFor, curatableFor };
}
