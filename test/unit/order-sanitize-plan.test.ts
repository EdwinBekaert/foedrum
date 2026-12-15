// The stop before Foedrum's edits (ADR 1729): the gate tells the driver what it is about to edit before
// it edits anything, and the driver parks the batch on it, so a driver that ends between an edit and
// the stop still shows the text as it was; the stop is written again once the edits are done. Plain
// data, a fake sanitizer and a fake edit for the gate; an in-memory store and a fake gate for the driver.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  type CleanedPart,
  createOrderSecretGate,
  ORDER_CLEANED_QUESTION,
  type OrderEdit,
  type OrderPartText,
  type OrderSanitizer,
  type OrderSecretGate,
  type Sanitized,
} from '../../src/engine/order-secrets.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { type CheckedPart, MOST_ORDER_SECRETS } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { INJECTION, REASON } from '../helpers/order-cleaning.ts';
import {
  checkedAt,
  commentPart,
  commentText,
  issuePart,
  issueText,
  minute,
} from '../helpers/order-secrets.ts';

const PLANTED = `Looks good.\n${INJECTION}\nThe button is blue.`;
const CLEANED = 'Looks good.\nThe button is blue.';
const EDITED_AT = minute(30);

const batch = fold([
  eventBuilders['batch.ordered']({ batchId: 'app-7', order: { issue: 7, repo: 'acme/app' } }),
]).batches.get('app-7');
assert.ok(batch !== undefined);

/** The gate over `parts`, which cleans each comment in `cleans` and records what happened in order. */
const gateOver = (
  parts: readonly OrderPartText[],
  cleans: readonly number[],
  later: readonly OrderPartText[] = parts,
  reason = REASON,
) => {
  const calls: string[] = [];
  const told: { cleaned: readonly CleanedPart[]; more: number; passed: readonly CheckedPart[] }[] =
    [];
  let reads = 0;
  const sanitize: OrderSanitizer = async (asked) =>
    asked.map(
      ({ part }): Sanitized =>
        part.what === 'comment' && cleans.includes(part.comment)
          ? { part, unchanged: false, text: CLEANED, reason }
          : { part, unchanged: true },
    );
  const edit: OrderEdit = async (_batch, part) => {
    calls.push(part.what === 'comment' ? `edit ${part.comment}` : 'edit issue');
    return { kind: 'edited', at: EDITED_AT };
  };
  const gate = createOrderSecretGate({
    parts: async () => [...(reads++ === 0 ? parts : later)],
    commits: async () => new Set(),
    sanitize,
    edit,
  });
  const planned = (
    cleaned: readonly CleanedPart[],
    more: number,
    passed: readonly CheckedPart[],
  ) => {
    calls.push('planned');
    told.push({ cleaned, more, passed });
  };
  return { gate, planned, calls, told };
};

