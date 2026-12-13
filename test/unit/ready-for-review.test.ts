// Which draft on the code host is a person's, read from the marks of ready and of a draft that the
// ledger holds (ADR 1818): the command log is the real one on a store in memory.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { personsDraft } from '../../src/engine/ready-for-review.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const pullRequest = 'https://github.com/acme/web/pull/12';
const head = 'a'.repeat(40);
const now = new Date('2026-12-12T09:00:00.000Z');
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'], pullRequests: [pullRequest] }) });

/** A mark of a brief's pull request: made ready, turned into a draft, found a draft, or draftless. */
type Mark = 'ready' | 'draft' | 'held' | 'draftless';

describe('personsDraft (ADR 1818)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const ledger = (batchId: string, effect: string, result: unknown): void =>
    assert.equal(
      log.issue(
        {
          kind: 'record',
          event: eventBuilders['effect.applied']({
            key: effectKey.encode({ batchId, effect }),
            result,
          }),
        },
        now,
      ).kind,
      'accepted',
    );
  /** The batch `batchId` of its own issue, with no brief yet. */
  const batchOf = (batchId: string, issue: number): void =>
    assert.equal(
      log.issue({ kind: 'order', batchId, order: { issue, repo: 'acme/web' } }, now).kind,
      'accepted',
    );
  /** The `n`th merge brief of `batchId`, then the marks of that brief in the order given. */
  const briefed = (batchId: string, n: number, ...marks: Mark[]): void => {
    ledger(batchId, `brief.${n}`, {
      comment: n,
      pullRequest,
      head,
      digest: String(n).repeat(16),
    });
    const counts = { ready: 0, draft: 0 };
    for (const mark of marks) {
      const to = mark === 'ready' ? 'ready' : 'draft';
      counts[to]++;
      const result = { ready: { ready: true }, draft: { draft: true }, held: { held: true } };
      ledger(
        batchId,
        `brief.${n}.${to}.${counts[to]}`,
        mark === 'draftless' ? { draftless: true } : result[mark],
      );
    }
  };
  const personsDraftOf = (batchId = 'web-7'): boolean => personsDraft(log.state(), batchId);

  it('is none while the batch has no merge brief', () => {
    batchOf('web-7', 7);
    // A brief another batch holds, marked ready, is not this batch's.
    batchOf('web-8', 8);
    briefed('web-8', 1, 'ready');
    assert.equal(personsDraftOf('web-7'), false);
  });

  it('is none while its merge brief has no mark: a draft Foedrum opened is its own', () => {
    batchOf('web-7', 7);
    briefed('web-7', 1);
    assert.equal(personsDraftOf(), false);
  });

  it('is a person who holds it once Foedrum marked it ready and it is a draft again', () => {
    batchOf('web-7', 7);
    briefed('web-7', 1, 'ready');
    assert.equal(personsDraftOf(), true);
  });

  it('is none once Foedrum turned it back into a draft after it made it ready', () => {
    batchOf('web-7', 7);
    briefed('web-7', 1, 'ready', 'draft');
    assert.equal(personsDraftOf(), false);
  });

  it('is a person again when it was marked ready a second time after Foedrum turned it back', () => {
    batchOf('web-7', 7);
    briefed('web-7', 1, 'ready', 'draft', 'ready');
    assert.equal(personsDraftOf(), true);
  });

  it('is none when a repository without drafts answered the turn back', () => {
    batchOf('web-7', 7);
    briefed('web-7', 1, 'ready', 'draftless');
    assert.equal(personsDraftOf(), false);
  });

  it('is a person who holds it when a draft mark found it a draft already, though the counts are equal', () => {
    batchOf('web-7', 7);
    briefed('web-7', 1, 'ready', 'held');
    assert.equal(personsDraftOf(), true);
  });

  it('is a person who holds it when a draft mark of an earlier brief found it so, and the latest brief has no mark', () => {
    batchOf('web-7', 7);
    briefed('web-7', 1, 'ready', 'held');
    briefed('web-7', 2);
    assert.equal(personsDraftOf(), true);
  });

  it('is none for a batch whose marks are another batch: the marks are read by batch', () => {
    batchOf('web-7', 7);
    briefed('web-7', 1);
    batchOf('web-8', 8);
    briefed('web-8', 1, 'ready', 'held');
    assert.equal(personsDraftOf('web-7'), false);
    assert.equal(personsDraftOf('web-8'), true);
  });
});
