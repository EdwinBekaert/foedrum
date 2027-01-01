// What the tests of the agent's checks share: a machine whose tools only answer, `claude auth
// status` among them, a throwaway Brewery with the attempts its event log holds, and doctor's report
// and serve's start on them. No process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { doctorFromCheckout } from '../../src/cli/doctor-main.ts';
import { storePath } from '../../src/cli/serve-config.ts';
import { type ServeHost, serveReady, serveSetupIn } from '../../src/cli/serve-main.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecOptions, ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import type { Event, OutOfTokens } from '../../src/schemas/events.ts';
import { loggedIn } from './doctor-facts.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import { agentsFile } from './models.ts';
import { config, local } from './serve-brewery.ts';
import { makeTempDir, type TempDir } from './temp-dir.ts';
import { linesOf } from './unicode-lines.ts';

export const answered = (exitCode: number | null, output = ''): ExecResult => ({
  exitCode,
  stdout: output,
  stderr: '',
  output,
});

/** Made up: an account no test may see again outside the run that printed it. */
export const ACCOUNT = ['someone@mail.example', 'Example Org', 'authMethod'] as const;
const STATUS = JSON.stringify({
  loggedIn: true,
  authMethod: 'claude.ai',
  email: ACCOUNT[0],
  orgName: ACCOUNT[1],
});

/** What `claude auth status` may answer: the exit code alone says whether claude is logged in. */
export const AUTH = {
  loggedIn: answered(0, `${STATUS}\n`),
  loggedOut: answered(1, `${STATUS}\n`),
  pastDeadline: { ...answered(null, `${STATUS}\n`), killed: 'timed-out' as const },
  cannotStart: answered(null, `spawn claude ENOENT ${STATUS}\n`),
  otherExit: answered(2, `${STATUS}\n`),
};

export const resolve = (name: string): string | undefined => `/made-up/bin/${name}`;

/** The machine's tools, `claude auth status` answering `auth`, and every command asked of them. */
export const machine = (auth: ExecResult = AUTH.loggedIn) => {
  const calls: { file: string; args: readonly string[]; options: ExecOptions }[] = [];
  const exec: ExecProcess = async (file, args, options) => {
    calls.push({ file, args, options });
    switch (basename(file)) {
      case 'claude':
        return args[0] === 'auth' ? auth : answered(0, '2.1.310 (Claude Code)\n');
      case 'gh':
        return answered(
          0,
          args[0] === 'auth' ? loggedIn().login?.output : 'gh version 2.102.0 (2026-09-30)\n',
        );
      case 'git':
        if (args[0] === '--version') return answered(0, 'git version 2.56.0\n');
        return args[0] === 'config' ? answered(0, loggedIn().credentials?.output) : answered(1);
      default:
        return answered(0, '1.0.0\n');
    }
  };
  /** Each time claude was asked for its login. */
  const logins = () =>
    calls.filter(({ file, args }) => basename(file) === 'claude' && args[0] === 'auth');
  return { exec, calls, logins };
};

/** One finished attempt of a brewer as the event log holds it. */
export interface Ran {
  at: string;
  /** The batch it ran in; left out, `b1`. */
  batch?: string;
  /** The named agent its session ran as. */
  agent?: string;
  /** The model claude's init named. */
  model?: string;
  /** The output tokens of its recorded usage; left out, it recorded no usage. */
  outputTokens?: number;
  outOfTokens?: OutOfTokens;
  refusedKey?: true;
}

export const OPUS_LIMIT: OutOfTokens = {
  kind: 'window',
  limit: 'Opus',
  resets: 'Mon 12:00am',
  models: 'opus',
};
export const WEEKLY_LIMIT: OutOfTokens = {
  kind: 'window',
  limit: 'weekly',
  resets: 'Mon 12:00am',
};

const batchOf = (run: Ran): string => run.batch ?? 'b1';

/** A block for an agent Foedrum's defaults do not name, on claude's own login, `more` on top. */
export const wholeAgent = (more: Record<string, unknown> = {}): Record<string, unknown> => ({
  models: { light: 'haiku', standard: 'sonnet', strong: 'opus', extreme: 'fable' },
  efforts: { small: 'low', moderate: 'medium', larger: 'high', full: 'xhigh' },
  ...more,
});

/** Such an agent with a key helper of its own, so claude's login says nothing of it. */
export const keyedAgent = (more: Record<string, unknown> = {}): Record<string, unknown> =>
  wholeAgent({ settings: { apiKeyHelper: '/home/ann/bin/key-helper' }, ...more });

/** The log of `runs`: their batches ordered and routed, then each attempt. */
export const eventsOfRuns = (runs: readonly Ran[]): Event[] => [
  ...[...new Set(['b1', ...runs.map(batchOf)])].flatMap((batchId, index) => [
    eventBuilders['batch.ordered']({
      batchId,
      order: { issue: index + 1 },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'label' }),
  ]),
  ...attemptsOf(runs),
];

