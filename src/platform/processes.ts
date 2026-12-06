// Starting, checking and killing processes, which differs between operating systems
// (architecture §13). The one process runner of Foedrum and its scripts lives here, with the
// foreground start of a program a person drives (ADR 0126) and the launch of a new terminal
// window, which returns without waiting for the window (`launchProcess`, ADR 0222).

import { execFile, type SpawnOptions, spawn } from 'node:child_process';
import { join, win32 } from 'node:path';
import type { Duplex, Readable, Writable } from 'node:stream';
import { errorCode, messageOf } from './errors.ts';
import { environmentVariable, resolveExecutable } from './executables.ts';
import {
  JOB_OBJECT_FAILED,
  type JobObjectSpawn,
  jobObjectCommand,
  jobObjectRefusal,
} from './job-object.ts';
import { windowsCommandLine } from './shell.ts';

export type Kill = (pid: number, signal: 0) => void;

export interface KillTreeOptions {
  platform?: NodeJS.Platform;
  /** Sends a signal to a process, or to a process group when `pid` is negative. */
  signal?: (pid: number, signal: NodeJS.Signals) => void;
  /** Runs `taskkill /PID <pid> /T /F` (Windows). */
  taskkill?: (pid: number) => void;
  /** The clock for the grace period between SIGTERM and SIGKILL (POSIX). */
  timers?: Timers;
}

/** Spawn options a process needs so that killProcessTree can end its whole tree. */
export const killableSpawnOptions = (
  platform: NodeJS.Platform = process.platform,
): { detached: boolean } => ({
  // Its own process group outside Windows; taskkill finds the tree on Windows.
  detached: platform !== 'win32',
});

/**
 * What the runner passes to `spawn`: a program and its arguments, or a command line for the shell
 * at the path `shell` names; and the environment to start it in.
 */
export interface SpawnCommand {
  file: string;
  args: string[];
  shell: string | false;
  env: NodeJS.ProcessEnv;
}

/** Whether a file is a .cmd or .bat file, which Windows runs through cmd.exe (ADR 0031). */
const isBatchFile = (file: string): boolean => /\.(?:cmd|bat)$/i.test(file);

/**
 * How to start a file. On Windows a `.cmd` or `.bat` file (npm.cmd, npm's claude.cmd) cannot
 * start without cmd.exe, so it becomes a command line for the shell, every part checked and quoted
 * (windowsCommandLine; throws on a part cmd.exe could read as syntax). cmd.exe is named by its full
 * path, never through ComSpec or a lookup, and runs with NoDefaultCurrentDirectoryInExePath set,
 * so the bare `node` in npm's shims is never one planted in the working directory (#12). Anything
 * else starts directly, without a shell.
 */
export const spawnCommand = (
  file: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): SpawnCommand =>
  platform === 'win32' && isBatchFile(file)
    ? throughCmd(windowsCommandLine(file, args), env)
    : { file, args: [...args], shell: false, env };

/** A command line for cmd.exe, by its full path and without the working directory's programs. */
const throughCmd = (line: string, env: NodeJS.ProcessEnv): SpawnCommand => ({
  file: line,
  args: [],
  shell: win32.join(
    environmentVariable(env, 'SYSTEMROOT', 'win32') ?? 'C:\\Windows',
    'System32',
    'cmd.exe',
  ),
  env: { ...env, NoDefaultCurrentDirectoryInExePath: '1' },
});

/**
 * How to start a command line through the platform shell (architecture §13): a check's command,
 * from foedrum.jsonc or a Brewery's recipe (ADR 0069). `/bin/sh -c` outside Windows; on Windows
 * cmd.exe by its full path with `/d /s /c`, and NoDefaultCurrentDirectoryInExePath set, so a bare
 * name is never a file in the working directory. Throws on a line break.
 */
export const shellCommand = (
  line: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): SpawnCommand => {
  if (/[\r\n]/.test(line)) {
    throw new Error(`the command ${JSON.stringify(line)} must be one line`);
  }
  return platform === 'win32'
    ? throughCmd(line, env)
    : { file: line, args: [], shell: '/bin/sh', env };
};

/**
 * How to start a command below normal priority outside Windows (ADR 0413): through `nice -n 10`
 * at the path `nice`, so the program, and a shell's line, start niced, with no moment at normal.
 */
