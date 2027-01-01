// The start of an attempt (docs/design/engine/drivers.md): its worktree or checkouts, or the session
// it resumes, the merge of the base, the limits it runs with, and the end and tip it leaves. The
// driver's own state and writes come in as dependencies.

import { dirname } from 'node:path';
import { cannotReachGitHub } from '../github/unreachable.ts';
import { messageOf } from '../platform/errors.ts';
import type { CheckoutRef, StartedSession, WorktreeRef } from '../schemas/events.ts';
import { checkoutName, type Target } from '../workspace/attempt-worktrees.ts';
import type { AttemptWorktree } from '../workspace/attempt-worktrees-git.ts';
import { type AttemptRef, attemptKey } from './attempt-key.ts';
import {
  type BaseMerge,
  baseMergeKey,
  baseMergeTarget,
  cleanWorktree,
  mergeEnding,
  mergeRouteOf,
  nothingToBlend,
  startedWorktreePath,
  startMergeOf,
  startsWithMerge,
  unconcludedMerge,
} from './base-merge.ts';
import { type AttemptEnd, type AttemptLimits, leavesCode } from './brewer-runner.ts';
import type { Ending, EngineCommand, RecordedEvent } from './decide.ts';
import type { Backups, DriverActions, DriverOptions, RepositoryWorktrees } from './driver.ts';
import { applyEffect, type Ledger } from './effects.ts';
import type { EffectKey, EventStore, EventStoreTransaction } from './event-store.ts';
import {
  type Attempt,
  attemptRecipeOf,
  type Batch,
  brewerRefOf,
  type Proof,
  proofOf,
  type State,
  type Step,
} from './fold.ts';
import { lostLeaseOwner } from './lost-reason.ts';
import { ranIn } from './ran-in.ts';
import { GATE_OUTPUT, ONLY_WHEN_SENT, type RecipeAction, type Recipes } from './recipes.ts';
import { ownRepoOf, repositoryOf } from './repository-of.ts';
import {
  afterAnswer,
  afterDriverStop,
  afterLimitStop,
  afterMove,
  afterOverrun,
  madeBy,
  resumeOf,
  retriedBy,
  unresumedOnAnotherAgent,
} from './session-resume.ts';
import { askedOf, type Repositories } from './shelf.ts';
import { recordedFiles, type StepFiles } from './step-files.ts';
import { recordedStocktake } from './stocktake-record.ts';
import { attemptStart, sameRepo } from './task-tree.ts';

export interface AttemptStartsOptions {
  /** The folded state of every committed event. */
  state: () => State;
  store: Pick<EventStore, 'withTransaction'>;
  clock: () => Date;
  owner: string;
  /** When this driver opened, in milliseconds on its clock. */
  openedAt: number;
  /** The attempt keys of the leases this driver's start expired. */
  expired: readonly string[];
  recipes: Recipes;
  /** The Brewery's repositories, which its recipes are asked with; read at each use. */
  repositories?: Repositories | undefined;
  worktrees: readonly RepositoryWorktrees[];
  basesOf?: DriverOptions['basesOf'];
  recipesOf?: DriverOptions['recipesOf'];
  committed?: DriverOptions['committed'];
  brews: (attempt: AttemptRef) => boolean;
  reads: (attempt: AttemptRef) => boolean;
  resumes: (attempt: AttemptRef) => boolean;
  limits: DriverOptions['limits'];
  sessionId: () => string | undefined;
  /** The agent `ref` asks for, read at each start: it follows its step and foedrum.jsonc. */
  agent: (ref: AttemptRef) => string;
  /** The agent of the backup chain it starts on; without it, the one it asks for. */
  pick?: Backups['pick'] | undefined;
  /** The kind of an agent; without it no session is taken for another kind's. */
  kindOf?: Backups['kindOf'] | undefined;
  actions: DriverActions | undefined;
  attemptOf: (state: State, ref: AttemptRef) => Attempt | undefined;
  /** Whether `ref` is an attempt of an interactive step, a person's session. */
  interactive: (ref: AttemptRef) => boolean;
  /** The attempts this driver runs now, by key. */
  runs: Pick<ReadonlyMap<string, unknown>, 'has'>;
  /** The attempts this process started, by key. */
  startedHere: Pick<ReadonlySet<string>, 'has'>;
  recordStart: (
    event: Extract<RecordedEvent, { type: 'step.started' }>,
    also?: (tx: EventStoreTransaction) => void,
  ) => boolean;
  /** Records the bare start of an attempt, then its ending, and lets its lease go. */
  endUnrun: (
    ref: AttemptRef,
    key: string,
    started: Extract<RecordedEvent, { type: 'step.started' }>,
    ending: Ending,
  ) => false;
  issue: (command: EngineCommand, also?: (tx: EventStoreTransaction) => void) => boolean;
  /** Renews the driver's leases. */
  heartbeat: () => void;
  leaseOwner: (key: string) => string | undefined;
  leaseAttempt: (tx: EventStoreTransaction, key: string) => void;
  releaseAttempt: (key: string) => void;
  ledger: Ledger;
  /** Runs `work` until an effect's deadline, then aborts its signal and rejects. */
  withinDeadline: <T>(key: EffectKey, work: (signal: AbortSignal) => Promise<T>) => Promise<T>;
}

