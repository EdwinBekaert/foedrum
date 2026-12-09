// `node scripts/migrate-agents.ts [--write]`: gives each stored brewer attempt of the state branch
// its agent and strips the claude reports' apiKeySource. migrate-agents/core.ts decides; this shell
// gathers the logs and the settings facts and carries the plan out. A dry run by default.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { settingsFileOf } from '../src/brewers/attempt-plan.ts';
import { workRootOfFiles } from '../src/cli/serve-config.ts';
import { driverRuns } from '../src/engine/driver-lock.ts';
import { openSqliteEventStore } from '../src/engine/sqlite-event-store.ts';
import { STATE_BRANCH } from '../src/engine/state-branch-git.ts';
import { errorCode } from '../src/platform/errors.ts';
import { takeFileLock } from '../src/platform/file-lock.ts';
import { replaceFile } from '../src/platform/replace-file.ts';
import { stateWorktreePath } from '../src/workspace/attempt-worktrees.ts';
import {
  type AttemptRef,
  type LogFile,
  planMigration,
  readCommand,
} from './migrate-agents/core.ts';
import { type Git, runGit } from './worktrees-clean.ts';

export interface MigrateOptions {
  /** The Brewery's checkout: its event store is `.foedrum/index.db`. */
  root: string;
  /** The work root: `state/` (the state branch's worktree), `attempt-settings/`, `drivers/`. */
  workRoot: string;
  write: boolean;
  /** How long the state branch's writer lock is waited for before the run refuses, in ms; default 0. */
  lockWaitMs?: number;
}

/** Whether the run went through, and what it prints, in order. */
export interface MigrateResult {
  ok: boolean;
  lines: string[];
}

const MOVED = '.before-migrate-agents';

/** A failure whose message is safe to print: it names a step, never a path or a tool's text. */
class StepFailed extends Error {}

// The WAL and SHM go before the store, so that a stop never leaves a stale WAL beside a fresh store.
const STORE_PARTS = ['-wal', '-shm', ''];

// A missing folder or file is no log; any other error is the run's.
const readOptional = <T>(read: () => T, none: T): T => {
  try {
    return read();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return none;
    throw error;
  }
};

const namesIn = (folder: string): string[] =>
  readOptional(() => readdirSync(folder).sort(), [] as string[]);

// The top-level log, each batch's, and each archived batch's, by path below the state worktree.
const logPaths = (state: string): string[] => [
  'events.jsonl',
  ...namesIn(join(state, 'batches')).map((id) => `batches/${id}/events.jsonl`),
  ...namesIn(join(state, 'archive')).flatMap((date) =>
    namesIn(join(state, 'archive', date)).map((id) => `archive/${date}/${id}/events.jsonl`),
  ),
];

// Only whether `apiKeyHelper` is set leaves the file; a parse error's message may quote its text.
const apiKeyHelperSetIn =
  (workRoot: string) =>
  (ref: AttemptRef): boolean | undefined => {
    const text = readOptional(() => readFileSync(settingsFileOf(workRoot, ref), 'utf8'), undefined);
    if (text === undefined) return undefined;
    try {
      const settings: { apiKeyHelper?: unknown } | null = JSON.parse(text);
      return typeof settings?.apiKeyHelper === 'string';
    } catch {
      throw new StepFailed('an attempt settings file is not JSON');
    }
  };

// Whether the store holds events or out docs the state branch lacks; a store that is not there holds none.
const unflushed = (indexPath: string): boolean => {
  if (!existsSync(indexPath)) return false;
  const store = openSqliteEventStore(indexPath, { readOnly: true });
  try {
    const pushed = store.pushedThrough()?.eventId ?? 0;
    return store.lastEventId() > pushed || store.keptOutDocs().length > 0;
  } finally {
    store.close();
  }
};