export const belowNormalCommand = (
  { file, args, shell, env }: SpawnCommand,
  nice: string,
): SpawnCommand => ({
  file: nice,
  args: ['-n', '10', ...(shell === false ? [file, ...args] : [shell, '-c', file])],
  shell: false,
  env,
});

// Between SIGTERM and SIGKILL: long enough for a script such as npm run check to kill its own
// children's groups on SIGTERM, short enough that a stop still feels immediate.
const GRACE_MS = 2500;

// taskkill by its full path: a bare name would be looked up through PATH.
const taskkillPath = (): string =>
  join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');

/**
 * Kills a process and every process it started. On Windows through taskkill; elsewhere the
 * process must lead its own process group (spawned with `detached: true`). That group is asked
 * to stop with SIGTERM, so a process in it can end the groups of its own children, and killed
 * with SIGKILL after a grace period.
 */
export const killProcessTree = (pid: number, options: KillTreeOptions = {}): void => {
  const {
    platform = process.platform,
    signal = (target, name) => process.kill(target, name),
    taskkill = (target) => {
      const args = ['/PID', String(target), '/T', '/F'];
      execFile(taskkillPath(), args, { windowsHide: true }, () => {});
    },
    timers = realTimers,
  } = options;
  if (platform === 'win32') {
    taskkill(pid);
    return;
  }
  // The group first; a process that leads no group gets the signal on its own. Gone is fine.
  const tryKill = (target: number, name: NodeJS.Signals): boolean => {
    try {
      signal(target, name);
      return true;
    } catch {
      return false;
    }
  };
  const target = [-pid, pid].find((candidate) => tryKill(candidate, 'SIGTERM'));
  if (target === undefined) return;
  // SIGKILL only where the SIGTERM went: once that is gone, the pid may belong to another
  // process by now.
  timers.set(() => tryKill(target, 'SIGKILL'), GRACE_MS);
};

// Signal 0 checks that a process exists without touching it. EPERM means it exists but
// belongs to another user, so it counts as alive.
export const isPidAlive = (pid: number, kill: Kill = process.kill): boolean => {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
};

/**
 * How the runner ended a process it killed: its deadline passed, its signal aborted, or it wrote
 * more than its output limit.
 */
export type Killed = 'timed-out' | 'stopped' | 'too-much-output';

/** The output limit when the caller gives none (ADR 0035). */
export const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export interface ExecOptions {
  cwd: string;
  /** The process's environment; default this process's. */
  env?: NodeJS.ProcessEnv | undefined;
  /** Kills the process and every process it started after this long. */
  timeoutMs?: number | undefined;
  /** Kills the process and every process it started when it aborts. */
  signal?: AbortSignal | undefined;
  /**
   * Kills the process and every process it started when stdout and stderr together pass this
   * many bytes; default DEFAULT_MAX_OUTPUT_BYTES.
   */
  maxOutputBytes?: number | undefined;
  /**
   * On Windows, starts the process inside a kill-on-close Job Object, so a kill also ends the
   * processes whose parent has already exited (ADR 0039). Costs about 0.4 s per call; a process
   * that cannot be held in a job does not start. Ignored elsewhere, where the runner kills the
   * process group.
   */
  jobObject?: boolean | undefined;
  /**
   * Starts the process below normal priority, which every process it starts inherits (ADR 0413):
   * through `nice -n 10` outside Windows; on Windows only inside a Job Object (`jobObject`), whose
   * helper creates the program below normal, and without one it does nothing.
   */
  belowNormal?: boolean | undefined;
  /**
   * Runs `file` as a command line through the platform shell (`shellCommand`), without looking it
   * up; `args` must be empty.
   */
  shell?: boolean | undefined;
  /** Written to the program's stdin, which is then closed; without it, stdin is empty. */
  stdin?: string | undefined;
  /**
   * Pipes the program gets beyond stdin, stdout and stderr, as file descriptors 3, 4, … in order,
   * each handed to `onPipes` as a stream once it has started: bwrap's `--info-fd` and
   * `--block-fd`, for instance (ADR 0218). Not with `shell`, nor in a Job Object on Windows.
   */
  pipes?: ExtraPipes | undefined;
}