describe('the gate of a claimed issue: what it tells before it edits', () => {
  it('tells the parts it is about to edit as they stand, and the parts that need no edit, before the first edit', async () => {
    const { gate, planned, calls, told } = gateOver(
      [
        issueText('Title\nBody.', minute(1)),
        commentText(501, PLANTED, minute(5)),
        commentText(502, 'Me too.', minute(6)),
        commentText(503, PLANTED, minute(7), 'trent'),
      ],
      [501, 503],
    );
    await gate(batch, [], undefined, planned);
    assert.deepStrictEqual(calls, ['planned', 'edit 501', 'edit 503']);
    assert.deepStrictEqual(told, [
      {
        cleaned: [
          {
            part: commentPart(501),
            by: 'mallory',
            at: minute(5),
            before: PLANTED,
            after: CLEANED,
            reason: REASON,
          },
          {
            part: commentPart(503),
            by: 'trent',
            at: minute(7),
            before: PLANTED,
            after: CLEANED,
            reason: REASON,
          },
        ],
        more: 0,
        passed: [checkedAt(issuePart, minute(1)), checkedAt(commentPart(502), minute(6))],
      },
    ]);
  });

  it('tells the first parts and counts the rest, though it edits every one', async () => {
    const ids = Array.from({ length: MOST_ORDER_SECRETS + 2 }, (_, at) => 601 + at);
    const { gate, planned, calls, told } = gateOver(
      ids.map((id) => commentText(id, PLANTED, minute(5))),
      ids,
    );
    await gate(batch, [], undefined, planned);
    assert.equal(told[0]?.cleaned.length, MOST_ORDER_SECRETS);
    assert.equal(told[0]?.more, 2);
    assert.deepStrictEqual(told[0]?.passed, []);
    assert.equal(calls.length, 1 + ids.length);
  });

  it('tells nothing when the sanitizer changed no part', async () => {
    const { gate, planned, calls } = gateOver([commentText(501, 'Me too.', minute(5))], []);
    const scan = await gate(batch, [], undefined, planned);
    assert.equal(scan.kind, 'clear');
    assert.deepStrictEqual(calls, []);
  });

  it('edits nothing when it is told to stop before them: what planned throws ends the gate', async () => {
    const { gate, calls } = gateOver([commentText(501, PLANTED, minute(5))], [501]);
    const refuses = () => {
      throw new Error('the stop could not be recorded');
    };
    await assert.rejects(gate(batch, [], undefined, refuses), /the stop could not be recorded/);
    assert.deepStrictEqual(calls, []);
  });
});

describe('the gate of a claimed issue: a part it will not edit', () => {
  it('fails when the sanitizer gives no reason for a part it changed, and edits nothing', async () => {
    const { gate, calls } = gateOver([commentText(501, PLANTED, minute(5))], [501], undefined, ' ');
    await assert.rejects(gate(batch, []), /comment 501/);
    assert.deepStrictEqual(calls, []);
  });

  it('fails when a part is gone when the gate reads it again, and edits nothing', async () => {
    const { gate, calls } = gateOver(
      [commentText(501, PLANTED, minute(5)), commentText(502, PLANTED, minute(6))],
      [501, 502],
      [commentText(501, PLANTED, minute(5))],
    );
    await assert.rejects(gate(batch, []), /comment 502 changed while the sanitizer ran/);
    assert.deepStrictEqual(calls, []);
  });

  it('fails when a part has its text and a later time when the gate reads it again, and edits nothing', async () => {
    const { gate, calls } = gateOver(
      [commentText(501, PLANTED, minute(5))],
      [501],
      [commentText(501, PLANTED, minute(20))],
    );
    await assert.rejects(gate(batch, []), /comment 501 changed while the sanitizer ran/);
    assert.deepStrictEqual(calls, []);
  });

  it('fails when a part has its time and another text when the gate reads it again, and edits nothing', async () => {
    const { gate, calls } = gateOver(
      [commentText(501, PLANTED, minute(5))],
      [501],
      [commentText(501, 'Edited meanwhile.', minute(5))],
    );
    await assert.rejects(gate(batch, []), /comment 501 changed while the sanitizer ran/);
    assert.deepStrictEqual(calls, []);
  });
});