/** The commit the source of `proof` started in its worktree at; throws when it ran in none. */
const sourceStart = (state: State, { source }: Proof): string => {
  const step = state.batches.get(source.batch)?.steps.get(source.step);
  const attempt = step?.attempts.get(source.attempt);
  const ran = step === undefined || attempt === undefined ? undefined : ranIn(step, attempt);
  if (ran === undefined) {
    throw new Error(`${source.step}#${source.attempt} of batch ${source.batch} ran in no worktree`);
  }
  return ran.worktree.commit;
};

/**
 * The end of an attempt that `reason` kept from starting: one that could not reach GitHub spends
 * no retry.
 */
const unstarted = (reason: string, unreachable = cannotReachGitHub(reason)): Ending => ({
  kind: 'failed',
  retryable: true,
  reason,
  ...(unreachable ? { unreachable } : {}),
});

/**
 * The end of a retry of a turn overrun whose session cannot be resumed, for `fallback`'s reason: a
 * fresh start would run out of the same budget, so the retry ends here.
 */
const overrunUnresumed = (ref: AttemptRef, fallback: string | undefined): Ending => {
  const why = fallback ?? `${ref.stepId}#${ref.attempt - 1} has no session to resume`;
  const reason = `the turn budget ran out, and its session cannot be resumed: ${why}`;
  return { kind: 'failed', retryable: false, reason };
};

/** Where a session ran: its worktree and the attempt that made it, or its checkouts. */
type InWorktree = { from: AttemptRef; worktree: WorktreeRef };
type Place = InWorktree | { from: AttemptRef; checkouts: readonly CheckoutRef[] };

/** How the folder of a session's place is given back; none when it cannot be here. */
type Back = (place: Place) => (() => Promise<{ path: string; start?: string }>) | undefined;

/** A new session, with why when its brewer would have resumed one. */
interface Fresh {
  kind: 'fresh';
  fallback?: string;
  /** The worktree it takes over: the attempt that made it, where it is now and where it began. */
  taken?: { attempt: number; path: string; commit: string };
}

/** The first attempt of `step` that ran the session `id`: the one that started it. */
const startOf = (step: Step, id: string) =>
  [...step.attempts.values()]
    .flatMap((each) => (each.phase === 'scheduled' ? [] : [each]))
    .find((each) => each.session?.id === id);