/** Extra pipes a program gets (`ExecOptions.pipes`). */
export interface ExtraPipes {
  count: number;
  onPipes: (pipes: readonly Duplex[]) => void;
}

export interface ExecResult {
  /** The exit code; `null` when the process could not start or was killed. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** stdout and stderr together, in the order they came. */
  output: string;
  /** Set when the runner killed the process and every process it started. */
  killed?: Killed;
  /** The signal that ended the process when the runner did not send it: a crash, the OOM killer. */
  signal?: string;
}

export type ExecProcess = (
  file: string,
  args: readonly string[],
  options: ExecOptions,
) => Promise<ExecResult>;

/** The part of a started process the runner uses; a fake one in unit tests (ADR 0021). */
export interface ChildHandle {
  readonly pid?: number | undefined;
  /** Set when the runner asked for a pipe to the program's stdin. */
  readonly stdin?: Writable | null | undefined;
  readonly stdout: Readable;
  readonly stderr: Readable;
  /** The program's file descriptors as streams: the extra pipes from index 3 (ADR 0218). */
  readonly stdio?: readonly unknown[];
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  on(
    event: 'close',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
}

/** The clock for deadlines; unit tests pass a fake one. */
export interface Timers {
  set: (callback: () => void, ms: number) => unknown;
  clear: (timer: unknown) => void;
}

export const realTimers: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (timer) => clearTimeout(timer as NodeJS.Timeout),
};

export interface Spawner {
  /** Starts a program without a shell; may throw when it cannot. */
  spawn: (
    file: string,
    args: string[],
    options: {
      cwd: string;
      env: NodeJS.ProcessEnv;
      jobObject?: boolean;
      /** Below normal priority (ExecOptions.belowNormal). */
      belowNormal?: boolean;
      stdin?: boolean;
      /** How many extra pipes the program gets, as file descriptors 3 and up (ADR 0218). */
      pipes?: number;
      /** `file` is a command line for the platform shell. */
      shell?: boolean;
      /** What the program's stdio is: ignored (a launch) or this process's own (the foreground). */
      stdio?: 'ignore' | 'inherit';
      /** Out of this process's group, and on Windows out of the kill-on-close job (ADR 0222). */
      detached?: boolean;
    },
  ) => ChildHandle;
  killTree: (pid: number) => void;
  /** Whether `spawn` holds a process in a Job Object when asked to (the real one on Windows). */
  jobObjects?: boolean;
  /**
   * The file a command name runs, or undefined when there is none. The runner spawns what this
   * returns; without it, the name as given.
   */
  resolve?: (file: string, env: NodeJS.ProcessEnv) => string | undefined;
}

// What a process wrote, then the reason it failed.
const withReason = (text: string, error: unknown): string => {
  const message = messageOf(error);
  return text === '' || text.endsWith('\n') ? `${text}${message}` : `${text}\n${message}`;
};

/**
 * A runner that starts programs through the given spawner and collects their output. At the
 * deadline, when the signal aborts, or when the output passes its limit, it kills the whole tree
 * and answers at once, without waiting for output pipes that a surviving grandchild may hold open.
 */