/** The events of the attempts, in the order of `runs`, numbered within each batch. */
const attemptsOf = (runs: readonly Ran[]): Event[] =>
  runs.flatMap((run, index) => {
    const batchId = batchOf(run);
    const attempt = runs.slice(0, index + 1).filter((other) => batchOf(other) === batchId).length;
    const ref = { batchId, stepId: 'brew', attempt };
    const { at, agent = 'claude_sub', model = 'claude-opus-5-6', outputTokens } = run;
    const refused = run.outOfTokens !== undefined || run.refusedKey === true;
    return [
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({
        ...ref,
        at,
        session: {
          id: '0f8fad5b-d9cb-469f-a165-708677289501',
          agent,
          worktree: 'work/b1/brew/1',
        },
      }),
      eventBuilders['step.finished']({
        ...ref,
        at,
        ...(refused
          ? {
              outcome: {
                kind: 'failed' as const,
                retryable: false,
                reason: 'claude could not go on',
              },
            }
          : {}),
        program: { version: '2.1.310', model },
        ...(outputTokens === undefined
          ? {}
          : {
              usage: {
                inputTokens: 900,
                outputTokens,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
              },
            }),
        ...(run.outOfTokens === undefined ? {} : { outOfTokens: run.outOfTokens }),
        ...(run.refusedKey === undefined ? {} : { refusedKey: run.refusedKey }),
      }),
    ];
  });

export interface BreweryParts {
  /** Fields of foedrum.jsonc on top. */
  config?: Record<string, unknown>;
  /** The blocks of models.jsonc by agent name, over Foedrum's defaults. */
  models?: Record<string, Record<string, unknown>>;
  /** Files by their path in the Brewery. */
  files?: Readonly<Record<string, string>>;
  runs?: readonly Ran[];
}

/** A Brewery serve can start in, on Foedrum's default recipes. */
export const agentBrewery = (parts: BreweryParts = {}): TempDir => {
  const dir = makeTempDir('agent-checks');
  const files: Record<string, string> = {
    'foedrum.jsonc': config(parts.config),
    '.foedrum/local.jsonc': local({ workRoot: join(dir.path, 'work') }),
    ...(parts.models === undefined ? {} : { 'models.jsonc': agentsFile(parts.models) }),
    ...parts.files,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir.path, path)), { recursive: true });
    writeFileSync(join(dir.path, path), text);
  }
  if (parts.runs !== undefined) {
    const store = openSqliteEventStore(storePath(dir.path));
    try {
      store.withTransaction((tx) => {
        for (const event of eventsOfRuns(parts.runs ?? [])) tx.append(event);
      });
    } finally {
      // Closed before the folder goes: Windows cannot delete an open file.
      store.close();
    }
  }
  return dir;
};

/** `foedrum <argv>` in the Brewery, as the engineer's terminal runs it. */
export const commandOn = async (
  cwd: string,
  argv: string[],
  exec: ExecProcess,
  find: (name: string) => string | undefined = resolve,
): Promise<string> => {
  const result = await cliFromCheckout(argv, cwd, {
    exec,
    resolve: find,
    env: { PATH: '/usr/bin', HOME: '/home/ann' },
    denylist: () => ({ kind: 'none', path: '/made-up/denylist.txt' }),
    user: () => 'ann',
    checkout: () => undefined,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  return result.stdout;
};

/** Doctor's report on the Brewery, as its lines and its problems. */
export const doctorOn = async (
  cwd: string,
  exec: ExecProcess,
  env: NodeJS.ProcessEnv = { PATH: '/usr/bin', HOME: '/home/ann' },
  find: (name: string) => string | undefined = resolve,
) => {
  const facts = await doctorFromCheckout(cwd, {
    exec,
    resolve: find,
    env,
    denylist: () => ({ kind: 'none', path: '/made-up/denylist.txt' }),
    restrictsUserns: () => undefined,
  });
  const diagnosis = diagnose(facts);
  const report = formatDiagnosis(diagnosis);
  return { diagnosis, report, lines: linesOf(report).map((line) => line.trim()) };
};

/**
 * Serve's start on the Brewery, up to where the Cellar would run: its refusals, or what it printed.
 */
export const serveStart = async (
  cwd: string,
  exec: ExecProcess,
  find: (name: string) => string | undefined = resolve,
) => {
  const options = { exec, resolve: find };
  const result = await serveSetupIn(cwd, options);
  if (result.kind !== 'ready') {
    return { started: false, refusals: result.problems, lines: [] as string[] };
  }
  const written: string[] = [];
  const host: ServeHost = {
    stdout: {
      isTTY: false,
      columns: 80,
      on: () => undefined,
      off: () => undefined,
      cursorTo: () => true,
      moveCursor: () => true,
      clearLine: () => true,
      clearScreenDown: () => true,
      write: (text) => written.push(text) > 0,
    },
    env: {},
    on: () => undefined,
    off: () => undefined,
  };
  await serveReady(result.setup, cwd, options, host, async () => 0);
  return {
    started: true,
    refusals: [] as string[],
    lines: linesOf(written.join('')).map((line) => line.trim()),
  };
};
