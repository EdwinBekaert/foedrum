// What a cancel's release owes the target issue and its Brewery issue (ADR 0466), where the intake
// label is not there to take off or the release was done before the cancel took it off.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { claimEffects, type IssueMarks } from '../../src/engine/claim-effects.ts';
import { claimStandingOf } from '../../src/engine/claim-orders.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverNotice, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type Claimant, claimLabel } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';

const repo = 'acme/web';
const now = new Date('2026-10-16T09:00:00.000Z');
const alice: Claimant = { brewery: 'alice/brewery', login: 'alice' };
const intakeLabel = 'foedrum:brew';
const recipes = fakeRecipes({});
const record = JSON.stringify({ brewery: alice.brewery, issue: 7, claimedAt: now.toISOString() });

describe('a cancel released', () => {
  let store: EventStore;
  let log: CommandLog;
  let github: FakeGitHub;
  let notices: DriverNotice[];
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    github = fakeGitHub();
    github.setRef(repo, 7, record);
    notices = [];
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const open = async (label: string): Promise<Driver> => {
    const marks: IssueMarks = github.marks(alice.login);
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: claimEffects({
        claimant: alice,
        marks,
        claims: github.host,
        intakeLabel: () => label,
      }),
      report: (notice) => notices.push(notice),
    });
    drivers.push(driver);
    return driver;
  };
  const issue = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const order = (): void => issue({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo } });
  const cancel = (): void =>
    issue({ kind: 'cancel', batchId: 'web-7', by: 'ann', via: 'terminal' });
  const marks = () => github.issue(repo, 7);

  it('leaves the labels of a repository without an intake label, and still releases the claim', async () => {
    marks().labels.push('bug');
    order();
    const driver = await open('');
    await driver.tick();
    cancel();
    await driver.tick();
    assert.deepStrictEqual(marks().labels, ['bug']);
    assert.equal(github.calls.get('removeLabel'), 1, 'only the claim label went');
    assert.deepStrictEqual(store.findEffect({ batchId: 'web-7', effect: 'release.intake' }), {
      result: null,
    });
    assert.equal(github.refs.has(`${repo}#7`), false);
    assert.deepStrictEqual(notices, []);
  });

  describe('before ADR 0466, with its claim ref released already', () => {
    // The release as it was: the claim label, its comment and the ref, with no intake label taken
    // off and no Brewery issue closed.
    const releasedBefore = async (): Promise<number> => {
      order();
      const first = await open(intakeLabel);
      await first.tick();
      first.close();
      cancel();
      for (const [effect, result] of [
        ['release.label', null],
        ['release.comment', 2],
        ['release.ref', 'released'],
      ] as const) {
        store.withTransaction((tx) => tx.recordEffect({ batchId: 'web-7', effect }, result));
      }
      github.refs.delete(`${repo}#7`);
      marks().labels.splice(0, marks().labels.length, intakeLabel);
      return github.opened(alice.brewery)[0]?.number ?? 0;
    };

    it('owes no intake label to take off and no Brewery issue to close', async () => {
      const made = await releasedBefore();
      const driver = await open(intakeLabel);
      await driver.tick();
      assert.deepStrictEqual(marks().labels, [intakeLabel]);
      assert.equal(github.issue(alice.brewery, made).state, 'open');
      assert.equal(github.issue(alice.brewery, made).comments.length, 0);
      assert.equal(github.calls.get('setIssueState'), undefined);
      assert.equal(store.findEffect({ batchId: 'web-7', effect: 'release.intake' }), undefined);
      assert.equal(store.findEffect({ batchId: 'web-7', effect: 'release.order' }), undefined);
      assert.deepStrictEqual(notices, []);
    });

    it('is a released claim, and a later batch of the issue reopens the Brewery issue it left', async () => {
      const made = await releasedBefore();
      const batch = log.state().batches.get('web-7');
      assert.ok(batch !== undefined);
      assert.equal(claimStandingOf(log.state(), batch, repo), 'released');
      github.setRef(repo, 7, record);
      issue({
        kind: 'order_again',
        batchId: 'web-7-2',
        order: { issue: 7, repo },
        by: 'ann',
        via: 'terminal',
      });
      const driver = await open(intakeLabel);
      await driver.tick();
      assert.equal(github.opened(alice.brewery).length, 1, 'no second Brewery issue');
      assert.equal(github.issue(alice.brewery, made).state, 'open');
      assert.deepStrictEqual(store.findEffect({ batchId: 'web-7-2', effect: 'order.reopen' }), {
        result: null,
      });
      assert.ok(marks().labels.includes(claimLabel));
      assert.deepStrictEqual(notices, []);
    });
  });
});