export const execProcessWith =
  (
    { spawn, killTree, resolve, jobObjects = false }: Spawner,
    timers: Timers = realTimers,
  ): ExecProcess =>
  (
    file,
    args,
    {
      cwd,
      env = process.env,
      timeoutMs,
      signal,
      maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
      jobObject = false,
      belowNormal = false,
      shell = false,
      stdin,
      pipes,
    },
  ) =>
    new Promise((done) => {
      let stdout = '';
      let stderr = '';
      let output = '';
      let outputBytes = 0;
      const ended = (exitCode: number | null, killed?: Killed): ExecResult =>
        killed === undefined
          ? { exitCode, stdout, stderr, output }
          : { exitCode, stdout, stderr, output, killed };
      const failed = (error: unknown): ExecResult => ({
        exitCode: null,
        stdout,
        stderr: withReason(stderr, error),
        output: withReason(output, error),
      });
      if (signal?.aborted) {
        done(ended(null, 'stopped'));
        return;
      }
      if (shell && args.length > 0) {
        done(failed(`${file}: a command line for the shell takes no arguments`));
        return;
      }
      // The shell and the Job Object's helper hand their program the standard three only.
      if (pipes !== undefined && (shell || (jobObject && jobObjects))) {
        done(failed(`${file}: extra pipes cannot go through a shell or a Job Object`));
        return;
      }
      // The shell finds the programs of a command line itself.
      const program = shell || resolve === undefined ? file : resolve(file, env);
      if (program === undefined) {
        done(failed(`${file}: not found on PATH (ENOENT)`));
        return;
      }
      // A .cmd or .bat file runs through cmd.exe on Windows: the same refusal, on every platform,
      // since no program the pipes are for has such a name.
      if (pipes !== undefined && isBatchFile(program)) {
        done(failed(`${file}: extra pipes cannot go through a shell or a Job Object`));
        return;
      }
      let child: ChildHandle;
      try {
        child = spawn(program, [...args], {
          cwd,
          env,
          jobObject,
          ...(belowNormal ? { belowNormal } : {}),
          ...(shell ? { shell } : {}),
          ...(stdin === undefined ? {} : { stdin: true }),
          ...(pipes === undefined ? {} : { pipes: pipes.count }),
        });
      } catch (error) {
        done(failed(error));
        return;
      }
      const extra = (child.stdio ?? []).slice(3, 3 + (pipes?.count ?? 0)) as Duplex[];
      let finished = false;
      const finish = (result: ExecResult): void => {
        if (finished) return;
        finished = true;
        if (timer !== undefined) timers.clear(timer);
        signal?.removeEventListener('abort', stop);
        done(result);
      };
      const tearDown = (): void => {
        if (child.pid !== undefined) killTree(child.pid);
        child.stdout.destroy();
        child.stderr.destroy();
        for (const pipe of extra) pipe.destroy();
      };
      const kill = (killed: Killed): void => {
        if (finished) return;
        tearDown();
        finish(ended(null, killed));
      };
      const stop = (): void => kill('stopped');
      const timer =
        timeoutMs === undefined ? undefined : timers.set(() => kill('timed-out'), timeoutMs);
      signal?.addEventListener('abort', stop, { once: true });
      // Whether the chunk fits within the limit; the one that passes it is dropped (ADR 0035).
      const fits = (chunk: string): boolean => {
        outputBytes += Buffer.byteLength(chunk);
        if (outputBytes <= maxOutputBytes) return true;
        kill('too-much-output');
        return false;
      };
      // Decode as a stream, so a multi-byte character split across chunks stays intact.
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        if (!fits(chunk)) return;
        stdout += chunk;
        output += chunk;
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        if (!fits(chunk)) return;
        stderr += chunk;
        output += chunk;
      });
      child.on('error', (error) => finish(failed(error)));
      // A program that exits before reading its input makes the write fail (EPIPE); how it ended
      // says more than that. Without a pipe it would run without its input (#128).
      if (stdin !== undefined) {
        if (!child.stdin) {
          if (child.pid !== undefined) killTree(child.pid);
          child.stdout.destroy();
          child.stderr.destroy();
          finish(failed(`${file}: no pipe to its stdin`));
          return;
        }
        child.stdin.on('error', () => {});
        child.stdin.end(stdin);
      }
      if (pipes !== undefined) {
        if (extra.length < pipes.count) {
          tearDown();
          finish(failed(`${file}: no pipe ${3 + extra.length}`));
          return;
        }
        // A program that ends before it reads or writes them makes them fail (EPIPE, ECONNRESET);
        // how it ended says more.
        for (const pipe of extra) pipe.on('error', () => {});
        pipes.onPipes(extra);
      }
      child.on('close', (code, endedBy) => {
        // Fail closed: a program the helper could not hold in a job did not start (ADR 0039).
        const refused =
          jobObject && jobObjects ? jobObjectRefusal(code, stdout, stderr) : undefined;
        if (refused === undefined) {
          finish(endedBy === null ? ended(code) : { ...ended(code), signal: endedBy });
          return;
        }
        const reason = `${program}: cannot run in a Job Object: ${refused}`;
        finish({ exitCode: null, stdout: '', stderr: reason, output: reason });
      });
    });

/** How the runner ended a process it streams: as execProcess, or at a line past its limit. */
export type StreamKilled = Killed | 'line-too-long';

