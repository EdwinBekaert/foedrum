// The shell of migrate-agents on a temporary Brewery and work root, with a fake git: what a dry run
// leaves alone, what a write changes, and what stops it. No process starts: the git calls are
// recorded, and the locks are held in this process, as the driver-lock tests do.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { migrateAgents } from '../../scripts/migrate-agents.ts';
import type { Git } from '../../scripts/worktrees-clean.ts';
import { lockDriver } from '../../src/engine/driver-lock.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { takeFileLock } from '../../src/platform/file-lock.ts';
import { eventBuilders } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

// Built at run time, so that no literal here looks like a key.
const HELPER_COMMAND = `print-${['sk', 'ant', 'canary'].join('-')}`;
const ENV_VALUE = ['https://gateway', 'canary', 'example'].join('.');
const SESSION = '0f8fad5b-d9cb-469f-a165-709f8fad5b01';
const AFTER = '2026-12-08T10:00:00.000Z';
const BEFORE = '2026-12-06T10:00:00.000Z';
const MOVED = '.before-migrate-agents';

const line = (id: number, event: unknown): string => JSON.stringify({ id, event });
const log = (...lines: string[]): string => `${lines.join('\n')}\n`;
const started = (id: number, batchId: string, stepId: string, at: string, session = true) =>
  line(
    id,
    eventBuilders['step.started']({
      batchId,
      stepId,
      attempt: 1,
      at,
      ...(session
        ? { session: { id: SESSION, worktree: `/work/attempts/${batchId}/${stepId}/1` } }
        : {}),
    }),
  );
const finished = (id: number, batchId: string, stepId: string, apiKeySource?: string) =>
  line(
    id,
    eventBuilders['step.finished']({
      batchId,
      stepId,
      attempt: 1,
      at: AFTER,
      ...(apiKeySource === undefined
        ? {}
        : { claude: { version: '2.1.301', model: 'claude-sonnet-5-5', apiKeySource } }),
    }),
  );

// An archived batch whose attempts ended before the cut-off, and a batch that ran after it, one of
// whose attempts never finished: its settings file is the only fact left of it.
const ARCHIVE_LOG = log(
  started(1, 'b0', 'plan', BEFORE),
  finished(2, 'b0', 'plan', 'apiKeyHelper'),
  started(3, 'b0', 'build', BEFORE),
);
const BATCH_LOG = log(
  started(4, 'b1', 'plan', AFTER),
  started(5, 'b1', 'build', AFTER),
  finished(6, 'b1', 'build', 'none'),
  started(7, 'b1', 'test', AFTER, false),
  finished(8, 'b1', 'test'),
);
const DRY_RUN_LINES = [
  'id 1: claude_api (apiKeySource apiKeyHelper)',
  'id 3: claude_sub (step.started before 2026-12-07T00:00Z)',
  'id 4: claude_api (settings apiKeyHelper set)',
  'id 5: claude_sub (apiKeySource none)',
];

