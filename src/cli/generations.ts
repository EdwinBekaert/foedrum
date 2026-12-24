// What a driver builds from serve's settings, once for each setup: an attempt keeps the one it
// began with, so a running step finishes with its settings while the next gets the new ones.

import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import type { ServeSetup } from './serve-config.ts';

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