export const migrateAgents = async (
  options: MigrateOptions,
  git: Git = runGit,
): Promise<MigrateResult> => {
  const { root, workRoot, write, lockWaitMs = 0 } = options;
  const state = stateWorktreePath(workRoot);
  const indexPath = join(root, '.foedrum', 'index.db');
  const refuse = (reason: string) => ({ ok: false, lines: [`refused: ${reason}`] });
  const must = async (args: string[]): Promise<string> => {
    const result = await git(state, args);
    if (!result.ok) throw new StepFailed(`git ${args[0]}`);
    return result.stdout;
  };
  // Best effort: the failure that called for it is the one to report, and a rerun needs a clean worktree.
  const putBack = async (paths: string[]): Promise<void> => {
    await git(state, ['reset', '-q', '--', ...paths]);
    await git(state, ['checkout', 'HEAD', '--', ...paths]);
  };

  // Held to the end: the state branch's other writer would race the rewrite.
  const writerLock = write ? takeFileLock(join(workRoot, 'state.lock'), lockWaitMs) : undefined;
  const carryOut = async (): Promise<MigrateResult> => {
    if (write) {
      if (writerLock === undefined)
        return refuse("another process holds the state branch's writer lock");
      if (driverRuns(workRoot))
        return refuse('a driver holds its lock in the work root: stop it first');
      if (unflushed(indexPath)) {
        return refuse(
          'the event store holds events or out docs the state branch lacks: let serve flush them first',
        );
      }
      if ((await must(['status', '--porcelain', '--untracked-files=all'])) !== '') {
        return refuse('the state worktree has changes');
      }
    }

    const files: LogFile[] = logPaths(state).flatMap((path) =>
      readOptional(() => [{ path, text: readFileSync(join(state, path), 'utf8') }], []),
    );
    const plan = planMigration({ files, apiKeyHelperSet: apiKeyHelperSetIn(workRoot) });
    if (!plan.ok) return refuse(plan.reason);
    if (!write) return { ok: true, lines: [...plan.lines, 'dry run: nothing was written'] };

    const paths = plan.files.map(({ path }) => path);
    if (paths.length > 0) {
      try {
        for (const { path, text } of plan.files) writeFileSync(join(state, path), text);
        await must(['add', '--', ...paths]);
        await must([
          'commit',
          '--no-verify',
          '-q',
          '-m',
          'chore(state): give each brewer attempt its agent',
          '-m',
          'Each step.started session gets its agent and each claude report loses apiKeySource, by scripts/migrate-agents.ts.',
        ]);
      } catch (error) {
        await putBack(paths);
        throw error;
      }
    }
    // A rerun after a failed push finds the rewrite committed and the branch ahead of origin.
    const toPush =
      paths.length > 0 ||
      (await must(['rev-list', '--count', `origin/${STATE_BRANCH}..HEAD`])).trim() !== '0';
    if (toPush) await must(['push', '--no-verify', 'origin', STATE_BRANCH]);
    // The next start rebuilds the store from the branch, which now holds the new shape. A rerun
    // finishes a move that stopped part-way.
    for (const part of STORE_PARTS) {
      if (existsSync(`${indexPath}${part}`)) {
        await replaceFile(`${indexPath}${part}`, `${indexPath}${part}${MOVED}`);
      }
    }
    return {
      ok: true,
      lines: [
        ...plan.lines,
        toPush
          ? `wrote ${paths.length} logs, pushed ${STATE_BRANCH}`
          : 'nothing to rewrite or push',
      ],
    };
  };

  // Assigned, not returned from the try: coverage counts the code after a try whose paths all return as unrun.
  let outcome: MigrateResult;
  try {
    outcome = await carryOut();
  } catch (error) {
    // Another error's message may hold a path: only its code is printed.
    const what =
      error instanceof StepFailed ? error.message : (errorCode(error) ?? 'an unexpected error');
    outcome = {
      ok: false,
      lines: [`failed: ${what}; the store is moved aside only after the push`],
    };
  } finally {
    writerLock?.release();
  }
  return outcome;
};

export interface CliDeps {
  root: string;
  home: string;
  out: (line: string) => void;
  err: (line: string) => void;
  migrate: (options: MigrateOptions) => Promise<MigrateResult>;
}

/** The exit code of the script when it is the program that runs (`isMain`), else undefined. */
export const exitCodeWhenMain = async (
  isMain: boolean,
  argv: string[],
  { root, home, out, err, migrate }: CliDeps,
): Promise<number | undefined> => {
  if (!isMain) return undefined;
  const command = readCommand(argv);
  if (!command.ok) {
    err(`migrate-agents: ${command.message}\nusage: node scripts/migrate-agents.ts [--write]`);
    return 2;
  }
  const text = (...path: string[]): string | undefined =>
    readOptional(() => readFileSync(join(root, ...path), 'utf8'), undefined);
  const workRoot = workRootOfFiles(
    { config: text('foedrum.jsonc'), local: text('.foedrum', 'local.jsonc') },
    home,
  );
  if (workRoot === undefined) {
    err('migrate-agents: foedrum.jsonc and .foedrum/local.jsonc name no work root');
    return 2;
  }
  const { ok, lines } = await migrate({ root, workRoot, write: command.write });
  for (const line of lines) out(`migrate-agents: ${line}`);
  return ok ? 0 : 1;
};

process.exitCode = await exitCodeWhenMain(import.meta.main, process.argv.slice(2), {
  root: process.cwd(),
  home: homedir(),
  out: console.log,
  err: console.error,
  migrate: migrateAgents,
});