export interface StreamOptions {
  cwd: string;
  /** The process's environment; default this process's. */
  env?: NodeJS.ProcessEnv | undefined;
  /** Kills the process and every process it started after this long. */
  timeoutMs?: number | undefined;
  /** Kills the process and every process it started when it aborts. */
  signal?: AbortSignal | undefined;
  /**
   * As ExecOptions.jobObject (ADR 0039), but required on Windows: without it nothing starts and
   * the answer is "not started" (ADR 0047). Ignored elsewhere.
   */
  jobObject?: boolean | undefined;
  /** Written to the program's stdin, which is then closed; without it, stdin is empty. */
  stdin?: string | undefined;
  /** Each line of stdout as it comes, without its line ending (LF or CRLF). */
  onLine: (line: string) => void;
  /** Kills the process and every process it started when one line of stdout passes this. */
  maxLineBytes: number;
  /**
   * Kills the process and every process it started when stderr passes this many bytes; default
   * DEFAULT_MAX_OUTPUT_BYTES.
   */
  maxStderrBytes?: number | undefined;
}

export interface StreamResult {
  /** The exit code; `null` when the process could not start or was killed. */
  exitCode: number | null;
  /** What the process wrote to stderr, then why it failed when it could not start. */
  stderr: string;
  /** Set when the runner killed the process and every process it started. */
  killed?: StreamKilled;
  /** The signal that ended the process when the runner did not: a crash, the OOM killer. */
  signal?: string;
}

export type StreamProcess = (
  file: string,
  args: readonly string[],
  options: StreamOptions,
) => Promise<StreamResult>;

/**
 * A runner that hands a program's stdout to the caller line by line and keeps none of it, so a
 * long stream has no total limit, only one per line (ADR 0046).
 */
