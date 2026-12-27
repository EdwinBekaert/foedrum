// The mark of `foedrum resume` while runResume reads and folds the store: begun before the events are
// read, and cleared before the line that says there is nothing to resume.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { runResume } from '../../src/cli/resume.ts';
import type { WaitMark } from '../../src/cli/wait-mark.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { claudeOnDisk } from '../helpers/session-agent.ts';

const cwd = join(sep, 'brewery');

/** A store of one batch, 12-1, that never ran a brewer, and what is done to it and the mark, in order. */
const traced = () => {
  const log: string[] = [];
  const inner = openSqliteEventStore(':memory:');
  inner.withTransaction((tx) =>
    tx.append(eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } })),
  );
  const store: EventStore = {
    ...inner,
    eventsAfter: (id) => {
      log.push('read');
      return inner.eventsAfter(id);
    },
  };
  const mark: WaitMark = async <T>(_words: string, call: () => Promise<T>): Promise<T> => {
    log.push('begin');
    try {
      return await call();
    } finally {
      log.push('end');
    }
  };
  const shell = (marked: boolean) => ({
    cwd,
    ...(marked ? { mark } : {}),
    openStore: () => store,
    setup: () => assert.fail('nothing is resumed'),
    worktrees: () => assert.fail('nothing is resumed'),
    ...claudeOnDisk,
    sessionFound: () => assert.fail('nothing is resumed'),
    writeSettings: () => assert.fail('nothing is resumed'),
    writeSystemPrompt: () => assert.fail('nothing is resumed'),
    terminal: { tty: true },
    env: {},
    platform: 'linux' as const,
    claude: () => assert.fail('nothing is resumed'),
    now: () => new Date('2026-12-09T10:00:00.000Z'),
    heartbeat: () => assert.fail('nothing is resumed'),
    say: () => assert.fail('nothing is resumed'),
    pid: 4242,
    running: () => assert.fail('nothing is resumed'),
  });
  return { log, shell };
};

describe('foedrum resume, with a mark', () => {
  it('reads and folds the events under the mark, which ends before the answer', async () => {
    const { log, shell } = traced();
    const result = await runResume({ batch: '12-1' }, shell(true));
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /is ordered: no step of it has run yet/);
    assert.deepEqual(log, ['begin', 'read', 'end']);
  });

  it('answers the same without a mark: regression test', async () => {
    const marked = traced();
    const plain = traced();
    const withMark = await runResume({ batch: '12-1' }, marked.shell(true));
    const without = await runResume({ batch: '12-1' }, plain.shell(false));
    assert.deepEqual(plain.log, ['read']);
    assert.deepEqual(withMark, without);
  });
});
