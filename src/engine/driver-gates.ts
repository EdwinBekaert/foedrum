// What a scheduled attempt passes before it starts (docs/design/engine/drivers.md): the gates that
// stop its batch for a person, and the ends it gets without running. The driver's own state and
// writes come in as dependencies.

import { messageOf } from '../platform/errors.ts';
import type { CheckedPart } from '../schemas/events.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { Ending, EngineCommand, RecordedEvent } from './decide.ts';
import type { DriverOptions, RepositoryWorktrees } from './driver.ts';
import type { Ledger } from './effects.ts';
import type { EventStoreTransaction } from './event-store.ts';
import { type Attempt, attemptRecipeOf, type Batch, type State } from './fold.ts';
import { heardUpTo, type OrderCheck } from './order-changes.ts';
import { checkedPartsOf, cleanedShown, type OrderSecretGate } from './order-secrets.ts';
import { PULL_REQUEST_RECIPE, type PullRequestHeadCheck } from './pull-request-claims.ts';
import { fixRoundEnded } from './pull-request-fix.ts';
import { type Recipe, type RecipeAction, STOCKTAKING_GROUP } from './recipes.ts';
import { commentsReadBefore, commentsReadBy } from './session-resume.ts';
import { earlierStocktake, readStocktakeOrder, type StocktakeSource } from './stocktake.ts';
import { recordedKey, recordedStocktake, StocktakeRecorded } from './stocktake-record.ts';

export interface StartGatesOptions {
  stocktake: DriverOptions['stocktake'];
  orderCheck: DriverOptions['orderCheck'];
  headCheck: DriverOptions['headCheck'];
  bumpCheck: DriverOptions['bumpCheck'];
  runsSystem: DriverOptions['runsSystem'];
  docsSkip: DriverOptions['docsSkip'];
  scoutSkip: DriverOptions['scoutSkip'];
  orderSecrets: DriverOptions['orderSecrets'];
  /** The folded state of every committed event. */
  state: () => State;
  clock: () => Date;
  worktrees: readonly RepositoryWorktrees[];
  brews: (attempt: AttemptRef) => boolean;
  attemptOf: (state: State, ref: AttemptRef) => Attempt | undefined;
  /** The recipe of `ref`'s batch, when it has `ref`'s step. */
  recipeOf: (ref: AttemptRef) => Recipe | undefined;
  /** The action `ref`'s step is in its batch's recipe, or `undefined` for any other step. */
  actionOf: (ref: AttemptRef) => RecipeAction | undefined;
  /** The batches the driver holds now. */
  held: Pick<ReadonlySet<string>, 'has'>;
  /** Renews the driver's leases. */
  heartbeat: () => void;
  /** How long one effect may take, which is how often the leases are renewed while a gate runs. */
  deadlineMs: number;
  ledger: Pick<Ledger, 'record'>;
  issue: (command: EngineCommand, also?: (tx: EventStoreTransaction) => void) => boolean;
  /** `issue` under the lease of `batchId`; false when it is not recorded. */
  issueHolding: (batchId: string, command: EngineCommand) => boolean;
  recordStart: (event: Extract<RecordedEvent, { type: 'step.started' }>) => boolean;
  /** Records the bare start of an attempt, then its ending, and lets its lease go. */
  endUnrun: (
    ref: AttemptRef,
    key: string,
    started: Extract<RecordedEvent, { type: 'step.started' }>,
    ending: Ending,
  ) => false;
}

/**
 * What became of a scheduled attempt before its start: it may start; it was cancelled, or the
 * record of that refused; it ended without running; or a gate holds it for a person.
 */
export type BeforeStart = 'start' | 'cancelled' | 'refused' | 'unrun' | 'held';

