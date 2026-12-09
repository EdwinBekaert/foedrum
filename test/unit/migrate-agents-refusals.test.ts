// Refusals of migrate-agents that the core tests and the shell tests leave out: a log line that
// is JSON but no record, and a store that was never pushed.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { planMigration } from '../../scripts/migrate-agents/core.ts';
import { migrateAgents } from '../../scripts/migrate-agents.ts';
import type { Git } from '../../scripts/worktrees-clean.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const NO_SETTINGS = () => undefined;

describe('planMigration on a line that is JSON but no record', () => {
  const refusal = (text: string): string => {
    const plan = planMigration({
      files: [{ path: 'events.jsonl', text }],
      apiKeyHelperSet: NO_SETTINGS,
    });
    assert.equal(plan.ok, false);
    return plan.ok ? '' : plan.reason;
  };

  it('refuses a line with no id, an id that is text, no event, or an event that is no object', () => {
    for (const record of [
      { event: {} },
      { id: '1', event: {} },
      { id: 1 },
      { id: 1, event: 'x' },
      { id: 1, event: [] },
    ]) {
      assert.match(
        refusal(JSON.stringify(record)),
        /events\.jsonl line 1\b/,
        JSON.stringify(record),
      );
    }
  });

  it('refuses a line that is JSON but no object', () => {
    for (const text of ['[]', '7', 'null']) {
      assert.match(refusal(text), /events\.jsonl line 1\b/, text);
    }
  });

  it('takes a record with an id and an event object', () => {
    const plan = planMigration({
      files: [{ path: 'events.jsonl', text: `${JSON.stringify({ id: 1, event: {} })}\n` }],
      apiKeyHelperSet: NO_SETTINGS,
    });

    assert.deepEqual(plan, { ok: true, files: [], lines: [] });
  });
});

describe('migrateAgents on a store that was never pushed', () => {
  let dir: TempDir;
  const git: Git = async () => ({ ok: true, stdout: '', stderr: '' });

  beforeEach(() => {
    dir = makeTempDir('migrate-agents-refusals');
  });
  afterEach(() => dir.remove());

  it('refuses a write, as the state branch lacks the events the store holds', async () => {
    const root = join(dir.path, 'brewery');
    const workRoot = join(dir.path, 'work');
    mkdirSync(join(root, '.foedrum'), { recursive: true });
    mkdirSync(join(workRoot, 'state'), { recursive: true });
    writeFileSync(join(workRoot, 'state', 'events.jsonl'), '');
    const store = openSqliteEventStore(join(root, '.foedrum', 'index.db'));
    store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({
          batchId: 'b1',
          order: { issue: 6 },
          routeBy: '2026-12-31T00:00:00.000Z',
        }),
      );
    });
    store.close();

    const result = await migrateAgents({ root, workRoot, write: true, lockWaitMs: 0 }, git);

    assert.equal(result.ok, false);
    assert.match(result.lines.join('\n'), /^refused: .*flush/m);
  });
});
