// A fake spawner and a started program for the tests of the process runner, a launch and a
// foreground run: no program starts.

import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildHandle, Spawner, Timers } from '../../src/platform/processes.ts';

/**
 * A started program that does what the test tells it to. A launch or a foreground program ends with
 * `exit`; a program the runner reads ends with `close`, after its output streams. 'none' is a
 * program that did not start, which has no pid.
 */
export class FakeExitChild extends EventEmitter implements ChildHandle {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid: number | undefined;
  constructor(pid: number | 'none' = 4242) {
    super();
    this.pid = pid === 'none' ? undefined : pid;
  }
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.emit('exit', code, signal);
  }
  close(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.stdout.end();
    this.stderr.end();
    this.emit('close', code, signal);
  }
}

export type Started = Parameters<Spawner['spawn']>[2] & { file: string; args: string[] };

/** A spawner that hands out `child`, or throws it when it is an error; it records what it was given. */
export const fakeSpawner = (child: FakeExitChild | Error = new FakeExitChild()) => {
  const spawned: Started[] = [];
  const killed: number[] = [];
  const spawner: Spawner = {
    spawn: (file, args, options) => {
      spawned.push({ file, args, ...options });
      if (child instanceof Error) throw child;
      return child;
    },
    killTree: (pid) => {
      killed.push(pid);
    },
  };
  return { spawned, killed, spawner };
};

export interface RecordedTimers extends Timers {
  /** Runs every timer that is set, and throws when none is. */
  fire: () => void;
  /** Runs only the timers set for exactly `ms`, and throws when none is. */
  fireDelay: (ms: number) => void;
  /** Runs the timers not set for `ms` (a deadline beside a settle time), and throws when none is. */
  fireOtherThan: (ms: number) => void;
  /** Whether a timer set for `ms` is still waiting. */
  waiting: (ms: number) => boolean;
  /** The delay of each timer set, in order. */
  delays: number[];
}

/**
 * Cued timers that record the delay of each timer set, so a test can say what a deadline was set
 * for and run one timer without the others.
 */
export const recordedTimers = (): RecordedTimers => {
  const pending = new Map<object, { callback: () => void; ms: number }>();
  const delays: number[] = [];
  const run = (pick: (ms: number) => boolean): void => {
    const due = [...pending].filter(([, timer]) => pick(timer.ms));
    if (due.length === 0) throw new Error('no timer to fire');
    for (const [handle, timer] of due) {
      // A timer an earlier callback cleared does not run.
      if (!pending.delete(handle)) continue;
      timer.callback();
    }
  };
  return {
    set: (callback, ms) => {
      delays.push(ms);
      const handle = {};
      pending.set(handle, { callback, ms });
      return handle;
    },
    clear: (handle) => {
      pending.delete(handle as object);
    },
    fire: () => run(() => true),
    fireDelay: (ms) => run((delay) => delay === ms),
    fireOtherThan: (ms) => run((delay) => delay !== ms),
    waiting: (ms) => [...pending.values()].some((timer) => timer.ms === ms),
    delays,
  };
};
