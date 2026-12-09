// What migrate-agents does on a rerun: logs that need no rewrite, a branch that a failed push left
// ahead of origin, and a settings file that the attempt's own login makes needless to read.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { planMigration } from '../../scripts/migrate-agents/core.ts';
import { migrateAgents } from '../../scripts/migrate-agents.ts';
import type { Git } from '../../scripts/worktrees-clean.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const MOVED = '.before-migrate-agents';
const ordered = eventBuilders['batch.ordered']({
  batchId: 'b1',
  order: { issue: 6 },
  routeBy: '2026-12-31T00:00:00.000Z',
});
// A log with nothing to give an agent to and no report to strip.
const MIGRATED_LOG = `${JSON.stringify({ id: 1, event: ordered })}\n`;

describe('migrateAgents --write on logs that need no rewrite', () => {
  let dir: TempDir;
  let root: string;
  let workRoot: string;
  let indexPath: string;
  let calls: string[][];
  let ahead: string;

  const git: Git = async (_cwd, args) => {
    calls.push(args);
    if (args.includes('rev-list')) return { ok: true, stdout: `${ahead}\n`, stderr: '' };
    return { ok: true, stdout: '', stderr: '' };
  };
  const verbs = (): string[] => calls.map(([verb]) => verb ?? '');

  beforeEach(() => {
    dir = makeTempDir('migrate-agents-rerun');
    root = join(dir.path, 'brewery');
    workRoot = join(dir.path, 'work');
    indexPath = join(root, '.foedrum', 'index.db');
    const log = join(workRoot, 'state', 'batches', 'b1', 'events.jsonl');
    mkdirSync(join(log, '..'), { recursive: true });
    writeFileSync(log, MIGRATED_LOG);
    mkdirSync(join(root, '.foedrum'), { recursive: true });
    const store = openSqliteEventStore(indexPath);
    store.withTransaction((tx) => {
      tx.append(ordered);
      tx.markPushed({ eventId: 1, commit: 'c'.repeat(40) });
    });
    store.close();
    calls = [];
    ahead = '0';
  });
  afterEach(() => {
    for (const suffix of ['', '-wal', '-shm', MOVED])
      rmSync(`${indexPath}${suffix}`, { force: true });
    dir.remove();
  });

  it('commits nothing, and pushes and moves the store aside when the branch is ahead of origin', async () => {
    ahead = '1';

    const result = await migrateAgents({ root, workRoot, write: true, lockWaitMs: 0 }, git);

    assert.equal(result.ok, true, result.lines.join('\n'));
    assert.deepEqual(
      verbs().filter((verb) => verb !== 'status'),
      ['rev-list', 'push'],
    );
    assert.ok(!existsSync(indexPath));
    assert.ok(existsSync(`${indexPath}${MOVED}`));
  });

  it('commits and pushes nothing, and moves the store aside, when the branch is level with origin', async () => {
    const result = await migrateAgents({ root, workRoot, write: true, lockWaitMs: 0 }, git);

    assert.equal(result.ok, true, result.lines.join('\n'));
    assert.deepEqual(
      verbs().filter((verb) => verb !== 'status'),
      ['rev-list'],
    );
    assert.ok(!existsSync(indexPath));
    assert.ok(existsSync(`${indexPath}${MOVED}`));
  });
});

describe('planMigration on a settings file', () => {
  const started = (stepId: string) => ({
    id: stepId === 'a' ? 1 : 3,
    event: eventBuilders['step.started']({
      batchId: 'b1',
      stepId,
      attempt: 1,
      at: '2026-12-08T10:00:00.000Z',
      session: { id: '0f8fad5b-d9cb-469f-a165-709f8fad5b01', worktree: '/w' },
    }),
  });
  const finished = (id: number, stepId: string, apiKeySource: string) => ({
    id,
    event: eventBuilders['step.finished']({
      batchId: 'b1',
      stepId,
      attempt: 1,
      claude: { version: '2', model: 'm', apiKeySource },
    }),
  });
  const text = (...records: object[]): string =>
    `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;

  it('is not asked for when the attempt’s own login names its agent', () => {
    const asked: string[] = [];

    const plan = planMigration({
      files: [
        {
          path: 'batches/b1/events.jsonl',
          text: text(
            started('a'),
            finished(2, 'a', 'apiKeyHelper'),
            started('b'),
            finished(4, 'b', 'none'),
          ),
        },
      ],
      apiKeyHelperSet: ({ stepId }) => {
        asked.push(stepId);
        throw new Error('an attempt settings file is not JSON');
      },
    });

    assert.equal(plan.ok, true);
    assert.deepEqual(asked, []);
  });

  it('is asked for when the attempt’s login names no agent', () => {
    const asked: string[] = [];

    const plan = planMigration({
      files: [
        {
          path: 'batches/b1/events.jsonl',
          text: text(started('a'), finished(2, 'a', 'oauth')),
        },
      ],
      apiKeyHelperSet: ({ stepId }) => {
        asked.push(stepId);
        return true;
      },
    });

    assert.equal(plan.ok, true);
    assert.deepEqual(asked, ['a']);
  });
});
