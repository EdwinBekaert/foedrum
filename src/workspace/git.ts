// Runs git for Foedrum: non-interactive, with a timeout, through an argument array
// (docs/design/engine/git-use.md). Code that drives git takes a `Git` so unit tests can pass a
// fake one.

import { lazyFetchUnreached } from '../github/unreachable.ts';
import { withoutGitHubTokens } from '../platform/env.ts';
import { type ExecProcess, execProcess, type Killed, whyKilled } from '../platform/processes.ts';

export interface GitResult {
  /** The exit code; `null` when git was killed, for example by the timeout or the output limit. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** Why the runner killed git, when it did. */
  killed?: Killed;
}

/**
 * Why git failed: its first line on stderr that is not blank, or how it ended. A fetch the command
 * made on its own that did not reach GitHub is said instead.
 */
export const gitFailure = ({ code, stderr }: Pick<GitResult, 'code' | 'stderr'>): string =>
  lazyFetchUnreached(stderr) ??
  stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '') ??
  (code === null ? 'git did not finish in time' : `git exited with ${code}`);

export interface GitOptions {
  /** Kills git after this long; default 60 s. */
  timeoutMs?: number;
  /** Configuration for this call only, given through the environment (`GIT_CONFIG_COUNT`). */
  config?: Readonly<Record<string, string>>;
  /** Kills git and every process it started when it aborts. */
  signal?: AbortSignal;
  /** Kills git when its output passes this many bytes; default the runner's 4 MiB. */
  maxOutputBytes?: number;
  /** Environment for this call only, after git's own: it never turns a prompt back on. */
  env?: Readonly<Record<string, string>>;
  /** Written to git's stdin, which is then closed. */
  stdin?: string;
}

export type Git = (
  cwd: string,
  args: readonly string[],
  options?: GitOptions,
) => Promise<GitResult>;

/**
 * The environment git runs in: it never prompts, in the terminal or through Git Credential
 * Manager's window; a missing credential makes the command fail instead. The user's ssh choice
 * (GIT_SSH, core.sshCommand) stays: without a terminal, ssh cannot prompt either. The GitHub token
 * variables go, so gh as git's credential helper answers with its own login.
 */
export const gitEnv = (
  env: NodeJS.ProcessEnv,
  config: Readonly<Record<string, string>> = {},
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv => {
  // core.longpaths, then the call's own configuration, after any configuration the environment
  // already gives git: out docs on the state branch can be deeper than Windows' 260 characters.
  const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10) || 0;
  const entries = [['core.longpaths', 'true'], ...Object.entries(config)];
  const added: NodeJS.ProcessEnv = {};
  entries.forEach(([key, value], i) => {
    added[`GIT_CONFIG_KEY_${count + i}`] = key;
    added[`GIT_CONFIG_VALUE_${count + i}`] = value;
  });
  return {
    ...withoutGitHubTokens(env, platform),
    // A failure is told apart by git's English words. LANGUAGE chooses them over any locale, which
    // stays as it is for what git runs.
    LANGUAGE: 'en',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    GIT_CONFIG_COUNT: String(count + entries.length),
    ...added,
  };
};

// Why the runner killed git, for its stderr; nothing for a stop, which the caller asked for.
const whyGitKilled = (
  killed: Killed | undefined,
  timeoutMs: number,
  maxOutputBytes: number | undefined,
): string => {
  switch (killed) {
    case undefined:
    case 'stopped':
      return '';
    case 'timed-out':
      return `git timed out after ${timeoutMs} ms`;
    case 'too-much-output':
      return `git ${whyKilled(killed, timeoutMs, maxOutputBytes)}`;
    default: {
      const unknown: never = killed;
      throw new Error(`unknown kill ${String(unknown)}`);
    }
  }
};

/** git through the given process runner, or the real one. */
export const runGitWith =
  (exec: ExecProcess = execProcess): Git =>
  async (cwd, args, { timeoutMs = 60_000, config, signal, maxOutputBytes, env, stdin } = {}) => {
    const own = gitEnv(process.env, config);
    const { exitCode, stdout, stderr, killed } = await exec('git', args, {
      cwd,
      // The call's own after git's, but never in place of what keeps git from prompting.
      env: {
        ...own,
        ...env,
        GIT_TERMINAL_PROMPT: own.GIT_TERMINAL_PROMPT,
        GCM_INTERACTIVE: own.GCM_INTERACTIVE,
      },
      timeoutMs,
      signal,
      maxOutputBytes,
      ...(stdin === undefined ? {} : { stdin }),
    });
    const why = whyGitKilled(killed, timeoutMs, maxOutputBytes);
    return {
      code: exitCode,
      stdout,
      stderr: `${stderr}${why}`,
      ...(killed === undefined ? {} : { killed }),
    };
  };

/** How often a read of the guards is asked in all, when its deadline kills it. */
const READ_TRIES = 3;

/**
 * `git` for a read that may be asked again: a call its deadline killed (a machine busy with other
 * work is slow, not wrong) is asked again with the same options, up to `READ_TRIES` times in all,
 * and never once its signal stopped it. The last answer is returned, a timeout when git never
 * answered in time.
 */
export const rereadingGit =
  (git: Git): Git =>
  async (cwd, args, options) => {
    let result = await git(cwd, args, options);
    for (
      let tries = 1;
      tries < READ_TRIES && result.killed === 'timed-out' && options?.signal?.aborted !== true;
      tries += 1
    ) {
      result = await git(cwd, args, options);
    }
    return result;
  };

/**
 * The real git, through the platform's process runner. The timeout is a hard deadline: it kills
 * git and every process git started (a credential helper, ssh, gpg) and answers at once, without
 * waiting for their output to close. A git that cannot start (not installed) has no exit code
 * either.
 */
export const runGit: Git = runGitWith(execProcess);
