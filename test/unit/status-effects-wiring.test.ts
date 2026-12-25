// What `statusEffects` hands the status comment's text that shows only in some of its lines: the
// link to the plan comment, and a claimed batch's Brewery issue. A driver over an in-memory store
// and a fake comments host; nothing reaches GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import {
  type StatusComments,
  type StatusEffectsOptions,
  statusEffects,
} from '../../src/engine/status-comment.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const at = '2026-10-18T09:00:00.000Z';
const brewery = 'alice/brewery';
const recipes = fakeRecipes({ nip: fakeRecipe({ steps: ['plan', 'brew'] }) });

type Issue = (command: Parameters<CommandLog['issue']>[0]) => void;

/** The status comment a driver posts once `arrange` has run over an empty store. */
const posted = async (
  arrange: (issue: Issue, store: EventStore) => void,
  given: Pick<StatusEffectsOptions, 'stateBranchUrl' | 'planComment'> = {},
): Promise<string> => {
  const store = openSqliteEventStore(':memory:');
  const bodies: string[] = [];
  const comments: StatusComments = {
    find: async () => undefined,
    read: async () => undefined,
    create: async (_repo, _issue, body) => bodies.push(body),
    edit: async () => 'gone',
  };
  const now = new Date(at);
  try {
    const log = createCommandLog({ store, recipes });
    arrange((command) => {
      const decision = log.issue(command, now);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    }, store);
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: statusEffects({ brewery, comments, recipes, clock: () => now, ...given }),
      report: () => undefined,
    });
    try {
      await driver.applyEffects();
    } finally {
      driver.close();
    }
  } finally {
    store.close();
  }
  return bodies[0] ?? assert.fail('no status comment');
};

const started = (issue: Issue, batchId: string): void => {
  issue({ kind: 'route', batchId, recipe: 'nip', reason: 'label', source: 'label' });
  issue({
    kind: 'record',
    event: eventBuilders['step.started']({ at, batchId, stepId: 'plan', attempt: 1 }),
  });
};

describe('statusEffects: what it hands the text of the status comment', () => {
  it("links the plan comment the driver knows beside the plan's out doc: regression test", async () => {
    const planComment = 'https://github.example/alice/brewery/issues/7#issuecomment-41';
    const output = {
      status: 'done',
      summary: 'Planned',
      assumptions: ['Kept the flag'],
      subOrders: [
        {
          id: 'one',
          title: 'One',
          repo: 'alice/web',
          size: { lines: 10, mechanism: 'a flag' },
          doneWhen: ['a test passes'],
          touches: [{ path: 'src' }],
          recipe: 'nip',
          why: 'small',
          ready: true,
        },
      ],
    };
    const asked: string[] = [];
    const body = await posted(
      (issue) => {
        issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
        started(issue, '7-1');
        const ending = { kind: 'succeeded', output } as const;
        issue({ kind: 'finish', batchId: '7-1', stepId: 'plan', attempt: 1, ending });
      },
      {
        stateBranchUrl: 'https://github.example/alice/brewery/blob/foedrum/state',
        planComment: (_state, batchId) => {
          asked.push(batchId);
          return planComment;
        },
      },
    );
    assert.ok(body.includes(`; [plan comment](<${planComment}>)`), body);
    assert.deepEqual([...new Set(asked)], ['7-1']);
  });

  it("names a claimed batch's session by its Brewery issue, not the target's: regression test", async () => {
    const body = await posted((issue, store) => {
      issue({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: 'alice/web' } });
      store.withTransaction((tx) =>
        tx.recordEffect({ batchId: 'web-7', effect: 'order.issue' }, 20),
      );
      started(issue, 'web-7');
      store.withTransaction((tx) =>
        tx.append(
          eventBuilders['batch.stuck']({
            at,
            batchId: 'web-7',
            reason: { kind: 'waiting_for_session', stepId: 'plan' },
            options: ['retry', 'cancel'],
            remindAt: at,
          }),
        ),
      );
    });
    assert.match(body, /waits for its session: run `foedrum brew 20 --take` in a terminal/);
  });
});
