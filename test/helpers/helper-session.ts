// `foedrum helper` through cliFromCheckout, in the scratch Brewery of barkeeper-session.ts: a fake
// claude that records what it was started with and answers with a captured stream, fake signals,
// and a sleep, a clock and a deadline the test holds. No process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import type { CliResult } from '../../src/cli/run.ts';
import type { ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import { type BarkeeperSession, flagValue, valuesOf } from './barkeeper-session.ts';
import { MADE_UP_GH, noDenylist } from './canned-gh.ts';

export const ANSWER = 'The lock is taken in src/engine/driver-lock.ts:39.';
export const INPUT_TOKENS = 1234;
export const OUTPUT_TOKENS = 4321;

/** The keys of the helper's `--settings` the tests read. */
export interface HelperSettings {
  env?: Record<string, string>;
  permissions?: {
    allow?: string[];
    ask?: string[];
    deny?: string[];
    additionalDirectories?: string[];
    blockReadsOutsideWorkingDirectories?: boolean;
    defaultMode?: string;
  };
  hooks?: unknown;
}

/** One start of a helper's claude, with what it could read as it started. */
export interface HelperCall {
  args: string[];
  env: NodeJS.ProcessEnv;
  settings: HelperSettings;
  /** Everything it was told: its standard input, its arguments and its prompt files. */
  told: string;
  /** The folders it may read, by their real paths. */
  readable: string[];
  /** What its working folder holds beside the files its arguments name. */
  held: string[];
  timeoutMs: number | undefined;
  signal: AbortSignal | undefined;
}

export const within = (child: string, parent: string): boolean => {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};

/** claude's stream of a session that answered `answer`, as captured, with its own ids. */
export const answered = (args: readonly string[], answer: string): string => {
  const captured = readFileSync(
    join(import.meta.dirname, '..', 'fixtures', 'claude-stream', 'success.jsonl'),
    'utf8',
  );
  const sessionId = flagValue(args, '--session-id');
  const model = flagValue(args, '--model') ?? 'claude-haiku-5-5';
  const lines = captured
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (sessionId !== undefined) event.session_id = sessionId;
      if (event.type === 'system') event.model = model;
      if (event.type === 'assistant') {
        const message = event.message as Record<string, unknown>;
        message.model = model;
        message.content = [{ type: 'text', text: answer }];
      }
      if (event.type === 'result') {
        event.result = answer;
        Object.assign(event.usage as object, {
          input_tokens: INPUT_TOKENS,
          output_tokens: OUTPUT_TOKENS,
        });
        const [used] = Object.values(event.modelUsage as Record<string, object>);
        event.modelUsage = {
          [model]: { ...used, inputTokens: INPUT_TOKENS, outputTokens: OUTPUT_TOKENS },
        };
      }
      return JSON.stringify(event);
    });
  if (flagValue(args, '--output-format') === 'json') return `${lines.at(-1)}\n`;
  return `${lines.join('\n')}\n`;
};

export const ended = (fields: Partial<ExecResult>): ExecResult => {
  const result = { exitCode: 0, stdout: '', stderr: '', output: '', ...fields };
  return { ...result, output: `${result.stdout}${result.stderr}` };
};

/** Things that happen, which a test waits for by their count. */
const happenings = <T>() => {
  const all: T[] = [];
  const waiting: { count: number; done: () => void }[] = [];
  return {
    all,
    add: (one: T): void => {
      all.push(one);
      for (const each of waiting.splice(0)) {
        if (all.length >= each.count) each.done();
        else waiting.push(each);
      }
    },
    reach: (count: number): Promise<void> =>
      new Promise((done) => {
        if (all.length >= count) done();
        else waiting.push({ count, done });
      }),
  };
};

export interface HelperOptions {
  /** What each start of claude answers, the captured stream of `ANSWER` when it gives none. */
  play?: (call: HelperCall, at: number) => ExecResult | Promise<ExecResult> | undefined;
}