describe('the driver: the stop before the edits', () => {
  const t0 = new Date('2026-11-10T12:00:00.000Z');
  const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });
  const batchId = 'app-7';
  const by = { by: 'maintainer', via: 'terminal' } as const;
  let store: EventStore;
  let log: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    const order = { kind: 'order', batchId, order: { issue: 7, repo: 'acme/app' } } as const;
    assert.equal(log.issue(order, t0).kind, 'accepted');
    const route = {
      kind: 'route',
      batchId,
      recipe: 'pint',
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(log.issue(route, t0).kind, 'accepted');
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const open = async (orderSecrets: OrderSecretGate) => {
    const started: AttemptRef[] = [];
    const runner: BrewerRunner = {
      start: ({ ref }) => {
        started.push(ref);
        return { ended: new Promise<AttemptEnd>(() => {}), stop: () => {} };
      },
      progress: () => undefined,
    };
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      orderSecrets,
    });
    drivers.push(driver);
    return { driver, started };
  };
  const reasonOf = (driver: Driver) => {
    const lane = driver.state().batches.get(batchId)?.lane;
    assert.ok(lane?.kind === 'stuck', `${lane?.kind}`);
    assert.ok(lane.reason.kind === 'sanitize', lane.reason.kind);
    return lane.reason;
  };
  const stops = () =>
    store
      .eventsAfter(0)
      .filter(({ event }) => event.type === 'batch.stuck' && event.reason.kind === 'sanitize');

  const cleanedPart: CleanedPart = {
    part: commentPart(501),
    by: 'mallory',
    at: minute(4),
    before: PLANTED,
    after: CLEANED,
    reason: REASON,
  };
  const passed = [checkedAt(issuePart, minute(1))];

  it('parks the batch on the text it is about to edit, and writes the stop again once the edits are done', async () => {
    let seen: ReturnType<typeof reasonOf> | undefined;
    const { driver, started } = await open(async (_batch, _checked, _signal, planned) => {
      planned?.([cleanedPart], 0, passed);
      seen = reasonOf(driver);
      const edited = { ...cleanedPart, at: EDITED_AT };
      return {
        kind: 'cleaned',
        cleaned: [edited],
        more: 0,
        checked: [...passed, checkedAt(commentPart(501), EDITED_AT)],
      };
    });
    await driver.tick();
    assert.deepStrictEqual(started, []);
    // Before the edits were done, the stop held the lines as they were, and what passed already.
    assert.deepStrictEqual(seen?.cleaning, {
      parts: [
        {
          part: commentPart(501),
          by: 'mallory',
          before: [INJECTION],
          after: [],
          reason: REASON,
        },
      ],
      more: 0,
      checked: passed,
    });
    // Once they were done, it also held the edited part as it stands.
    assert.deepStrictEqual(reasonOf(driver).cleaning?.checked, [
      ...passed,
      checkedAt(commentPart(501), EDITED_AT),
    ]);
    assert.equal(stops().length, 2);
  });

  it('leaves the batch parked on the text as it was when an edit failed, and a continue records what passed', async () => {
    let calls = 0;
    const { driver, started } = await open(async (_batch, _checked, _signal, planned) => {
      calls++;
      if (calls === 1) {
        planned?.([cleanedPart], 0, passed);
        throw new Error('GitHub answered 502 to editing the comment 501 of acme/app');
      }
      return { kind: 'clear', checked: [] };
    });
    await driver.tick();
    assert.deepStrictEqual(started, []);
    const cleaning = reasonOf(driver).cleaning;
    assert.ok(JSON.stringify(cleaning).includes(INJECTION));
    assert.deepStrictEqual(cleaning?.checked, passed);
    const answer = {
      kind: 'answer',
      batchId,
      ...by,
      answers: [{ q: ORDER_CLEANED_QUESTION, answer: 'continue' }],
    } as const;
    assert.equal(log.issue(answer, t0).kind, 'accepted');
    await driver.tick();
    assert.equal(started.length, 1);
    const recorded = store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'order.checked' ? event.parts : []));
    assert.deepStrictEqual(recorded, passed);
  });

  it('edits nothing when the stop on it cannot be recorded', async () => {
    let edited = false;
    const { driver } = await open(async (_batch, _checked, _signal, planned) => {
      // The engineer ended the batch while the sanitizer ran: no stop can be recorded on it.
      assert.equal(log.issue({ kind: 'cancel', batchId, ...by }, t0).kind, 'accepted');
      planned?.([cleanedPart], 0, passed);
      edited = true;
      return { kind: 'clear', checked: [] };
    });
    await driver.tick();
    assert.equal(edited, false);
    assert.equal(driver.state().batches.get(batchId)?.lane.kind, 'cancelled');
  });
});