export const createAttemptStarts = (options: AttemptStartsOptions) => {
  const {
    state: currentState,
    store,
    clock,
    owner,
    openedAt,
    expired,
    recipes,
    recipesOf = () => recipes,
    worktrees,
    brews,
    reads,
    resumes,
    limits,
    sessionId,
    agent,
    pick,
    kindOf,
    actions,
    attemptOf,
    interactive,
    runs,
    startedHere,
    recordStart,
    endUnrun,
    issue,
    heartbeat,
    leaseOwner,
    leaseAttempt,
    releaseAttempt,
    ledger,
    withinDeadline,
  } = options;

  /** The recipe `name` as the batch `batchId` asks it. */
  const recipeCalled = (batchId: string, name: string) =>
    recipes.find(name, askedOf(currentState(), batchId, options.repositories));

  /**
   * What the start of attempt `ref` records of the files its brewer reads; nothing for a step with
   * no brewer. A prove attempt reads those of the attempt it proves.
   */
  const filesOf = async (ref: AttemptRef): Promise<{ files?: StepFiles }> => {
    const state = currentState();
    const of = brewerRefOf(state, ref);
    const asked = askedOf(state, of.batchId, options.repositories);
    const name = attemptRecipeOf(state, of) ?? '';
    const read = recipesOf(ref).stepFiles?.(name, of.stepId, asked);
    return read === undefined ? {} : { files: await recordedFiles(read, asked, options.committed) };
  };

  /**
   * The record of the attempt `from`, whose session is resumed: that session holds those texts and
   * reads none again.
   */
  const filesHeld = (from: AttemptRef): { files?: StepFiles } => {
    const files = (attemptOf(currentState(), from) as { files?: StepFiles } | undefined)?.files;
    return files === undefined ? {} : { files };
  };

  /**
   * Whether attempt `ref` of `batch` merges the base at its start, keeping a conflict:
   * `startsWithMerge`, with the merging steps of the recipe the attempt was scheduled
   * under.
   */
  const routedStart = (batch: Batch, ref: AttemptRef): boolean => {
    const name = attemptRecipeOf(currentState(), ref);
    return startsWithMerge(
      mergeRouteOf(batch, ref),
      (stepId) =>
        name !== undefined && recipeCalled(ref.batchId, name)?.mergesBase(stepId) === true,
    );
  };

  /** Records the start `event`; a refused one lets the lease of attempt `key` go. */
  const recordOrRelease = (
    key: string,
    event: Extract<RecordedEvent, { type: 'step.started' }>,
  ): boolean => {
    if (recordStart(event)) return true;
    releaseAttempt(key);
    return false;
  };

  /** What a session records of its agent: the one it runs on, and the asked one when another. */
  interface On {
    agent: string;
    asked?: string;
  }

  /** The agent a brewer's attempt `ref` starts on, or why no agent of its chain can serve. */
  const pickFor = async (ref: AttemptRef): Promise<On | { none: string }> => {
    const asked = agent(ref);
    if (!brews(ref) || pick === undefined) return { agent: asked };
    const picked = await pick(ref, asked);
    return 'none' in picked || picked.agent === asked ? picked : { agent: picked.agent, asked };
  };

  /** A new session in `worktree`, with why it starts fresh when its brewer would have resumed one. */
  const newSession = (on: On, worktree: string, fallback: string | undefined) => ({
    id: sessionId(),
    ...on,
    worktree,
    ...(fallback === undefined ? {} : { fallback }),
  });

  /**
   * Records the start of an attempt under its lease, with the worktree it was given and, for a
   * brewer's, the session it runs in, before claude can write anything under it; false when it
   * cannot start. An attempt whose worktree cannot be made fails retryably: whatever is in the way
   * stays, and the next attempt has names of its own.
   */
  const startAttempt = async (ref: AttemptRef, key: string): Promise<boolean> => {
    // An interactive step's session opens now: a person's wait, which the status shows.
    const at = clock().toISOString();
    const since = interactive(ref) ? { interactiveSince: at } : {};
    const started = { type: 'step.started', ...ref, at, ...since } as const;
    if (worktrees.length === 0) {
      const record = { ...started, ...(await filesOf(ref)) };
      return recordStart(record, (tx) => leaseAttempt(tx, key));
    }
    // The lease first: only the holder of an attempt's lease may make its worktree. Read in the
    // transaction that writes it: another driver that lost the batch to a takeover may have
    // leased the attempt since the pass read its leases, and the start waits for it.
    const leased = store.withTransaction((tx) => {
      const holder = leaseOwner(key);
      if (holder !== undefined && holder !== owner) return false;
      leaseAttempt(tx, key);
      return true;
    });
    if (!leased) return false;
    // Before any worktree: an attempt no agent can serve makes none.
    const on = await pickFor(ref);
    if ('none' in on) {
      const ending = { kind: 'blocked', blockerKind: 'environment', summary: on.none } as const;
      return endUnrun(ref, key, started, { ...ending, unserved: true });
    }
    // A prove attempt of a Brewery order runs in its source's repository, never in checkouts.
    const proof = proofOf(currentState(), ref);
    if (proof === undefined && inCheckouts(currentState(), ref.batchId)) {
      return startInCheckouts(ref, key, started, on);
    }
    let repository: RepositoryWorktrees;
    let made: Pick<AttemptWorktree, 'path' | 'commit'>;
    // The worktree this attempt is given: none when it takes over an earlier one.
    let worktree: WorktreeRef | undefined;
    let taken: Fresh['taken'];
    let merges = true;
    let fallback: string | undefined;
    // Whether `create` made the worktree, whose fetch left the base's tip for the merge of the base.
    // After a start at a commit by its sha the merge reads the tip from the remote.
    let fetched = true;
    try {
      const state = currentState();
      repository = repositoryOf(
        state,
        proof === undefined ? ref.batchId : proof.source.batch,
        worktrees,
      );
      const batch = state.batches.get(ref.batchId);
      if (batch === undefined) throw new Error(`no batch ${ref.batchId}`);
      const { recreate } = repository.manager;
      const resumed = await resumption(batch, ref, on, (found) =>
        recreate === undefined || !('worktree' in found)
          ? undefined
          : async () => {
              const { commit } = found.worktree;
              return { path: (await recreate(found.from, commit)).path, start: commit };
            },
      );
      if (resumed.kind === 'resumed') {
        // In the worktree of the session it continues, with none of its own.
        const record = { ...started, session: resumed.session, ...filesHeld(resumed.from) };
        if (!recordOrRelease(key, record)) return false;
        // A routed fix's merge, kept in that worktree or made again in one recreated without it.
        if (!routedStart(batch, ref) || resumed.start === undefined) return true;
        const { worktree: path } = resumed.session;
        return mergeBase(ref, key, repository, { path, commit: resumed.start }, false);
      }
      fallback = resumed.fallback;
      taken = resumed.taken;
      if (taken !== undefined) {
        // With the work in it, which is no fresh start that would run out of the same turns.
        made = taken;
        fetched = false;
        // A worktree taken over keeps its merge of the base: as a resumed one, only a routed fix's.
        merges = routedStart(batch, ref);
      } else if (afterOverrun(batch, ref)) {
        return endUnrun(ref, key, started, overrunUnresumed(ref, fallback));
      } else {
        // At the commits of the steps before it, or for the step a red proof proves, at the latest
        // code, a blocked round's tip included. The recipe the attempt was scheduled
        // under decides.
        // A prove attempt starts where its source did, a stocktake's where its batch recorded, and
        // a claimed pull request's at the head a person approved, which the base never stands in
        // for: each ends unrun when no clone or remote has that commit.
        let sha =
          proof === undefined
            ? (recordedStocktake(state, ref.batchId)?.commit ?? batch.claimedPullRequest?.head)
            : sourceStart(state, proof);
        let revision = repository.base;
        if (sha === undefined) {
          const name = attemptRecipeOf(state, ref);
          const proven =
            name !== undefined && recipeCalled(ref.batchId, name)?.proven(ref.stepId) === true;
          revision = attemptStart(batch, ref.stepId, repository, proven);
          // With no commit of the batch to start at, it starts at its recorded base, not where the
          // base is now. Fetched all the same: a clone whose base is behind that commit would read
          // the commits between as the batch's change.
          if (revision === repository.base && batch.base !== undefined) {
            await repository.manager.fetch?.();
            sha = batch.base;
          }
        }
        let created: AttemptWorktree;
        if (sha === undefined) {
          created = await repository.manager.create(ref, revision);
        } else {
          fetched = false;
          const at = (await repository.manager.fromCommit?.(ref, sha)) ?? { kind: 'gone' };
          if (at.kind === 'gone') {
            const reason = `the commit it starts at, ${sha}, is in no clone and not on the remote`;
            return endUnrun(ref, key, started, { kind: 'failed', retryable: false, reason });
          }
          created = at.worktree;
        }
        made = created;
        worktree = { repo: repository.repo, ...created };
      }
    } catch (error) {
      const reason = `the attempt could not get its worktree: ${messageOf(error)}`;
      return endUnrun(ref, key, started, unstarted(reason));
    }
    let bases: Awaited<ReturnType<NonNullable<DriverOptions['basesOf']>>> = [];
    try {
      bases = (await options.basesOf?.(ref)) ?? [];
    } catch (error) {
      const reason = `the base of another repository could not be read: ${messageOf(error)}`;
      return endUnrun(ref, key, started, unstarted(reason));
    }
    const over = taken === undefined ? {} : { workingCopyOf: taken.attempt };
    const session = brews(ref)
      ? { session: { ...newSession(on, made.path, fallback), ...over } }
      : {};
    const read = bases.length > 0 ? { bases: [...bases] } : {};
    const own = worktree === undefined ? {} : { worktree };
    const record = { ...started, ...session, ...own, ...read, ...(await filesOf(ref)) };
    if (!recordOrRelease(key, record)) return false;
    return merges ? mergeBase(ref, key, repository, made, fetched) : true;
  };

  /**
   * Whether an attempt of `batchId` runs in checkouts of every repository instead of a worktree: a
   * Brewery order, with no repository of its own, in a Brewery of several.
   */
  const inCheckouts = (state: State, batchId: string): boolean =>
    worktrees.length > 1 && ownRepoOf(state, batchId) === undefined;

  /**
   * Makes a checkout of every repository for attempt `ref`, each at what `at` gives it, in one
   * folder: that folder and what to record of each.
   */
  const checkOut = async (
    ref: AttemptRef,
    at: (repository: RepositoryWorktrees) => Target,
  ): Promise<{ folder: string; checkouts: CheckoutRef[] }> => {
    const checkouts: CheckoutRef[] = [];
    for (const repository of worktrees) {
      const { repo, alias, manager } = repository;
      if (manager.checkout === undefined) throw new Error(`${repo} cannot be checked out here`);
      const made = await manager.checkout(ref, checkoutName(repo, alias), at(repository));
      checkouts.push({ repo, path: made.path, commit: made.commit });
    }
    // Checkouts are made only in a Brewery of several repositories, so there is a first.
    const [first] = checkouts as [CheckoutRef, ...CheckoutRef[]];
    return { folder: dirname(first.path), checkouts };
  };

  /**
   * Starts an attempt of a Brewery order in a Brewery of several repositories: a
   * read-only one in a folder with a checkout of each at its base, or in the folder of the session
   * it continues, made again at the recorded commits. Any other attempt fails for good: such an
   * order only plans.
   */
  const startInCheckouts = async (
    ref: AttemptRef,
    key: string,
    started: Extract<RecordedEvent, { type: 'step.started' }>,
    on: On,
  ): Promise<boolean> => {
    const fail = (ending: Ending): false => endUnrun(ref, key, started, ending);
    if (!reads(ref)) {
      const reason = `step ${ref.stepId} writes, and a Brewery order in a Brewery of ${worktrees.length} repositories only plans: label it recipe:mash, or file it in its repository with the intake label`;
      return fail({ kind: 'failed', retryable: false, reason });
    }
    let fallback: string | undefined;
    let made: { folder: string; checkouts: CheckoutRef[] };
    try {
      const batch = currentState().batches.get(ref.batchId);
      if (batch === undefined) throw new Error(`no batch ${ref.batchId}`);
      const resumed = await resumption(batch, ref, on, (found) =>
        'checkouts' in found
          ? async () => {
              const back = await checkOut(found.from, ({ repo }) => {
                const recorded = found.checkouts.find((each) => sameRepo(each.repo, repo));
                if (recorded === undefined) throw new Error(`no checkout of ${repo} was recorded`);
                return { kind: 'resume', commit: recorded.commit };
              });
              return { path: back.folder };
            }
          : undefined,
      );
      if (resumed.kind === 'resumed') {
        const held = filesHeld(resumed.from);
        return recordOrRelease(key, { ...started, session: resumed.session, ...held });
      }
      fallback = resumed.fallback;
      if (afterOverrun(batch, ref)) return fail(overrunUnresumed(ref, fallback));
      made = await checkOut(ref, ({ base }) => ({ kind: 'new', base }));
    } catch (error) {
      const reason = `the attempt could not get its checkouts: ${messageOf(error)}`;
      return fail(unstarted(reason));
    }
    const session = newSession(on, made.folder, fallback);
    const record = { ...started, session, checkouts: made.checkouts, ...(await filesOf(ref)) };
    return recordOrRelease(key, record);
  };

  /**
   * Merges the base into the worktree of `ref` before it runs, when its step is the recipe's last
   * check before the pull request, or a pull request's failing check on its merged tree or its
   * conflict sent it back, or a conflict at a check's base merge did, or a failed check of a step
   * that merges the base itself, or a brewer's findings that need the base did
   * (docs/design/recipes/open-pull-request.md): through the ledger, under an effect's deadline, so
   * a kill on either side of it never merges twice. True when the attempt runs; otherwise it is finished, blocked on the files
   * a merge conflicts in (the batch goes back along the step's `onFail` route while its pass has a
   * round left, and is Stuck otherwise) or failed retryably, and lets its lease go.
   */
  const mergeBase = async (
    ref: AttemptRef,
    key: string,
    { merge, manager, base }: RepositoryWorktrees,
    made: Pick<AttemptWorktree, 'path' | 'commit'>,
    fetched: boolean,
  ): Promise<boolean> => {
    if (merge === undefined) return true;
    const batch = currentState().batches.get(ref.batchId);
    const name = batch?.recipe?.name;
    if (batch === undefined || name === undefined) return true;
    // Also at the start of a fix its pull request sent back, or a check's conflict did, or green's
    // failed check, or findings with `needsBase`, its conflict kept for the brewer: what the round
    // answers is only there.
    const keep = routedStart(batch, ref);
    const merges = recipeCalled(ref.batchId, name)?.mergesBase(ref.stepId) === true || keep;
    if (!merges) return true;
    let ending: Ending | undefined;
    // The signal of the fetch of the base under way: a deadline that aborts it found GitHub hung,
    // where one that ends the merge itself says nothing of GitHub.
    let fetching: AbortSignal | undefined;
    // Renewed before it, as before every effect: none is renewed during one.
    heartbeat();
    try {
      const tree = { path: made.path, start: made.commit };
      // The fetch of `create` left the base's tip in the clone: read once, before the ledger looks
      // at the worktree, and merged as it is, so the push fetches nothing a second time.
      const tip = fetched ? await manager.baseTip?.(base) : undefined;
      const fetchTip: BaseMerge['push']['baseTip'] = async (name, signal) => {
        fetching = signal;
        const found = await merge.push.baseTip(name, signal);
        fetching = undefined;
        return found;
      };
      const baseTip = tip === undefined ? fetchTip : async () => tip;
      const own = { ...merge, push: { ...merge.push, baseTip } };
      const target = baseMergeTarget(own, tree, ref.stepId, keep);
      const merging = baseMergeKey(ref);
      const { result } = await withinDeadline(merging, (signal) =>
        applyEffect(ledger, merging, target, signal),
      );
      ending = mergeEnding(result, merge.base);
    } catch (error) {
      const reason = `the base could not be merged: ${messageOf(error)}`;
      ending = unstarted(reason, fetching?.aborted === true || cannotReachGitHub(reason));
    }
    if (ending === undefined) return true;
    if (!issue({ kind: 'finish', ...ref, ending }, (tx) => tx.releaseLease(key))) {
      releaseAttempt(key);
    }
    return false;
  };

  /** The folder the started attempt `ref` runs in. */
  const worktreeOf = (state: State, ref: AttemptRef): string | undefined =>
    startedWorktreePath(attemptOf(state, ref));

  /**
   * How `ref` ended, with a `done` failed retryably while the conflict its start merge kept is
   * unconcluded in its worktree, and a blend's `unchanged` made a success when its merge was
   * concluded before it ran. Never throws: git that cannot answer fails it the same.
   */
  const concluded = async (ref: AttemptRef, end: AttemptEnd): Promise<AttemptEnd> => {
    const { ending } = end;
    const unchanged = ending.kind === 'blocked' && ending.blockerKind === 'unchanged';
    if ((ending.kind !== 'succeeded' && !unchanged) || worktrees.length === 0) return end;
    try {
      const state = currentState();
      const result = startMergeOf(state, ref);
      if (ending.kind === 'blocked') {
        const batch = state.batches.get(ref.batchId);
        const name = attemptRecipeOf(state, ref);
        const sentOnly =
          batch !== undefined &&
          name !== undefined &&
          recipeCalled(ref.batchId, name)?.skip(batch, ref.stepId) === ONLY_WHEN_SENT;
        // Nothing in progress and no change but the step's own out doc, which its brewer wrote there.
        const clean = async (): Promise<boolean> => {
          const { merge } = repositoryOf(state, ref.batchId, worktrees);
          return cleanWorktree(merge, worktreeOf(state, ref), limits(ref).outDoc.file);
        };
        // Git that cannot answer leaves the end as the brewer gave it, never a retry of the blend.
        const nothing = await nothingToBlend({ sentOnly, start: result, clean }).catch(() => false);
        if (!nothing) return end;
        const output = { status: 'done', summary: ending.summary, assumptions: [] };
        return { ...end, ending: { kind: 'succeeded', output } };
      }
      if (result?.kept === undefined) return end;
      const { merge } = repositoryOf(state, ref.batchId, worktrees);
      const path = worktreeOf(state, ref);
      if (merge === undefined || path === undefined) return end;
      const reason = await unconcludedMerge(merge, path, result);
      return reason === undefined
        ? end
        : { ...end, ending: { kind: 'failed', retryable: true, reason } };
    } catch (error) {
      const reason = `the merge of the base could not be read: ${messageOf(error)}`;
      return { ...end, ending: { kind: 'failed', retryable: true, reason } };
    }
  };

  /**
   * The tip of the branch a brewer's attempt `ref` succeeded or ended blocked on findings on, read
   * before the cleanup removes the branch, so its step's commits end there once it is gone,
   * and the Gauger's round routed back starts there: the branch of the
   * attempt whose worktree a resumed one ran in. No tip for any other end, and for an attempt
   * in a folder of checkouts, which has no worktree record. A branch git cannot read twice (a lock,
   * a scanner holding the file) fails the end retryably with git's words, so the work is not spent
   * on a lost attempt.
   */
  const tipOf = async (
    ref: AttemptRef,
    end: AttemptEnd,
  ): Promise<{ end: AttemptEnd; tip?: string }> => {
    if (!leavesCode(end.ending) || !brews(ref) || worktrees.length === 0) return { end };
    const state = currentState();
    if (inCheckouts(state, ref.batchId)) return { end };
    const { manager } = repositoryOf(state, ref.batchId, worktrees);
    let unread: unknown;
    for (let read = 0; read < 2; read++) {
      try {
        return { end, tip: await manager.tip(madeBy(state.batches.get(ref.batchId), ref)) };
      } catch (error) {
        unread = error;
      }
    }
    const reason = `the tip of the branch could not be read: ${messageOf(unread)}`;
    return { end: { ...end, ending: { kind: 'failed', retryable: true, reason } } };
  };

  /**
   * The folder of `place`, given back for the session `name` ran in; else why it cannot be, with
   * which the attempt starts afresh.
   */
  const givenBack = async (
    name: string,
    place: Place,
    back: Back,
  ): Promise<{ path: string; start?: string } | { why: string }> => {
    const giveBack = back(place);
    if (giveBack === undefined) return { why: `the worktree of ${name} cannot be recreated here` };
    try {
      return await giveBack();
    } catch (error) {
      const why = `the worktree of ${name} could not be recreated: ${messageOf(error)}`;
      // The session waits for GitHub with the attempt: a fresh start would throw its work away.
      if (cannotReachGitHub(why)) throw new Error(why);
      return { why };
    }
  };

  /** A fresh start in the worktree of `place`, whose session cannot go on for `reason`. */
  const takeOver = async (
    name: string,
    place: Extract<Place, { worktree: unknown }>,
    reason: string,
    back: Back,
  ): Promise<Fresh> => {
    const given = await givenBack(name, place, back);
    if ('why' in given) return { kind: 'fresh', fallback: given.why };
    const { commit } = place.worktree;
    const taken = { attempt: place.from.attempt, path: given.path, commit };
    return { kind: 'fresh', fallback: reason, taken };
  };

  /** Whether the session `id` of `step` is of another kind of agent than `agent` is. */
  const ofAnotherKind = (step: Step, id: string, agent: string): boolean => {
    const ran = startOf(step, id)?.session?.agent;
    const was = ran === undefined ? undefined : kindOf?.(ran);
    const is = kindOf?.(agent);
    // An agent models.jsonc no longer has is of no known kind.
    return was !== undefined && is !== undefined && was !== is;
  };

  /**
   * The session a retry of `ref` continues, in the worktree of the attempt that started it, given
   * back; else a fresh start, with why when its brewer would have resumed one. A session that
   * cannot go on, being of another kind of agent or lost by a backup, leaves its worktree to the
   * fresh start. A start waits for the lease of the attempt before it anyway.
   */
  const resumption = async (
    batch: Batch,
    ref: AttemptRef,
    on: On,
    back: Back,
  ): Promise<
    { kind: 'resumed'; session: StartedSession; from: AttemptRef; start?: string } | Fresh
  > => {
    const step = batch.steps.get(ref.stepId);
    const before = retriedBy(step, ref.attempt);
    if (step && before?.phase === 'finished' && unresumedOnAnotherAgent(step, before)) {
      const ran = ranIn(step, before);
      // A Brewery order's checkouts hold no work to go on with.
      if (ran !== undefined) {
        const name = `${ref.stepId}#${before.attempt}`;
        const place = { from: { ...ref, attempt: ran.attempt }, worktree: ran.worktree };
        return takeOver(name, place, `${name} could not resume its session`, back);
      }
    }
    // After a turn overrun, a deadline, a hung process or a stopped driver whatever the brewer's
    // retryMode: a fresh start would meet the same budget or throw the work done away.
    // So after an answer: the run that asked paused with its work in its worktree, but
    // an interactive step's session opens anew.
    const found =
      brews(ref) &&
      (resumes(ref) ||
        (afterAnswer(batch, ref) && !interactive(ref)) ||
        afterOverrun(batch, ref) ||
        afterLimitStop(batch, ref) ||
        afterMove(batch, ref) ||
        afterDriverStop(batch, ref))
        ? resumeOf(batch, ref)
        : undefined;
    if (found === undefined) return { kind: 'fresh' };
    if (found.kind === 'fresh') return { kind: 'fresh', fallback: found.why };
    // A limit stop resumes only when this process ran the stopped attempt and stopped it: the run
    // of another driver, or of an earlier process, may still go on in its worktree, and so may a
    // run of this one that no tick stopped yet.
    const stopped = retriedBy(batch.steps.get(ref.stepId), ref.attempt);
    const keyOf = (attempt: { attempt: number }) =>
      attemptKey.encode({ ...ref, attempt: attempt.attempt });
    // A lost attempt resumes only where its lease was this owner's and its run died with an earlier
    // process of it: this driver's start expired the lease, or an earlier start did and recorded
    // the loss before this one began. Or where a person took the batch over to resume this step,
    // which waits for its run to end. Another lease that ran out is of a driver that may stall, its
    // run going on in the worktree, a hung one of this driver too. A loss this process
    // recorded stays fresh unless its start expired the lease: a run of it that has not ended may
    // still go on.
    const takenToResume = batch.takeover?.to === owner && batch.takeover.resumes === ref.stepId;
    const expiredHere =
      stopped?.phase === 'finished' &&
      stopped.outcome.kind === 'failed' &&
      lostLeaseOwner(stopped.outcome.reason) === owner &&
      (expired.includes(keyOf(stopped)) || Date.parse(stopped.finishedAt) <= openedAt) &&
      !runs.has(keyOf(stopped));
    if (afterDriverStop(batch, ref) && !takenToResume && !expiredHere) {
      return {
        kind: 'fresh',
        fallback: `${ref.stepId}#${stopped?.attempt} was lost under a driver that may still run`,
      };
    }
    if (afterLimitStop(batch, ref)) {
      if (stopped === undefined || !startedHere.has(keyOf(stopped))) {
        return {
          kind: 'fresh',
          fallback: `${ref.stepId}#${stopped?.attempt} ran under another process`,
        };
      }
      if (runs.has(keyOf(stopped))) {
        return {
          kind: 'fresh',
          fallback: `${ref.stepId}#${stopped?.attempt} has not stopped running yet`,
        };
      }
    }
    const { from, session } = found;
    const name = `${from.stepId}#${from.attempt}`;
    if (step !== undefined && ofAnotherKind(step, session, on.agent)) {
      const reason = `${name} ran on another kind of agent`;
      // Its agent cannot read that session. Checkouts hold no work to go on with.
      return 'worktree' in found
        ? takeOver(name, found, reason, back)
        : { kind: 'fresh', fallback: reason };
    }
    const given = await givenBack(name, found, back);
    if ('why' in given) return { kind: 'fresh', fallback: given.why };
    const { path, start } = given;
    const resumedIn = { id: session, ...on, resumes: session, worktree: path };
    const at = start === undefined ? {} : { start };
    // What the session holds was read at its start, which for one that took over a worktree is not
    // the attempt that made it.
    const first = step && startOf(step, session);
    const read = first === undefined ? from : { ...ref, attempt: first.attempt };
    return { kind: 'resumed', session: resumedIn, from: read, ...at };
  };

  /**
   * The limits `ref` runs with, and whether the driver could resume its session: a claude step
   * whose worktree manager recreates worktrees, so a turn overrun is retryable.
   */
  const limitsOf = (ref: AttemptRef): AttemptLimits => {
    const given = limits(ref);
    if (!brews(ref) || worktrees.length === 0) return given;
    // A Brewery order's checkouts are made again by every repository's manager.
    if (inCheckouts(currentState(), ref.batchId)) {
      const all = worktrees.every(({ manager }) => manager.checkout !== undefined);
      return all ? { ...given, resumable: true } : given;
    }
    const { manager } = repositoryOf(currentState(), ref.batchId, worktrees);
    return manager.recreate === undefined ? given : { ...given, resumable: true };
  };

  /**
   * Records the start of an action attempt, which the driver runs itself through its effects: no
   * lease, since no process runs it and the holder of the batch's lease applies the effects, and
   * no worktree, since the push reads the task tree in the clone. Without
   * actions to run it, the attempt is blocked on its environment at once.
   */
  const startAction = (ref: AttemptRef, action: RecipeAction): boolean => {
    if (!recordStart({ type: 'step.started', ...ref, at: clock().toISOString() })) return false;
    // A gate does nothing but let the batch wait for a person's approve.
    if (action === 'gate') {
      issue({ kind: 'finish', ...ref, ending: { kind: 'succeeded', output: { ...GATE_OUTPUT } } });
      return true;
    }
    if (actions === undefined) {
      const summary = `the driver has no code host to run the ${action} action of step ${ref.stepId} on`;
      issue({
        kind: 'finish',
        ...ref,
        ending: { kind: 'blocked', blockerKind: 'environment', summary },
      });
    }
    return true;
  };

  return { startAttempt, startAction, limitsOf, concluded, tipOf };
};
