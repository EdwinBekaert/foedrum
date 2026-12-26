// An event log can hold a program's report on step.finished under `claude`: every reading of a
// stored event takes it as `program`.

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { mergeLogs, planFlush, StateBranchStopError } from '../../src/engine/state-branch.ts';
import { eventBuilders } from '../helpers/events.ts';
import { claude, crashed as outcome, plan } from '../helpers/session-events.ts';

const finished = eventBuilders['step.finished']({ ...plan(1), outcome, program: claude });
const bare = eventBuilders['step.finished']({ ...plan(1), outcome });
const old = { ...bare, claude };
const path = 'batches/b1/events.jsonl';
const line = (id: number, event: unknown): string => `${JSON.stringify({ id, event })}\n`;

describe('a stored step.finished that holds the report as claude', () => {
  it('replays as the report under program', () => {
    const store = openSqliteEventStore(':memory:');
    store.replay([old]);
    assert.deepStrictEqual(store.eventsAfter(0), [{ id: 1, event: finished }]);
    store.close();
  });

  it('is read from a store that already holds it', () => {
    let db: DatabaseSync | undefined;
    const store = openSqliteEventStore(':memory:', {
      openDatabase: (file, settings) => {
        db = new DatabaseSync(file, settings);
        return db;
      },
    });
    db?.prepare('INSERT INTO events (type, body) VALUES (?, ?)').run(
      'step.finished',
      JSON.stringify(old),
    );
    assert.deepStrictEqual(store.eventsAfter(0), [{ id: 1, event: finished }]);
    store.close();
  });

  it('is read from the state branch', () => {
    assert.deepStrictEqual(mergeLogs([{ path, text: line(1, old) }]), [{ id: 1, event: finished }]);
  });

  it('is the same event as this engine’s own when a crashed flush left it on the branch', () => {
    const [file] = planFlush(new Map([[path, line(1, old)]]), [{ id: 1, event: finished }], 0);
    assert.equal(file?.text, line(1, finished));
  });

  it('stays refused beside program, on another event and when it is no report', () => {
    const scheduled = eventBuilders['step.scheduled']({
      ...plan(1),
      deadlineAt: '2026-10-22T13:00:00.000Z',
    });
    for (const event of [
      { ...finished, claude },
      { ...scheduled, claude },
      { ...bare, claude: { version: '2.1.301' } },
    ]) {
      assert.throws(
        () => mergeLogs([{ path, text: line(1, event) }]),
        (error) => error instanceof StateBranchStopError && /claude/.test(error.message),
      );
    }
  });
});