const isClaude = (file: string): boolean => /(^|[\\/])claude(\.exe)?$/.test(file);

const settingsOf = (args: readonly string[], cwd: string): HelperSettings => {
  const given = flagValue(args, '--settings');
  if (given === undefined) return {};
  const text = given.startsWith('{') ? given : readFileSync(resolve(cwd, given), 'utf8');
  return JSON.parse(text) as HelperSettings;
};

const PROMPT_FILES = ['--append-system-prompt-file', '--system-prompt-file'];

export const helperOf = (made: BarkeeperSession, { play }: HelperOptions = {}) => {
  const calls = happenings<HelperCall>();
  const sleeps = happenings<() => void>();
  const deadlines: number[] = [];
  /** The time of the run: a sleep that ends moves it, and so may a test. */
  const clock = { ms: 0 };
  const listeners = new Map<string, Set<() => void>>();
  const signals = {
    on(name: NodeJS.Signals, handler: () => void) {
      listeners.set(name, (listeners.get(name) ?? new Set()).add(handler));
    },
    off(name: NodeJS.Signals, handler: () => void) {
      listeners.get(name)?.delete(handler);
    },
    emit(name: NodeJS.Signals) {
      for (const handler of [...(listeners.get(name) ?? [])]) handler();
    },
  };

  const exec: ExecProcess = async (file, args, options) => {
    if (!isClaude(file) || !(args.includes('--print') || args.includes('-p'))) {
      return made.exec(file, args, options);
    }
    const cwd = options.cwd;
    const settings = settingsOf(args, cwd);
    const promptFiles = PROMPT_FILES.flatMap((flag) => flagValue(args, flag) ?? []);
    const named = [...promptFiles, flagValue(args, '--settings') ?? ''].map((path) =>
      basename(path),
    );
    const call: HelperCall = {
      args: [...args],
      env: { ...options.env },
      settings,
      told: [
        options.stdin ?? '',
        ...args,
        ...promptFiles.map((path) => readFileSync(resolve(cwd, path), 'utf8')),
      ].join('\n'),
      readable: [
        cwd,
        ...(settings.permissions?.additionalDirectories ?? []),
        ...valuesOf(args, '--add-dir'),
      ].map((folder) => realpathSync(resolve(cwd, folder))),
      held: readdirSync(cwd).filter((name) => !named.includes(name)),
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    };
    const at = calls.all.length;
    calls.add(call);
    return (await play?.(call, at)) ?? ended({ stdout: answered(args, ANSWER) });
  };

  /** Runs `foedrum <argv>` with the environment `env`, the terminal's when none is given. */
  const run = (argv: string[], env?: NodeJS.ProcessEnv): Promise<CliResult> =>
    cliFromCheckout(argv, made.brewery, {
      exec,
      resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
      denylist: noDenylist,
      user: () => 'ann',
      env: env ?? { PATH: '/made-up/bin', HOME: made.home },
      barkeeper: {
        home: made.home,
        tty: false,
        signals,
        deadline: (ms) => {
          deadlines.push(ms);
          return new AbortController().signal;
        },
        now: () => clock.ms,
        sleep: (ms) =>
          new Promise<void>((wake) =>
            sleeps.add(() => {
              clock.ms += ms;
              wake();
            }),
          ),
      },
    });

  return {
    run,
    calls,
    sleeps,
    deadlines,
    clock,
    signals,
    /** The one start of claude of `foedrum <argv>`, which must succeed. */
    ask: async (argv: string[], env?: NodeJS.ProcessEnv): Promise<HelperCall> => {
      const before = calls.all.length;
      const result = await run(argv, env);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(calls.all.length, before + 1, `claude was not started once: ${result.stdout}`);
      return calls.all[before] as HelperCall;
    },
  };
};

export type Helper = ReturnType<typeof helperOf>;
