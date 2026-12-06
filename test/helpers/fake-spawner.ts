// A fake spawner and a started program for the tests of the process runner, a launch and a
// foreground run: no program starts (ADR 0021, #1419).

import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildHandle, Spawner, Timers } from '../../src/platform/processes.ts';
import { cuedTimers } from './load.ts';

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

/**
 * Cued timers (`fire` runs what is set, and throws when nothing is) that also record the delay of
 * each timer set, so a test can say what a deadline was set for.
 */
export const recordedTimers = (): Timers & { fire: () => void; delays: number[] } => {
  const cued = cuedTimers();
  const delays: number[] = [];
  return {
    set: (callback, ms) => {
      delays.push(ms);
      return cued.set(callback, ms);
    },
    clear: cued.clear,
    fire: cued.fire,
    delays,
  };
};
