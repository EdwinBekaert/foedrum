// What the notify tests share: a thing that waits, a runner that records each run of the command,
// and a notifier over it with a clock the test moves. No process starts.

import { createNotifier, type NotifierOptions, type Waiting } from '../../src/cli/notify.ts';
import type { ExecOptions, ExecProcess, ExecResult } from '../../src/platform/processes.ts';

/** How a run of the command ended. */
export const ran = (exitCode: number | null = 0, more: Partial<ExecResult> = {}): ExecResult => ({
  exitCode,
  stdout: '',
  stderr: '',
  output: '',
  ...more,
});

/** A thing that waits, about issue `n` of the repository `web`. */
export const waiting = (n: number, fields: Partial<Waiting> = {}): Waiting => ({
  key: `key-${n}`,
  kind: 'stop',
  name: `web#${n}`,
  url: `https://github.com/acme/web/issues/${n}`,
  ...fields,
});

/** A runner that records each run, and its standard input in `sent`, and ends as `answer` says. */
export const recordingRunner = (answer: () => Promise<ExecResult> = async () => ran()) => {
  const runs: { file: string; args: readonly string[]; options: ExecOptions }[] = [];
  const sent: string[] = [];
  const exec: ExecProcess = (file, args, options) => {
    runs.push({ file, args, options });
    sent.push(options.stdin ?? '');
    return answer();
  };
  return { runs, sent, exec };
};

/** A notifier over a recording runner whose command ends with `exitCode`. */
export const notifying = (options: Partial<NotifierOptions> = {}, exitCode = 0) => {
  let now = Date.parse('2026-10-17T12:00:00.000Z');
  const lines: string[] = [];
  const { sent, exec } = recordingRunner(async () => ran(exitCode));
  const notifier = createNotifier({
    command: 'send',
    cwd: '/work/brewery',
    exec,
    clock: () => new Date(now),
    zone: 'UTC',
    say: (line) => lines.push(line),
    ...options,
  });
  return {
    notifier,
    sent,
    lines,
    /** Moves the clock to `instant` and passes. */
    passAt: (instant: string): void => {
      now = Date.parse(instant);
      notifier.pass();
    },
    /** Moves the clock on by `seconds` and passes, dropping what `still` says no longer waits. */
    passAfter: (seconds: number, still?: (each: Waiting) => boolean): readonly Waiting[] => {
      now += seconds * 1000;
      return notifier.pass(still);
    },
    at: (instant: string): void => {
      now = Date.parse(instant);
    },
  };
};
