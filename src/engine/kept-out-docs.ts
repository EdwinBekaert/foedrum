// Keeps the out doc text an attempt's runner read in the store as the attempt ends, before the
// driver records its step.finished, so the next flush puts both on the state branch.

import type { AttemptRef } from './attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from './brewer-runner.ts';
import type { EventStore } from './event-store.ts';
import { handoverOf, missingOf } from './handover.ts';

export interface KeepOutDocsOptions {
  runner: BrewerRunner;
  store: Pick<EventStore, 'withTransaction'>;
  /** Told when an out doc could not be kept; the attempt's end goes on without it. */
  report?: (error: unknown, ref: AttemptRef) => void;
  /**
   * Whether the store is closed: an attempt that ends then is let go without its out doc kept and
   * without a report, since a stopped attempt's end is not recorded.
   */
  closed?: () => boolean;
}

/**
 * `runner`, whose attempts' ends that read an out doc say so (`wroteOutDoc`), which `keepOutDocs`
 * leaves on the end when it takes the text off: the driver records it on the step.finished, so a
 * failed step's line in the status comment links the out doc only when there is one.
 */
export function markOutDocs(runner: BrewerRunner): BrewerRunner {
  return {
    start: (attempt) => {
      const running = runner.start(attempt);
      const ended = running.ended.then((end) =>
        end.outDoc === undefined ? end : { ...end, wroteOutDoc: true as const },
      );
      return { ended, stop: () => running.stop() };
    },
    progress: (ref) => runner.progress(ref),
  };
}

/**
 * `runner`, whose attempts' out docs are kept in their own transaction before their ends settle:
 * the driver records the step.finished after it, so a flush that has the event has the doc too.
 * The end goes on without the text, which no notice or command should carry, with what the text
 * handed over and reported missing, each read for a secret, which only this can still read.
 */
export function keepOutDocs({
  runner,
  store,
  report = () => {},
  closed = () => false,
}: KeepOutDocsOptions): BrewerRunner {
  const keep = ({ outDoc, ...end }: AttemptEnd, ref: AttemptRef): AttemptEnd => {
    if (outDoc === undefined || closed()) return end;
    const handover = handoverOf(outDoc, ref.stepId);
    const missing = missingOf(outDoc, ref.stepId);
    try {
      store.withTransaction((tx) => tx.keepOutDoc({ ...ref, text: outDoc }));
    } catch (error) {
      // A doc the store cannot take must not cost the attempt its outcome.
      report(error, ref);
    }
    return {
      ...end,
      ...(handover.length === 0 ? {} : { handover }),
      ...(missing.length === 0 ? {} : { missing }),
    };
  };
  return {
    start: (attempt) => {
      const running = runner.start(attempt);
      const ended = running.ended.then((end) => keep(end, attempt.ref));
      return { ended, stop: () => running.stop() };
    },
    progress: (ref) => runner.progress(ref),
  };
}
