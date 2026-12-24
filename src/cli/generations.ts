// What a driver builds from serve's settings, once for each setup: an attempt keeps the one it
// began with, so a running step finishes with its settings while the next gets the new ones.

import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import { effectKey } from '../engine/effect-key.ts';
import { type EffectTarget, UnreadSources } from '../engine/effects.ts';
import type { EffectKey } from '../engine/event-store.ts';
import type { ServeSetup } from './serve-config.ts';

/**
 * Applies each key on the target that gave it: what a target reads to apply a key, it noted while
 * its own `due` named it, which a newer setup's never did.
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

export const generations = <T>(
  setup: () => ServeSetup,
  build: (setup: ServeSetup) => T,
  /** Whether the log shows `ref` over, so what it began with can be let go. */
  over: (ref: AttemptRef) => boolean,
) => {
  let latest: { setup: ServeSetup; made: T } | undefined;
  const begun = new Map<string, { ref: AttemptRef; made: T }>();
  const current = (): T => {
    const now = setup();
    if (latest?.setup !== now) {
      for (const [key, { ref }] of begun) if (over(ref)) begun.delete(key);
      latest = { setup: now, made: build(now) };
    }
    return latest.made;
  };
  const of = (ref: AttemptRef): T => begun.get(attemptKey.encode(ref))?.made ?? current();
  return {
    current,
    of,
    /** What `ref` began with, which from now on it keeps. */
    begin: (ref: AttemptRef): T => {
      const made = of(ref);
      begun.set(attemptKey.encode(ref), { ref, made });
      return made;
    },
  };
};
