// The driver's effects pass (docs/design/engine/drivers.md): the effects due of each batch it holds,
// its actions' last, each through the ledger under an effect's deadline and the batch's lease, and
// what is recorded once none is left. The driver's own state and writes come in as dependencies.

import type { FailingPass } from '../schemas/events.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { CommandLog } from './command-log.ts';
import type { EngineCommand } from './decide.ts';
import type { Doing, DriverActions, DriverEffects, DriverNotice } from './driver.ts';
import { effectKey } from './effect-key.ts';
import { applyEffect, type EffectTarget, type Ledger, UnreadSources } from './effects.ts';
import { AwaitsEvaluation, EvaluationOver, isWaitKey } from './evaluate-effects.ts';
import type { EffectKey, EventStore, LoopPart } from './event-store.ts';
import type { FailureLines } from './failure-lines.ts';
import { type Attempt, deadlineHeld, runningAttempt, type State } from './fold.ts';
import type { RecipeAction } from './recipes.ts';
import type { FailurePass } from './supervisor-loop.ts';

export interface EffectsPassOptions {
  /** The command log: what it records, and the folded state of every committed event. */
  log: Pick<CommandLog, 'issue' | 'state'>;
  store: Pick<EventStore, 'findEffect'>;
  clock: () => Date;
  effects: DriverEffects | undefined;
  actions: DriverActions | undefined;
  /** How long one effect may take before it is given up and aborted. */
  deadlineMs: number;
  attemptOf: (state: State, ref: AttemptRef) => Attempt | undefined;
  /** The action `ref`'s step is in its batch's recipe, or `undefined` for any other step. */
  actionOf: (state: State, ref: AttemptRef) => RecipeAction | undefined;
  /** Whether the driver holds `batchId` now: it renews the lease it holds, or takes a free one. */
  claim: (batchId: string) => boolean;
  /**
   * The batches that wait, each with its effects in place of `effects` and `actions`, applied
   * under the lease its `claim` takes.
   */
  waiting?: {
    waits: (batchId: string) => boolean;
    effects: DriverEffects;
    claim: (batchId: string) => boolean;
  };
  /** Renews the driver's leases. */
  heartbeat: () => void;
  /** Whether a throw while it visited `batchId` is this driver's to say. */
  itsOwn: (batchId: string) => boolean;
  /** Whether `batchId` was taken over from a driver whose lease has not run out. */
  awaitsTakeover: (batchId: string) => boolean;
  issue: (command: EngineCommand) => boolean;
  doing: (what: Doing) => void;
  report: (notice: DriverNotice) => void;
  noteFailing: (batchId: string, pass: FailingPass, error: unknown, reading: boolean) => void;
  failureLines: Pick<FailureLines, 'failed' | 'passed'>;
  sayFailure: (notice: Extract<DriverNotice, { kind: 'batch_effects_failed' }>) => void;
  /** After a pass went over the batches to its end: says which recovered, of those `own` has. */
  passDone: (pass: FailurePass | 'effects', own: (batchId: string) => boolean) => void;
  /** Starts timing `part` of `batchId`: the function it returns tells the time since. */
  timing: (part: LoopPart['part'], batchId: string) => () => void;
  /** The message of whatever was thrown, by which a failure already said is known. */
  rejectionText: (error: unknown) => string;
}

/**
 * The passes of one tick: the batches whose effects failed in its first pass, before
 * the drive, which wait for the next tick rather than its second pass, and whether this pass is
 * the first, after which no batch is said to have recovered.
 */
interface TickPasses {
  setAside: Set<string>;
  first: boolean;
}

/** The effects a pass found pending for a batch, and the state it read them from. */
interface PendingRead {
  state: State;
  found: readonly unknown[];
}