export const streamProcessWith =
  (
    { spawn, killTree, resolve, jobObjects = false }: Spawner,
    timers: Timers = realTimers,
  ): StreamProcess =>
  (
    file,
    args,
    {
      cwd,
      env = process.env,
      timeoutMs,
      signal,
      jobObject = false,
      stdin,
      onLine,
      maxLineBytes,
      maxStderrBytes = DEFAULT_MAX_OUTPUT_BYTES,
    },
  ) =>
    new Promise((done) => {
      let stderr = '';
      let stderrBytes = 0;
      const failed = (error: unknown): StreamResult => ({
        exitCode: null,
        stderr: withReason(stderr, error),
      });
      if (signal?.aborted) {
        done({ exitCode: null, stderr, killed: 'stopped' });
        return;
      }
      // Between the direct child's exit and the close of its pipes, a kill would use an exited
      // pid, which taskkill /T cannot follow to the grandchildren (#128).
      if (jobObjects && !jobObject) {
        done(failed(`${file}: streamProcess runs a program only in a Job Object here (ADR 0039)`));
        return;
      }
      const program = resolve === undefined ? file : resolve(file, env);
      if (program === undefined) {
        done(failed(`${file}: not found on PATH (ENOENT)`));
        return;
      }
      let child: ChildHandle;
      try {
        child = spawn(program, [...args], { cwd, env, jobObject, stdin: stdin !== undefined });
      } catch (error) {
        done(failed(error));
        return;
      }
      let finished = false;
      const finish = (result: StreamResult): void => {
        if (finished) return;
        finished = true;
        if (timer !== undefined) timers.clear(timer);
        signal?.removeEventListener('abort', stop);
        done(result);
      };
      // Once the process has closed its pid may belong to another process: nothing is killed then.
      let closed = false;
      const end = (result: StreamResult): void => {
        if (finished) return;
        if (!closed && child.pid !== undefined) killTree(child.pid);
        child.stdout.destroy();
        child.stderr.destroy();
        finish(result);
      };
      const kill = (killed: StreamKilled): void => end({ exitCode: null, stderr, killed });
      // The caller reads untrusted lines; what it throws ends the stream as a failure, instead of
      // escaping the listener and leaving the tree running.
      const hand = (line: string): void => {
        try {
          onLine(line);
        } catch (error) {
          end(failed(error));
        }
      };
      const stop = (): void => kill('stopped');
      const timer =
        timeoutMs === undefined ? undefined : timers.set(() => kill('timed-out'), timeoutMs);
      signal?.addEventListener('abort', stop, { once: true });
      // A program that exits before reading its input makes the write fail (EPIPE); how it ended
      // says more than that. Without a pipe it would run without its input (#128).
      if (stdin !== undefined) {
        if (!child.stdin) {
          end(failed(`${file}: no pipe to its stdin`));
          return;
        }
        child.stdin.on('error', () => {});
        child.stdin.end(stdin);
      }
      // The helper's refusal comes alone, first, before the program exists (ADR 0039): a first
      // line that looks like it waits until the process ends or writes more.
      let mayBeRefusal = jobObject && jobObjects;
      let held: string | undefined;
      const deliver = (line: string): void => {
        if (mayBeRefusal) {
          mayBeRefusal = false;
          if (jobObjectRefusal(JOB_OBJECT_FAILED, line, '') !== undefined) {
            held = line;
            return;
          }
        }
        if (held !== undefined) {
          const first = held;
          held = undefined;
          hand(first);
          if (finished) return;
        }
        hand(line);
      };
      // The line being read, and its bytes. A CR may still come before its LF, which the limit
      // does not count.
      let pending = '';
      let pendingBytes = 0;
      const endLine = (text: string, bytes: number): void => {
        const line = text.endsWith('\r') ? text.slice(0, -1) : text;
        if (bytes - (text.length - line.length) > maxLineBytes) kill('line-too-long');
        else deliver(line);
      };
      // Decode as a stream, so a multi-byte character split across chunks stays intact.
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        let start = 0;
        while (!finished) {
          const end = chunk.indexOf('\n', start);
          const piece = end === -1 ? chunk.slice(start) : chunk.slice(start, end);
          pending += piece;
          pendingBytes += Buffer.byteLength(piece);
          if (end === -1) {
            if (pendingBytes > maxLineBytes + 1) kill('line-too-long');
            return;
          }
          const [text, bytes] = [pending, pendingBytes];
          pending = '';
          pendingBytes = 0;
          endLine(text, bytes);
          start = end + 1;
        }
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderrBytes += Buffer.byteLength(chunk);
        if (stderrBytes > maxStderrBytes) kill('too-much-output');
        else stderr += chunk;
      });
      child.on('error', (error) => finish(failed(error)));
      child.on('close', (code, signal) => {
        closed = true;
        // A process the runner killed or stopped may close with a line it had only begun.
        if (!finished && pendingBytes > 0) endLine(pending, pendingBytes);
        if (finished) return;
        // Fail closed: a program the helper could not hold in a job did not start (ADR 0039).
        const refused = held === undefined ? undefined : jobObjectRefusal(code, held, stderr);
        if (refused !== undefined) {
          finish({ exitCode: null, stderr: `${program}: cannot run in a Job Object: ${refused}` });
          return;
        }
        if (held !== undefined) hand(held);
        if (finished) return;
        // Ended by a signal the runner did not send: a crash, or the OOM killer.
        finish({ exitCode: code, stderr, ...(signal === null ? {} : { signal }) });
      });
    });

// Job Objects are Windows's; elsewhere the runner kills the process group.
const jobObjectsHere = process.platform === 'win32';

/**
 * The command through nice, found by `findNice` in the command's environment (ADR 0413): on PATH,
 * as bwrap is. A run that cannot have it does not start.
 */
export const nicedCommand = (
  command: SpawnCommand,
  findNice: (env: NodeJS.ProcessEnv) => string | undefined,
): SpawnCommand => {
  const nice = findNice(command.env);
  if (nice === undefined) throw new Error('nice: not found on PATH (ENOENT)');
  return belowNormalCommand(command, nice);
};

/**
 * What the real spawner starts for a command on `platform`: on Windows inside a Job Object when
 * asked, through its helper, which also creates the program below normal; elsewhere through nice
 * when below normal is asked (ADR 0413).
 */
