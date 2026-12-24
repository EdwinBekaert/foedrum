// Applying an external side effect through the idempotency ledger (invariant I4,
// docs/design/engine/invariants.md).

import { messageOf } from '../platform/errors.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectKey } from './event-store.ts';

/**
 * Where an effect lands (a pull request, a comment, a label on the code host). Its results are
 * checked against the effect's schema before it returns them: they come from outside the process,
 * and the ledger keeps them for good. Both calls stop what they do on the code host when `signal`
 * aborts: the driver aborts an effect at its deadline, below the batch lease.
 */
export interface EffectTarget {
  /**
   * The result of the effect with this key when the target already has it, found by its key. Only
   * what Foedrum's own identity made counts (its comments and pull requests, branches in its own
   * repositories, never a fork's): keys are predictable, and anyone who can comment could plant one.
   */
  find(key: string, signal?: AbortSignal): Promise<{ result: unknown } | undefined>;
  /** Applies the effect, carrying its key so that `find` sees it; returns its result. */
  apply(key: string, signal?: AbortSignal): Promise<unknown>;
}

/** The idempotency ledger: the `effect.applied` events of the store. */
export interface Ledger {
  find(key: EffectKey): { result: unknown } | undefined;
  /** Appends the `effect.applied` event of `key`. */
  record(key: EffectKey, result: unknown): void;
}

/** How an effect's result was had: from the ledger, found on the target, or applied now. */
export type Applied = { result: unknown; via: 'ledger' | 'found' | 'applied' };

/**
 * Applies the effect of `key` at most once: the ledger's result when it is recorded, else the
 * target's when a run before applied it and was killed before recording it, else the result of
 * applying it now. Whatever the target answered is recorded; nothing is recorded when it fails.
 * Calls for one key must not overlap: both would find nothing and apply it. `signal` goes to the
 * target; once it aborts, nothing more is asked or recorded.
 */
export const applyEffect = async (
  ledger: Ledger,
  key: EffectKey,
  target: EffectTarget,
  signal?: AbortSignal,
): Promise<Applied> => {
  const text = effectKey.encode(key);
  const recorded = ledger.find(key);
  if (recorded !== undefined) return { result: recorded.result, via: 'ledger' };
  signal?.throwIfAborted();
  const found = await target.find(text, signal);
  signal?.throwIfAborted();
  const applied: Applied =
    found === undefined
      ? { result: await target.apply(text, signal), via: 'applied' }
      : { result: found.result, via: 'found' };
  // Given up at its deadline: whether it landed is for the next pass's `find` to say.
  signal?.throwIfAborted();
  ledger.record(key, applied.result);
  return applied;
};

/**
 * A source of effects could not be read: thrown once the others were, with the keys they gave.
 * Whoever reads it as a plain throw sees "not all known", so nothing is let go or recorded; the
 * driver's pass applies `readable`, then fails at its end.
 */
export class UnreadSources extends Error {
  readonly readable: readonly EffectKey[];

  constructor(first: unknown, readable: readonly EffectKey[]) {
    super(textOf(first), { cause: first });
    this.readable = readable;
  }
}

const textOf = (error: unknown): string => {
  try {
    return messageOf(error);
  } catch {
    return 'a source of effects could not be read';
  }
};

/**
 * Applies each key on the target that gave it; the driver asks `due` before it applies a key. What a
 * target reads to apply a key, it noted while its own `due` named it, which another target's, such
 * as one built from newer settings, never did.
 */
export const keyOwners = () => {
  const owners = new Map<string, EffectTarget>();
  const ownerOf = (key: string): EffectTarget => {
    const owner = owners.get(key);
    if (owner === undefined) throw new Error(`No effect ${key} is due`);
    return owner;
  };
  const target: EffectTarget = {
    find: async (key, signal) => ownerOf(key).find(key, signal),
    apply: async (key, signal) => ownerOf(key).apply(key, signal),
  };
  const given = (by: EffectTarget, keys: readonly EffectKey[]): void => {
    for (const key of keys) owners.set(effectKey.encode(key), by);
  };
  return {
    /** `due`'s keys, noted as `by`'s: those it read before it threw of the rest too. */
    noting: (by: EffectTarget, due: () => EffectKey[]): EffectKey[] => {
      try {
        const keys = due();
        given(by, keys);
        return keys;
      } catch (error) {
        if (error instanceof UnreadSources) given(by, error.readable);
        throw error;
      }
    },
    target,
  };
};

/**
 * The effects of every source together: the keys each gives, and each key applied by the source
 * that gave it. A source that throws stops none of the others. The shortest
 * deadline of theirs holds for all, the driver's when none sets one.
 */
export const combineEffects = (
  ...sources: readonly DriverEffects[]
): DriverEffects & Required<Pick<DriverEffects, 'recorded'>> => {
  const owners = keyOwners();
  const deadlines = sources.flatMap(({ deadlineMs }) =>
    deadlineMs === undefined ? [] : [deadlineMs],
  );
  return {
    due: (state, batchId) => {
      const unread: unknown[] = [];
      const keys = sources.flatMap((source) => {
        try {
          return owners.noting(source.target, () => source.due(state, batchId));
        } catch (error) {
          unread.push(error);
          return [];
        }
      });
      if (unread.length > 0) throw new UnreadSources(unread[0], keys);
      return keys;
    },
    target: owners.target,
    recorded: (state, batchId) =>
      sources.flatMap((source) => source.recorded?.(state, batchId) ?? []),
    ...(deadlines.length === 0 ? {} : { deadlineMs: Math.min(...deadlines) }),
  };
};
