// Preloaded into the thread that runs the hook's script: a timer shorter than HOOK_DUE_BELOW_MS
// is due at once, so the script's own time limit passes without a wait, and a longer one is left
// as it is.

import { syncBuiltinESMExports } from 'node:module';
import timers from 'node:timers';
import promises from 'node:timers/promises';

const below = Number(process.env.HOOK_DUE_BELOW_MS);
const due = (ms = 1): number => (ms < below ? 0 : ms);

const later = timers.setTimeout;
const soon = (run: (...given: unknown[]) => void, ms?: number, ...given: unknown[]) =>
  later(run, due(ms), ...given);
Object.assign(globalThis, { setTimeout: soon });
Object.assign(timers, { setTimeout: soon });

const sleep = promises.setTimeout;
Object.assign(promises, {
  setTimeout: (ms?: number, value?: unknown, options?: Parameters<typeof sleep>[2]) =>
    sleep(due(ms), value, options),
});
const timeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (ms) => timeout(due(ms));
syncBuiltinESMExports();

// A thread's stdin keeps the thread alive after it is destroyed, unlike a process's pipe: its
// `end` listener is what lets go.
const { stdin } = process;
const destroy = stdin._destroy.bind(stdin);
stdin._destroy = (error, done) => {
  stdin.emit('end');
  destroy(error, done);
};