export const createStartGates = (options: StartGatesOptions) => {
  const {
    state: currentState,
    clock,
    worktrees,
    brews,
    stocktake,
    orderCheck,
    headCheck,
    bumpCheck,
    runsSystem,
    docsSkip,
    scoutSkip,
    orderSecrets,
    attemptOf,
    recipeOf,
    actionOf,
    held,
    heartbeat,
    deadlineMs,
    ledger,
    issue,
    issueHolding,
    recordStart,
    endUnrun,
  } = options;

  /**
   * What a stocktake batch's first attempt records: the repository its order names, the
   * tip of that repository's base, the Stocktaker steps it runs and the last stocktake of the
   * repository to recheck, so every attempt reads one commit and rechecks the same findings; or the
   * one line that stops the batch. Never reads the order or the last stocktake again once recorded.
   */
  const stockOf = async (
    ref: AttemptRef,
    source: StocktakeSource,
    { name, steps }: NonNullable<Recipe['stocktakes']>,
  ): Promise<StocktakeRecorded | { reason: string }> => {
    const recorded = recordedStocktake(currentState(), ref.batchId, name);
    if (recorded !== undefined) return recorded;
    const order = readStocktakeOrder(
      await source.orderText(ref.batchId),
      worktrees.map(({ repo }) => repo),
      steps.map(({ step }) => step),
    );
    if (order.kind === 'refused') return { reason: order.reason };
    const own = worktrees.filter(({ repo }) => repo === order.repo);
    const tips = await Promise.all(
      own.map(async ({ manager, base }) => {
        await manager.fetch?.();
        return manager.baseTip?.(base);
      }),
    );
    // After the fetch, so the clone holds the commit the last stocktake read.
    let ran: readonly string[] = [];
    const earlier = await earlierStocktake(
      source,
      order.repo,
      async (prefix) => own[0]?.manager.resolveCommit?.(prefix),
      name,
      (last) => {
        ran = last;
      },
    );
    const stock = StocktakeRecorded.parse({
      repo: order.repo,
      commit: tips[0],
      steps: steps
        .filter(({ step }) => order.lenses.includes(step))
        .map((each) => (ran.includes(each.step) ? each : { ...each, inFull: true })),
      earlier,
    });
    ledger.record(recordedKey(ref.batchId, name), stock);
    return stock;
  };

  /**
   * Whether the attempt `ref` ended before it started: a stocktake batch's order cannot be taken,
   * which fails it for good with one line, or a child of a parallel group is left out, which skips
   * it: a Stocktaker step the order leaves out, or one whose `when` is false.
   */
  const endsUnrun = async (batch: Batch, ref: AttemptRef, key: string): Promise<boolean> => {
    const recipe = recipeOf(ref);
    const bare = () => ({ type: 'step.started', ...ref, at: clock().toISOString() }) as const;
    const grouped = recipe?.group(ref.stepId);
    let when: string | undefined;
    if (recipe?.stocktakes !== undefined) {
      if (stocktake === undefined) {
        throw new Error(
          `the driver has no source for the order of the stocktake batch ${ref.batchId}`,
        );
      }
      const stock = await stockOf(ref, stocktake, recipe.stocktakes);
      if ('reason' in stock) {
        endUnrun(ref, key, bare(), { kind: 'failed', retryable: false, reason: stock.reason });
        return true;
      }
      const left = !stock.steps.some(({ step }) => step === ref.stepId);
      if (grouped === STOCKTAKING_GROUP && left) when = 'lenses';
    }
    if (grouped !== undefined) when ??= recipe?.skip(batch, ref.stepId);
    if (when === undefined) return false;
    const { batchId, stepId } = ref;
    issue({ kind: 'record', event: { type: 'step.skipped', batchId, stepId, when } });
    const summary =
      when === 'lenses'
        ? 'the order leaves this lens out'
        : 'the threat model reaches no attack class of this hunter';
    const output = { status: 'done', summary, assumptions: [], findings: [] };
    endUnrun(ref, key, bare(), { kind: 'succeeded', output });
    return true;
  };

  /**
   * Whether attempt `ref` of a claimed pull request ended before it started, as the pull request's
   * proof says: a proven Dependabot bump skips the guest recipe's Taster, which no Taster reads,
   * and any other pull request skips its system run. A skipped step ends with nothing to say. A
   * person may brew a claimed batch with another recipe, whose steps still run. A read that fails
   * throws, as the head check's does.
   */
  const bumpSkips = async (batch: Batch, ref: AttemptRef, key: string): Promise<boolean> => {
    const system = runsSystem?.(ref) === true;
    if (bumpCheck === undefined || !(system || brews(ref))) return false;
    if (attemptRecipeOf(currentState(), ref) !== PULL_REQUEST_RECIPE) return false;
    let bump: boolean;
    try {
      bump = await bumpCheck(batch);
    } catch (error) {
      throw new Error(
        `the pull request could not be checked for a Dependabot bump: ${messageOf(error)}`,
      );
    }
    if (bump === system) return false;
    const { batchId, stepId } = ref;
    const when = system ? 'not a Dependabot bump' : 'dependabot';
    issue({ kind: 'record', event: { type: 'step.skipped', batchId, stepId, when } });
    const bare = { type: 'step.started', ...ref, at: clock().toISOString() } as const;
    const output = system
      ? null
      : {
          status: 'done',
          summary: 'a Dependabot bump, which no Taster reads',
          assumptions: [],
          verdict: 'approve',
          findings: [],
        };
    endUnrun(ref, key, bare, { kind: 'succeeded', output });
    return true;
  };

  /**
   * Ends attempt `ref` before it starts: its step is recorded as skipped, and it succeeds with a
   * done out doc that says `summary`. Returns true, for the check that skips it.
   */
  const endSkipped = (
    ref: AttemptRef,
    key: string,
    skipped: { when: string; note: string },
    summary: string,
  ): true => {
    const { batchId, stepId } = ref;
    issue({ kind: 'record', event: { type: 'step.skipped', batchId, stepId, ...skipped } });
    const bare = { type: 'step.started', ...ref, at: clock().toISOString() } as const;
    const output = { status: 'done', summary, assumptions: [] };
    endUnrun(ref, key, bare, { kind: 'succeeded', output });
    return true;
  };

  /**
   * Whether attempt `ref` of the documentation step ended before it started: nothing it documents
   * changed, or the repository has no docs part. A read that fails throws, as `bumpSkips`' does.
   */
  const docsSkips = async (ref: AttemptRef, key: string): Promise<boolean> => {
    const skip = await docsSkip?.(ref);
    if (skip === undefined) return false;
    const { when } = skip;
    const note = skip.note === undefined ? when : `${when}, ${skip.note}`;
    return endSkipped(ref, key, { when, note }, `the documentation step was skipped: ${when}`);
  };

  /** Whether attempt `ref` of a Hop scout ended before it started, so no session looks anything up. */
  const scoutSkips = (ref: AttemptRef, key: string): boolean => {
    const why = scoutSkip?.(ref);
    if (why === undefined) return false;
    return endSkipped(ref, key, { when: why, note: why }, `nothing was looked up: ${why}`);
  };

  /**
   * Whether the attempt `ref` reads the text of a claimed issue: a brewer reads it, an action its
   * title, a check step nothing, and a Brewery order has no claimed issue.
   */
  const readsIssue = (batch: Batch, ref: AttemptRef): boolean =>
    batch.repo !== undefined && (brews(ref) || actionOf(ref) !== undefined);

  /**
   * Whether the attempt `ref` of a claimed order waits for the engineer instead of starting: its
   * issue changed since its approval, so it goes Stuck with the question. A read that
   * fails throws, so the batch is set aside for the drive and checked again at the next tick, with
   * no attempt spent, and marked after an hour.
   */
  const changedOrder = async (batch: Batch, ref: AttemptRef): Promise<boolean> => {
    if (orderCheck === undefined || !readsIssue(batch, ref)) return false;
    let changes: Awaited<ReturnType<OrderCheck>>;
    try {
      changes = await orderCheck(batch);
    } catch (error) {
      throw new Error(
        `the order could not be checked for changes since its approval: ${messageOf(error)}`,
      );
    }
    if (changes === undefined) return false;
    issueHolding(batch.id, { kind: 'order_changed', ...ref, ...changes });
    return true;
  };

  /**
   * Whether the attempt `ref` of a batch that claimed a pull request waits for a person instead of
   * starting: the head moved since it was approved, so the batch goes Stuck and no attempt reads
   * it. A read that fails throws, as the order check's does: no attempt is spent, and the head is
   * read again at the next tick.
   */
  const movedHead = async (batch: Batch, ref: AttemptRef): Promise<boolean> => {
    if (headCheck === undefined) return false;
    let moved: Awaited<ReturnType<PullRequestHeadCheck>>;
    try {
      moved = await headCheck(batch);
    } catch (error) {
      throw new Error(
        `the head of the pull request could not be checked since its approval: ${messageOf(error)}`,
      );
    }
    if (moved === undefined) return false;
    issueHolding(batch.id, { kind: 'head_moved', ...ref, ...moved });
    return true;
  };

  /**
   * Whether the attempt `ref` of a claimed order waits for the engineer instead of starting: the
   * scan of the parts of its issue not yet checked at their last change found what looks like a
   * secret, or the sanitizer changed text aimed at an AI agent and Foedrum edited it (or GitHub
   * refused), so it goes Stuck on `sanitize`; what passes is recorded, as `continue` records what
   * Foedrum edited. A scan that fails throws, as the order check does, so no attempt is
   * spent and the scan runs again at the next tick.
   */
  const secretInOrder = async (batch: Batch, ref: AttemptRef): Promise<boolean> => {
    const { repo, issue: claimed } = batch;
    if (orderSecrets === undefined || repo === undefined || !readsIssue(batch, ref)) return false;
    let scan: Awaited<ReturnType<OrderSecretGate>>;
    // The parts that need no edit: they pass at the stop whatever GitHub does with the others.
    let passed: CheckedPart[] = [];
    // The sanitizer may run for minutes, longer than a lease: the leases are renewed as often as an
    // effect's deadline while the gate runs, and the gate is aborted when they cannot be renewed
    // or this driver lost the batch.
    const gating = new AbortController();
    heartbeat();
    const beating = setInterval(() => {
      try {
        heartbeat();
      } catch (error) {
        gating.abort(error);
      }
      if (!held.has(batch.id)) gating.abort();
    }, deadlineMs);
    try {
      scan = await orderSecrets(
        batch,
        checkedPartsOf(currentState(), repo, claimed),
        gating.signal,
        // The stop first, with what the text was: a driver that ends before the edits are done
        // still shows it, and `continue` then checks the edited parts again.
        (cleaned, more, unedited) => {
          passed = unedited;
          const cleaning = { parts: cleaned.map(cleanedShown), more, checked: unedited };
          if (!issueHolding(batch.id, { kind: 'sanitize', ...ref, found: [], more: 0, cleaning })) {
            throw new Error('the stop on the text about to be edited could not be recorded');
          }
        },
      );
    } catch (error) {
      throw new Error(`the order could not be scanned for secrets: ${messageOf(error)}`);
    } finally {
      clearInterval(beating);
    }
    if (scan.kind === 'found') {
      issueHolding(batch.id, { kind: 'sanitize', ...ref, found: scan.found, more: scan.more });
      return true;
    }
    if (scan.kind === 'cleaned' || scan.kind === 'refused') {
      const cleaning =
        scan.kind === 'cleaned'
          ? { parts: scan.cleaned.map(cleanedShown), more: scan.more, checked: scan.checked }
          : { parts: scan.refused.map(cleanedShown), more: scan.more, checked: passed };
      issueHolding(batch.id, { kind: 'sanitize', ...ref, found: [], more: 0, cleaning });
      return true;
    }
    if (scan.checked.length > 0) {
      const event = { type: 'order.checked', batchId: batch.id, parts: scan.checked } as const;
      issueHolding(batch.id, { kind: 'record', event });
    }
    return false;
  };

  /**
   * Whether the prove attempt `ref` waits for the engineer instead of starting: the issue of its
   * source, a claimed order's, changed since the later of the source's approval and the proof's own.
   * It reads the title, the body and the comments its source heard, as a brewer would.
   * A Brewery source is never checked. A read that fails throws, as `changedOrder`'s does.
   */
  const changedProof = async (batch: Batch, ref: AttemptRef): Promise<boolean> => {
    const state = currentState();
    const attempt = attemptOf(state, ref);
    const proof = attempt?.proof;
    if (orderCheck === undefined || proof === undefined) return false;
    const source = state.batches.get(proof.source.batch);
    if (source?.repo === undefined) return false;
    const from = {
      batchId: source.id,
      stepId: proof.source.step,
      attempt: proof.source.attempt,
    };
    const reads = {
      heardUpTo: heardUpTo(commentsReadBy(source, from), source.repo, source.issue),
      heardBefore: commentsReadBefore(source, from),
      approvedUpTo: attempt?.proofApproved?.upTo,
    };
    let changes: Awaited<ReturnType<OrderCheck>>;
    try {
      changes = await orderCheck(source, undefined, reads);
    } catch (error) {
      throw new Error(
        `the source of a proof could not be checked for changes since its approval: ${messageOf(error)}`,
      );
    }
    if (changes === undefined) return false;
    issueHolding(batch.id, {
      kind: 'proof_changed',
      ...ref,
      repo: source.repo,
      issue: source.issue,
      ...changes,
    });
    return true;
  };

  /** Puts the scheduled attempt `ref` of `batch` through each gate in turn, up to its start. */
  const beforeStart = async (batch: Batch, ref: AttemptRef, key: string): Promise<BeforeStart> => {
    // The fix round's pull request ended while this attempt waited: it never starts, and decide
    // sends the batch on to the action.
    if (fixRoundEnded(batch) && actionOf(ref) !== 'openPullRequest') {
      const started = { type: 'step.started', ...ref, at: clock().toISOString() } as const;
      return recordStart(started) &&
        issue({ kind: 'finish', ...ref, ending: { kind: 'cancelled' } })
        ? 'cancelled'
        : 'refused';
    }
    // No attempt of a claimed pull request starts once its head moved.
    const headMoved = await movedHead(batch, ref);
    // A proven Dependabot bump's Tasters never run. Nobody reads its text then, so no change of it
    // asks a person and no sanitizer cleans it.
    if (!headMoved && (await bumpSkips(batch, ref, key))) return 'unrun';
    // No attempt of a claimed order reads its issue once it changed since its approval.
    // Nor does an attempt read it while it holds what looks like a secret.
    if (
      headMoved ||
      (await changedOrder(batch, ref)) ||
      (await changedProof(batch, ref)) ||
      (await secretInOrder(batch, ref))
    ) {
      return 'held';
    }
    // A stocktake's order is read at its first attempt, and a Stocktaker it leaves out, or one
    // whose `when` is false, never runs.
    if (await endsUnrun(batch, ref, key)) return 'unrun';
    // A documentation step with nothing to document never runs, nor a Hop scout with nothing to
    // look up or no web to look it up on.
    if ((await docsSkips(ref, key)) || scoutSkips(ref, key)) return 'unrun';
    return 'start';
  };

  return { beforeStart };
};