export const startCommand = (
  command: SpawnCommand,
  {
    cwd,
    jobObject = false,
    belowNormal = false,
  }: { cwd: string; jobObject?: boolean | undefined; belowNormal?: boolean | undefined },
  platform: NodeJS.Platform,
  findNice: (env: NodeJS.ProcessEnv) => string | undefined,
): JobObjectSpawn => {
  const jobObjects = platform === 'win32';
  if (jobObjects && jobObject) return jobObjectCommand(command, cwd, { belowNormal });
  // On Windows only the Job Object's helper starts a program below normal (ADR 0413).
  return { ...(belowNormal && !jobObjects ? nicedCommand(command, findNice) : command), cwd };
};

/**
 * The options the real spawner gives node's `spawn` for a started command on `platform`: its
 * folder, environment and shell; the stdio asked for, or pipes (stdin only when asked, `pipes`
 * more after the first three); `detached` as asked, else as `killableSpawnOptions` says; and the
 * window hidden only for a program whose stdio is ours to pipe, never for a launch or the foreground.
 */
export const nodeSpawnOptions = (
  start: JobObjectSpawn,
  asked: Pick<Parameters<Spawner['spawn']>[2], 'stdin' | 'pipes' | 'stdio' | 'detached'>,
  platform: NodeJS.Platform,
): SpawnOptions => {
  const { stdin = false, pipes = 0 } = asked;
  const extra = Array.from({ length: pipes }, () => 'pipe' as const);
  return {
    cwd: start.cwd,
    env: start.env,
    shell: start.shell,
    windowsHide: asked.stdio === undefined,
    detached: asked.detached ?? killableSpawnOptions(platform).detached,
    stdio: asked.stdio ?? [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe', ...extra],
  };
};

/** The real spawner. Unit tests use a fake one instead (ADR 0021). */
export const processSpawner: Spawner = {
  spawn: (file, args, asked) => {
    const { env, shell = false } = asked;
    const command = shell
      ? shellCommand(file, process.platform, env)
      : spawnCommand(file, args, process.platform, env);
    const start = startCommand(command, asked, process.platform, (found) =>
      resolveExecutable('nice', { env: found }),
    );
    const child = spawn(start.file, start.args, nodeSpawnOptions(start, asked, process.platform));
    // Pipes, so never null; a launch or the foreground has none, and never reads them.
    return child as typeof child & { stdout: Readable; stderr: Readable };
  },
  killTree: killProcessTree,
  jobObjects: jobObjectsHere,
  // Never the working directory or a relative PATH folder, where a repository could plant its
  // own git.exe (#12).
  resolve: (file, env) => resolveExecutable(file, { env }),
};

/** The real runner. Unit tests use execProcessWith with a fake spawner instead (ADR 0021). */
export const execProcess: ExecProcess = execProcessWith(processSpawner);

/** The real line-by-line runner. Unit tests use streamProcessWith with a fake spawner. */
export const streamProcess: StreamProcess = streamProcessWith(processSpawner);

// The narrower runner the scripts' shells inject (ADR 0021): the exit code and the output
// together. Unit tests pass a fake one.
export interface ProcessOutcome {
  /** The exit code; `null` when the process could not start or was killed. */
  exitCode: number | null;
  output: string;
  killed?: Killed;
}

export type RunOptions = Pick<ExecOptions, 'timeoutMs' | 'signal' | 'maxOutputBytes' | 'jobObject'>;

export type RunProcess = (
  file: string,
  args: string[],
  cwd: string,
  options?: RunOptions,
) => Promise<ProcessOutcome>;

export const runProcessThrough =
  (exec: ExecProcess): RunProcess =>
  async (file, args, cwd, options = {}) => {
    const { exitCode, output, killed } = await exec(file, args, { ...options, cwd });
    return killed === undefined ? { exitCode, output } : { exitCode, output, killed };
  };

/** The real runner, with the output together. */
export const spawnProcess: RunProcess = runProcessThrough(execProcess);

/**
 * Runs `file` in the foreground in `cwd` with this process's stdin, stdout and stderr, for a
 * program a person drives, such as a resumed claude session (ADR 0126). In this process's group,
 * so the terminal's Ctrl+C reaches it; no deadline, since the person ends it. It gets `env`, not
 * this process's environment. Its exit code, 1 when a signal ended it; rejects when it cannot start.
 */
export type ForegroundProcess = (
  file: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
) => Promise<number>;

/** `foregroundProcess` through the given spawner. Unit tests pass a fake spawner (ADR 0021). */
export const foregroundProcessWith =
  ({ spawn }: Spawner): ForegroundProcess =>
  (file, args, cwd, env) =>
    new Promise((resolve, reject) => {
      // Asked not to be detached: the real spawner detaches outside Windows when not told.
      const child = spawn(file, [...args], { cwd, env, stdio: 'inherit', detached: false });
      child.on('error', reject);
      child.on('exit', (code) => resolve(code ?? 1));
    });

export const foregroundProcess: ForegroundProcess = foregroundProcessWith(processSpawner);

/**
 * Starts a launcher that hands a program to another process and returns, such as a new terminal
 * window (ADR 0222): stdio ignored, so what it starts holds none of this process's pipes, and its
 * exit code once it exits, or killed at its deadline.
 */
export type LaunchProcess = (
  file: string,
  args: readonly string[],
  /** `timeoutMs`: the launcher is killed past it; a launch always has one. */
  options: { cwd: string; env?: NodeJS.ProcessEnv | undefined; timeoutMs: number },
) => Promise<Pick<ExecResult, 'exitCode' | 'stderr' | 'killed'>>;

/** `launchProcess` through the given spawner and clock. Unit tests pass a fake spawner (ADR 0021). */
export const launchProcessWith =
  ({ spawn, killTree }: Spawner, timers: Timers = realTimers): LaunchProcess =>
  (file, args, { cwd, env = process.env, timeoutMs }) =>
    new Promise((resolve) => {
      let timer: unknown;
      const done = (
        exitCode: number | null,
        more: { stderr?: string; killed?: Killed } = {},
      ): void => {
        if (timer !== undefined) timers.clear(timer);
        resolve({ exitCode, stderr: '', ...more });
      };
      let child: ChildHandle;
      try {
        child = spawn(file, [...args], {
          cwd,
          env,
          // Never a pipe: the window it opens would hold it, and the launch would wait for the window.
          stdio: 'ignore',
          // Out of this process's group, and on Windows out of the kill-on-close job node puts its
          // children in, which would end the window cmd.exe's start opens when this process exits.
          detached: true,
        });
      } catch (error) {
        done(null, { stderr: messageOf(error) });
        return;
      }
      child.on('error', (error) => done(null, { stderr: error.message }));
      // Its exit, not the close of its stdio, which what it started may share.
      child.on('exit', (code) => done(code));
      timer = timers.set(() => {
        if (child.pid !== undefined) killTree(child.pid);
        done(null, { killed: 'timed-out' });
      }, timeoutMs);
    });

export const launchProcess: LaunchProcess = launchProcessWith(processSpawner);

// A byte count as a person would write it: 4 MiB, 64 KiB, 1500 bytes.
const inUnits = (bytes: number): string => {
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MiB`;
  if (bytes % 1024 === 0) return `${bytes / 1024} KiB`;
  return `${bytes} bytes`;
};

/** Why the runner killed a process, for a message; undefined when it ended by itself. */
export const whyKilled = (
  killed: Killed | undefined,
  timeoutMs: number,
  maxOutputBytes: number = DEFAULT_MAX_OUTPUT_BYTES,
): string | undefined => {
  switch (killed) {
    case undefined:
      return undefined;
    case 'timed-out':
      return `timed out after ${timeoutMs / 1000} s`;
    case 'stopped':
      return 'stopped';
    case 'too-much-output':
      return `wrote more than ${inUnits(maxOutputBytes)} of output`;
    default: {
      const unknown: never = killed;
      throw new Error(`unknown kill ${String(unknown)}`);
    }
  }
};

export type ListenForSignal = (name: NodeJS.Signals, handler: () => void) => void;

/**
 * A signal that aborts when this process is asked to stop: Ctrl+C, a closed terminal, a kill
 * that can be caught, Ctrl+Break on Windows. Outside Windows the runner's children lead process
 * groups of their own, which the terminal's signals do not reach, so a script that runs them
 * passes this signal on and the runner kills their trees.
 */
export const stopOnSignals = (
  listen: ListenForSignal = (name, handler) => {
    process.once(name, handler);
  },
): AbortSignal => {
  const stop = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
    listen(name, () => stop.abort());
  }
  return stop.signal;
};