describe('migrateAgents on a temporary Brewery', () => {
  let dir: TempDir;
  let root: string;
  let workRoot: string;
  let batchLog: string;
  let archiveLog: string;
  let indexPath: string;
  let calls: { cwd: string; args: string[] }[];
  let logsAtCommit: string[][];
  let status: string;
  let pushFails: boolean;
  let held: { release: () => void }[];

  const git: Git = async (cwd, args) => {
    calls.push({ cwd, args });
    if (args.includes('commit')) logsAtCommit.push([batchLog, archiveLog].map(read));
    if (args.includes('status')) return { ok: true, stdout: status, stderr: '' };
    if (args.includes('push') && pushFails) {
      return { ok: false, stdout: '', stderr: 'rejected: another engine wrote' };
    }
    return { ok: true, stdout: '', stderr: '' };
  };
  const read = (path: string): string => readFileSync(path, 'utf8');
  const run = (write: boolean) => migrateAgents({ root, workRoot, write, lockWaitMs: 0 }, git);
  const changing = (): string[] =>
    calls
      .filter(({ args }) => ['add', 'commit', 'push'].some((verb) => args.includes(verb)))
      .map(({ args }) => args.join(' '));
  const agentsIn = (text: string): (string | undefined)[] =>
    text
      .split('\n')
      .filter((text) => text !== '')
      .map((text) => JSON.parse(text).event)
      .filter((event) => event.type === 'step.started' && event.session !== undefined)
      .map((event) => event.session.agent);
  const reportsIn = (text: string): object[] =>
    text
      .split('\n')
      .filter((text) => text !== '')
      .map((text) => JSON.parse(text).event.claude)
      .filter((claude) => claude !== undefined);

  // The store as a serve left it, made again from nothing: pushed through its one event, with
  // another event or a kept out doc that the state branch lacks when `leave` says so.
  const makeStore = (leave: 'flushed' | 'event' | 'out doc'): void => {
    mkdirSync(join(root, '.foedrum'), { recursive: true });
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${indexPath}${suffix}`, { force: true });
    const store = openSqliteEventStore(indexPath);
    const ordered = eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 6 },
      routeBy: '2026-12-31T00:00:00.000Z',
    });
    store.withTransaction((tx) => {
      tx.append(ordered);
      tx.markPushed({ eventId: 1, commit: 'c'.repeat(40) });
      if (leave === 'event') tx.append(ordered);
      if (leave === 'out doc') {
        tx.keepOutDoc({ batchId: 'b1', stepId: 'plan', attempt: 1, text: '# Plan\n' });
      }
    });
    store.close();
  };

  beforeEach(() => {
    dir = makeTempDir('migrate-agents');
    root = join(dir.path, 'brewery');
    workRoot = join(dir.path, 'work');
    batchLog = join(workRoot, 'state', 'batches', 'b1', 'events.jsonl');
    archiveLog = join(workRoot, 'state', 'archive', '2026-11-01', 'b0', 'events.jsonl');
    indexPath = join(root, '.foedrum', 'index.db');
    for (const [path, text] of [
      [batchLog, BATCH_LOG],
      [archiveLog, ARCHIVE_LOG],
      [
        join(workRoot, 'attempt-settings', 'b1', 'plan', '1.json'),
        JSON.stringify({ apiKeyHelper: HELPER_COMMAND, env: { ANTHROPIC_BASE_URL: ENV_VALUE } }),
      ],
    ] as const) {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
    }
    calls = [];
    logsAtCommit = [];
    status = '';
    pushFails = false;
    held = [];
    makeStore('flushed');
  });
  afterEach(() => {
    for (const lock of held) lock.release();
    dir.remove();
  });

  describe('a dry run', () => {
    it('prints the id ranges with their agent and fact, from the logs of batches and archive', async () => {
      const result = await run(false);

      assert.equal(result.ok, true, result.lines.join('\n'));
      const at = DRY_RUN_LINES.map((printed) => result.lines.indexOf(printed));
      assert.ok(
        at.every((index) => index >= 0),
        result.lines.join('\n'),
      );
      assert.deepEqual(
        at,
        [...at].sort((a, b) => a - b),
      );
    });

    it('prints no setting, session or path of an attempt', async () => {
      const result = await run(false);

      const printed = result.lines.join('\n');
      for (const secret of [HELPER_COMMAND, ENV_VALUE, SESSION, workRoot, 'ANTHROPIC_BASE_URL']) {
        assert.ok(!printed.includes(secret), `${secret} is printed`);
      }
    });

    it('writes nothing: the logs, the store and git stay as they are', async () => {
      writeFileSync(`${indexPath}-wal`, '');
      writeFileSync(`${indexPath}-shm`, '');

      await run(false);

      assert.equal(read(batchLog), BATCH_LOG);
      assert.equal(read(archiveLog), ARCHIVE_LOG);
      for (const suffix of ['', '-wal', '-shm']) {
        assert.ok(existsSync(`${indexPath}${suffix}`), `index.db${suffix} is gone`);
        assert.ok(!existsSync(`${indexPath}${suffix}${MOVED}`));
      }
      assert.deepEqual(changing(), []);
    });

    it('refuses an attempt no fact gives an agent, and says so', async () => {
      writeFileSync(batchLog, `${BATCH_LOG}${started(9, 'b1', 'taste', AFTER)}\n`);

      const result = await run(false);

      assert.equal(result.ok, false);
      assert.match(result.lines.join('\n'), /^refused: .*\bid 9\b/m);
    });
  });

  describe('--write', () => {
    it('gives each started session its agent and strips the login from each report', async () => {
      const result = await run(true);

      assert.equal(result.ok, true, result.lines.join('\n'));
      assert.deepEqual(agentsIn(read(archiveLog)), ['claude_api', 'claude_sub']);
      assert.deepEqual(agentsIn(read(batchLog)), ['claude_api', 'claude_sub']);
      for (const text of [read(archiveLog), read(batchLog)]) {
        assert.ok(!text.includes('apiKeySource'));
        for (const claude of reportsIn(text)) {
          assert.deepEqual(claude, { version: '2.1.301', model: 'claude-sonnet-5-5' });
        }
      }
      for (const printed of DRY_RUN_LINES) assert.ok(result.lines.includes(printed));
    });

    it('commits the rewritten logs in the state worktree, then pushes the state branch', async () => {
      await run(true);

      const state = join(workRoot, 'state');
      const [add, commit, push] = ['add', 'commit', 'push'].map((verb) =>
        calls.findIndex(({ args }) => args.includes(verb)),
      ) as [number, number, number];
      assert.ok(add >= 0 && add < commit && commit < push, JSON.stringify(calls));
      for (const index of [add, commit, push]) assert.equal(calls[index]?.cwd, state);
      assert.ok(calls[push]?.args.includes('foedrum/state'));
      // The logs were written before the commit took them.
      assert.deepEqual(logsAtCommit, [[read(batchLog), read(archiveLog)]]);
      assert.deepEqual(agentsIn(logsAtCommit[0]?.[0] ?? ''), ['claude_api', 'claude_sub']);
      const message = calls[commit]?.args.join(' ') ?? '';
      assert.doesNotMatch(message, /co-authored-by|generated with/i);
    });

    it('moves index.db, its -wal and its -shm aside, once the push is done', async () => {
      writeFileSync(`${indexPath}-wal`, '');
      writeFileSync(`${indexPath}-shm`, '');
      const indexText = readFileSync(indexPath);

      const result = await run(true);

      assert.equal(result.ok, true, result.lines.join('\n'));
      for (const suffix of ['', '-wal', '-shm']) {
        assert.ok(!existsSync(`${indexPath}${suffix}`), `index.db${suffix} is still there`);
        assert.ok(existsSync(`${indexPath}${suffix}${MOVED}`), `index.db${suffix} is not kept`);
      }
      assert.deepEqual(readFileSync(`${indexPath}${MOVED}`), indexText);
    });

    it('leaves the store in place when the push fails, and says so', async () => {
      pushFails = true;

      const result = await run(true);

      assert.equal(result.ok, false);
      assert.match(result.lines.join('\n'), /push/i);
      assert.ok(existsSync(indexPath));
      assert.ok(!existsSync(`${indexPath}${MOVED}`));
    });

    it('works when the Brewery has no drivers folder yet', async () => {
      assert.ok(!existsSync(join(workRoot, 'drivers')));

      const result = await run(true);

      assert.equal(result.ok, true, result.lines.join('\n'));
    });
  });

  describe('--write refuses, and changes nothing, when', () => {
    const refused = async (reason: RegExp): Promise<void> => {
      const result = await run(true);

      assert.equal(result.ok, false, result.lines.join('\n'));
      assert.match(result.lines.join('\n'), reason);
      assert.equal(read(batchLog), BATCH_LOG);
      assert.equal(read(archiveLog), ARCHIVE_LOG);
      assert.ok(existsSync(indexPath));
      assert.ok(!existsSync(`${indexPath}${MOVED}`));
      assert.deepEqual(changing(), []);
    };

    it('a driver holds its lock', async () => {
      held.push(lockDriver(workRoot, { brewery: 'acme/brewery', owner: 'cellar', waitMs: 0 }));

      await refused(/^refused: .*driver/im);
    });

    it('another process holds the state branch’s writer lock', async () => {
      const lock = takeFileLock(join(workRoot, 'state.lock'), 0);
      assert.ok(lock !== undefined);
      held.push(lock);

      await refused(/^refused: .*lock/im);
    });

    it('the store has events the state branch lacks', async () => {
      makeStore('event');

      await refused(/^refused: .*flush/im);
    });

    it('the store keeps an out doc the state branch lacks', async () => {
      makeStore('out doc');

      await refused(/^refused: .*flush/im);
    });

    it('the state worktree has changes', async () => {
      status = ' M batches/b1/events.jsonl\n';

      await refused(/^refused: .*changes/im);
    });

    it('an attempt has no fact that gives its agent', async () => {
      writeFileSync(batchLog, `${BATCH_LOG}${started(9, 'b1', 'taste', AFTER)}\n`);
      const before = read(batchLog);

      const result = await run(true);

      assert.equal(result.ok, false);
      assert.match(result.lines.join('\n'), /^refused: .*\bid 9\b/m);
      assert.equal(read(batchLog), before);
      assert.equal(read(archiveLog), ARCHIVE_LOG);
      assert.ok(existsSync(indexPath));
      assert.deepEqual(changing(), []);
    });
  });
});