export const createEffectsPass = (options: EffectsPassOptions) => {
  const {
    log,
    store,
    clock,
    effects,
    actions,
    deadlineMs,
    attemptOf,
    actionOf,
    claim,
    waiting,
    heartbeat,
    itsOwn,
    awaitsTakeover,
    issue,
    doing,
    report,
    noteFailing,
    failureLines,
    sayFailure,
    passDone,
    timing,
    rejectionText,
  } = options;

  // The waits for an evaluation issue it has said, each by its effect's key. Kept while that key is
  // due, so a pass that could not read the issue does not say the wait again.
  const evaluationWaits = new Map<string, { key: string; issue: number }>();

  /**
   * The action attempts of `batchId` that run: started, the latest of their step, not abandoned,
   * in a brewing batch.
   */
  const runningActions = (state: State, batchId: string): AttemptRef[] => {
    const batch = state.batches.get(batchId);
    if (batch?.lane.kind !== 'brewing') return [];
    return [...batch.steps.values()].flatMap((step) => {
      const latest = runningAttempt(step);
      if (latest?.phase !== 'started') return [];
      const ref = { batchId, stepId: step.id, attempt: latest.attempt };
      return actionOf(state, ref) === undefined ? [] : [ref];
    });
  };

  /** The effects of `batchId` due and not in the ledger, its actions' after the others, with their target. */
  const pending = (
    state: State,
    batchId: string,
    // Takes a source that could not be read, whose others' effects are then due.
    unread?: (error: UnreadSources) => void,
    // The only effects of a batch that waits.
    only?: DriverEffects,
  ): { key: EffectKey; target: EffectTarget }[] => {
    const source = only ?? effects;
    const read = (source: DriverEffects): readonly EffectKey[] => {
      try {
        return source.due(state, batchId);
      } catch (error) {
        if (unread === undefined || !(error instanceof UnreadSources)) throw error;
        unread(error);
        return error.readable;
      }
    };
    const due = [
      ...(source === undefined ? [] : read(source).map((key) => ({ key, target: source.target }))),
      ...(actions === undefined || only !== undefined
        ? []
        : runningActions(state, batchId).flatMap((ref) =>
            actions.due(state, ref).map((key) => ({ key, target: actions.target })),
          )),
    ];
    return due.filter(({ key }) => store.findEffect(key) === undefined);
  };

  /**
   * Ends the running action attempts of `batchId` whose effects are all in the ledger: the step
   * boundary, under the batch's lease. A driver killed after the last effect and before the end
   * leaves it to the next pass of whichever driver holds the batch.
   */
  const finishActions = (batchId: string): void => {
    if (actions === undefined) return;
    const state = log.state();
    for (const ref of runningActions(state, batchId)) {
      if (actions.due(state, ref).some((key) => store.findEffect(key) === undefined)) continue;
      if (!claim(batchId)) return;
      issue({ kind: 'finish', ...ref, ending: actions.ending(state, ref) });
    }
  };

  /**
   * Records what the effects of `batchId` call for once every one is in the ledger, under the
   * batch's lease. A driver killed before it leaves them to the next pass.
   */
  const recordAfter = (batchId: string, read?: PendingRead): void => {
    const state = log.state();
    if (effects?.recorded === undefined) return;
    // What the pass found pending in this state, unless ending its actions recorded more.
    const due = read?.state === state ? read.found : pending(state, batchId);
    if (due.length > 0) return;
    const events = effects.recorded(state, batchId);
    if (events.length === 0 || !claim(batchId)) return;
    for (const event of events) issue({ kind: 'record', event });
  };

  const ledger: Ledger = {
    find: (key) => store.findEffect(key),
    record: (key, result) => {
      const event = { type: 'effect.applied', key: effectKey.encode(key), result } as const;
      const decision = log.issue({ kind: 'record', event }, clock());
      if (decision.kind === 'refused') {
        throw new Error(`The ledger refused ${event.key}: ${decision.reason}`);
      }
    },
  };

  /** Runs `work` until `deadlineMs`, then aborts its signal and rejects, whether it stops or not. */
  const withinDeadline = async <T>(
    key: EffectKey,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(
          `The effect ${effectKey.encode(key)} took longer than its deadline of ${deadlineMs} ms`,
        );
        controller.abort(error);
        reject(error);
      }, deadlineMs);
    });
    const working = work(controller.signal);
    // What it does after the deadline is no longer awaited: never an unhandled rejection.
    working.catch(() => {});
    try {
      return await Promise.race([working, late]);
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Holds the deadline of each running action attempt of `batchId` that does not have it held as
   * `waiting` says, or gives it back.
   */
  const holdDeadlines = (batchId: string, waiting: boolean): void => {
    const state = log.state();
    for (const ref of runningActions(state, batchId)) {
      if (deadlineHeld(attemptOf(state, ref)) !== waiting && claim(batchId)) {
        issue({ kind: 'evaluation_wait', ...ref, waiting });
      }
    }
  };

  // Each effect under its batch's lease, renewed before it: two drivers never apply one at once,
  // and passes of this driver run one after another. False when an effect failed.
  const applyBatch = async (batchId: string): Promise<boolean> => {
    // The next effect due from the state as the one before it left it: an effect may change
    // what follows, as an empty push leaves no pull request to open. A key is tried once a pass.
    const tried = new Set<string>();
    // A source that could not be read: the others' effects are applied, and the pass fails at its
    // end, before anything reads "nothing pending" as all done.
    const latest: { unread?: UnreadSources; read?: PendingRead } = {};
    // A batch that waits only says so: no other effect of it, no action, deadline or record.
    const said = waiting?.waits(batchId) === true ? waiting : undefined;
    for (;;) {
      delete latest.unread;
      const state = log.state();
      const found = pending(
        state,
        batchId,
        (error) => {
          latest.unread = error;
        },
        said?.effects,
      );
      latest.read = { state, found };
      const wait = evaluationWaits.get(batchId);
      if (wait !== undefined && !found.some(({ key }) => effectKey.encode(key) === wait.key)) {
        evaluationWaits.delete(batchId);
      }
      // Read from the ledger, so a driver killed after the wait's effect gives the time back too.
      if (!found.some(({ key }) => isWaitKey(key))) holdDeadlines(batchId, false);
      const next = found.find(({ key }) => !tried.has(effectKey.encode(key)));
      if (next === undefined) break;
      const { key, target } = next;
      tried.add(effectKey.encode(key));
      heartbeat();
      if (!(said?.claim ?? claim)(batchId) || awaitsTakeover(batchId)) return true;
      doing({ kind: 'effect', key });
      try {
        await withinDeadline(key, (signal) => applyEffect(ledger, key, target, signal));
      } catch (error) {
        if (error instanceof AwaitsEvaluation) {
          holdDeadlines(batchId, true);
          const waited = effectKey.encode(key);
          if (evaluationWaits.get(batchId)?.key !== waited) {
            evaluationWaits.set(batchId, { key: waited, issue: error.issue });
            report({ kind: 'waiting_for_evaluation', batchId, issue: error.issue });
          }
        } else {
          if (error instanceof EvaluationOver) {
            evaluationWaits.delete(batchId);
            holdDeadlines(batchId, false);
          }
          noteFailing(batchId, 'effects', error, false);
          if (failureLines.failed('effect', effectKey.encode(key), rejectionText(error))) {
            report({ kind: 'effect_failed', key, error });
          }
        }
        if (latest.unread !== undefined) throw latest.unread;
        return false;
      }
    }
    if (latest.unread !== undefined) throw latest.unread;
    if (said !== undefined) return true;
    finishActions(batchId);
    recordAfter(batchId, latest.read);
    return true;
  };

  const applyPass = async (passes?: TickPasses): Promise<void> => {
    if (effects === undefined && actions === undefined) return;
    const state = log.state();
    for (const batch of state.batches.values()) {
      if (passes?.setAside.has(batch.id)) continue;
      const effectsDone = timing('effects', batch.id);
      // Whatever the pass over one batch throws is reported and left: the others go on.
      try {
        if (!(await applyBatch(batch.id))) passes?.setAside.add(batch.id);
      } catch (error) {
        passes?.setAside.add(batch.id);
        if (itsOwn(batch.id)) {
          sayFailure({ kind: 'batch_effects_failed', batchId: batch.id, error });
        }
      } finally {
        effectsDone();
      }
    }
    if (passes?.first === true) return;
    passDone('effects', itsOwn);
    failureLines.passed('effect');
  };
  let pass: Promise<unknown> = Promise.resolve();

  return {
    ledger,
    withinDeadline,
    /** Applies the effects due of the batches it holds or takes; one pass at a time. */
    apply: (passes?: TickPasses): Promise<void> => {
      const next = pass.then(() => applyPass(passes));
      pass = next.catch(() => {});
      return next;
    },
    /**
     * Whether `batchId` has no effect due. One that cannot be read has not finished, so it stays
     * held and the others are let go; the pass over its effects says why.
     */
    noneDue: (state: State, batchId: string): boolean => {
      try {
        return pending(state, batchId).length === 0;
      } catch {
        return false;
      }
    },
    /** The evaluation issue the order of `batchId` waits for, for display. */
    evaluationAwaited: (batchId: string): number | undefined => evaluationWaits.get(batchId)?.issue,
  };
};
