// A stocktake batch's first attempt reads the last stocktake of the repository: the
// findings file the audits branch holds, whose commit is resolved in the repository's own clone before
// it is used and whose open findings are recorded with it, once, so every attempt and every retry
// rechecks the same ones. What cannot be rechecked (no file, a file that is not the repository's, a
// commit that is not 12 hexadecimal characters or that the clone does not hold, a clone that cannot
// resolve) never stops the stocktake: it takes stock in full, as it did before. The real default
// recipe on a fake runner and fake worktrees: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ReportFinding } from '../../src/engine/stocktake.ts';
import { earlierRecorded } from '../../src/engine/stocktake-record.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { type FakeWorktrees, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const now = new Date('2026-12-15T12:00:00.000Z');
const TIP = '1'.repeat(40);
const SHORT = 'abcdef012345';
const EARLIER = [SHORT, '6789'.repeat(7)].join('');

const recipes = (() => {
  const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded.recipes;
})();

const finding = (
  more: Partial<ReportFinding> = {},
): ReportFinding & { recipe: string; step: string } => ({
  recipe: 'stocktake',
  step: 'security',
  lens: 'diff/security',
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what: 'a wait with no deadline',
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
  refuted: false,
  fixed: false,
  reason: 'no check before it',
  ...more,
});

/** A findings file as the last stocktake of the repository wrote it, its commit named `commit`. */
const fileOf = (
  findings: readonly ReportFinding[],
  { commit = SHORT, ...more }: { commit?: string; repo?: string } = {},
): string =>
  JSON.stringify({
    repo: 'acme/web',
    recipes: { stocktake: { commit, lenses: ['diff/security'] } },
    findings,
    ...more,
  });

describe('a stocktake batch reads the last stocktake of its repository at its first attempt (ADR 1881a)', () => {
  let store: EventStore;
  let intake: CommandLog;
  const drivers: Driver[] = [];
  const started: AttemptRef[] = [];
  const running = new Map<string, (end: AttemptEnd) => void>();
  let app: FakeWorktrees;
  let web: FakeWorktrees;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    intake = createCommandLog({ store, recipes });
    assert.equal(
      intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now).kind,
      'accepted',
    );
    const route = {
      kind: 'route',
      batchId: 'b1',
      recipe: 'stocktake',
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(intake.issue(route, now).kind, 'accepted');
    app = fakeWorktrees({ root: 'app-attempts', baseTip: () => TIP, resolveCommit: () => EARLIER });
    web = fakeWorktrees({
      root: 'web-attempts',
      baseTip: () => TIP,
      resolveCommit: (name) => (name === SHORT ? EARLIER : undefined),
    });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
    started.length = 0;
    running.clear();
  });

  const runner: BrewerRunner = {
    start: ({ ref }: AttemptStart) => {
      started.push(ref);
      const ended = new Promise<AttemptEnd>((resolve) =>
        running.set(attemptKey.encode(ref), resolve),
      );
      return { ended, stop: () => {} };
    },
    progress: () => ({ lastProgressAt: now, turnsWithoutProgress: 0 }),
  };

  /** The driver for the order `acme/web`, whose last stocktake's findings file reads as `earlier`. */
  const open = async (
    earlier: string | undefined,
    options: Partial<DriverOptions> = {},
    asked: string[] = [],
  ) => {
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      reads: () => true,
      stocktake: {
        orderText: async () => 'acme/web\n',
        earlierText: async (repo) => {
          asked.push(repo);
          return earlier;
        },
      },
      worktrees: [
        { repo: 'acme/app', base: 'origin/main', manager: app },
        { repo: 'acme/web', base: 'origin/main', manager: web },
      ],
      ...options,
    });
    drivers.push(driver);
    return driver;
  };

  const recorded = (driver: Driver) => earlierRecorded(driver.state(), 'b1');
  const lensSteps = () => started.filter(({ stepId }) => stepId !== 'refute');

  it('records the commit the clone resolved for the file’s 12 characters, and the findings still open', async () => {
    const stays = finding({ what: 'WHAT-open' });
    const driver = await open(
      fileOf([
        stays,
        finding({ what: 'WHAT-refuted', refuted: true }),
        finding({ what: 'WHAT-fixed', fixed: true }),
      ]),
    );
    await driver.drive();
    assert.deepEqual(recorded(driver), { commit: EARLIER, findings: [stays] });
    assert.equal(lensSteps().length, 6, 'the six Stocktakers start');
  });

  it('asks only the clone of the repository the order names, with the 12 characters and nothing else', async () => {
    const driver = await open(fileOf([finding()]));
    await driver.drive();
    assert.deepEqual(web.resolved, [SHORT]);
    assert.deepEqual(app.resolved, []);
  });

  it('asks for the findings file of the repository the order names', async () => {
    const asked: string[] = [];
    const driver = await open(fileOf([finding()]), {}, asked);
    await driver.drive();
    assert.deepEqual(asked, ['acme/web']);
  });

  it('still reads the repository at the tip recorded when the batch started, never at the earlier commit', async () => {
    const driver = await open(fileOf([finding()]));
    await driver.drive();
    const read = web.calls.flatMap((call) => (call.kind === 'fromCommit' ? [call.sha] : []));
    assert.ok(read.length > 0, 'a step read the repository');
    assert.ok(
      read.every((sha) => sha === TIP),
      read.join(', '),
    );
  });

  it('reads the file and resolves the commit once, whatever retries follow, and keeps the same findings', async () => {
    const asked: string[] = [];
    const driver = await open(fileOf([finding({ what: 'WHAT-open' })]), {}, asked);
    await driver.drive();
    const first = recorded(driver);
    running.get(attemptKey.encode({ batchId: 'b1', stepId: 'security', attempt: 1 }))?.({
      ending: { kind: 'failed', retryable: true, reason: 'claude crashed' },
    });
    await driver.drive();
    assert.ok(
      started.some(({ stepId, attempt }) => stepId === 'security' && attempt === 2),
      'security runs again',
    );
    assert.deepEqual(asked, ['acme/web']);
    assert.deepEqual(web.resolved, [SHORT]);
    assert.deepEqual(recorded(driver), first);
  });

  it('records no earlier stocktake, and takes stock in full, when the repository has no findings file', async () => {
    const driver = await open(undefined);
    await driver.drive();
    assert.equal(recorded(driver), undefined);
    assert.deepEqual(web.resolved, []);
    assert.equal(lensSteps().length, 6);
  });

  it('records the earlier stocktake with no finding when all its findings are refuted or fixed', async () => {
    const driver = await open(
      fileOf([finding({ refuted: true }), finding({ what: 'WHAT-fixed', fixed: true })]),
    );
    await driver.drive();
    assert.deepEqual(recorded(driver), { commit: EARLIER, findings: [] });
  });

  for (const name of [
    '--upload-pack=x',
    '',
    'abcdef01234',
    'abcdef0123456',
    'abcdef01234g',
    'abcdef012345\n',
    '../../etc/passwd',
    'HEAD',
    EARLIER,
  ]) {
    it(`never asks git for the commit ${JSON.stringify(name)}, which is not 12 hexadecimal characters, and takes stock in full`, async () => {
      const driver = await open(fileOf([finding()], { commit: name }));
      await driver.drive();
      assert.deepEqual(web.resolved, []);
      assert.equal(recorded(driver), undefined);
      assert.equal(lensSteps().length, 6);
    });
  }

  it('takes stock in full when the file is of another repository', async () => {
    const driver = await open(fileOf([finding()], { repo: 'acme/app' }));
    await driver.drive();
    assert.deepEqual([web.resolved, app.resolved], [[], []]);
    assert.equal(recorded(driver), undefined);
    assert.equal(lensSteps().length, 6);
  });

  for (const [why, text] of [
    ['is no JSON', 'not json {'],
    ['is another kind of JSON', '[]'],
    ['holds a finding with no line', fileOf([{ ...finding(), line: undefined } as never])],
    ['holds a finding with no step', fileOf([{ ...finding(), step: undefined } as never])],
  ] as const) {
    it(`takes stock in full when the findings file ${why}`, async () => {
      const driver = await open(text);
      await driver.drive();
      assert.equal(recorded(driver), undefined);
      assert.equal(lensSteps().length, 6);
    });
  }

  it('takes stock in full when the clone holds no commit of that name', async () => {
    web = fakeWorktrees({
      root: 'web-attempts',
      baseTip: () => TIP,
      resolveCommit: () => undefined,
    });
    const driver = await open(fileOf([finding()]));
    await driver.drive();
    assert.deepEqual(web.resolved, [SHORT]);
    assert.equal(recorded(driver), undefined);
    assert.equal(lensSteps().length, 6);
  });

  it('takes stock in full when the clone cannot resolve a commit name at all', async () => {
    const { resolveCommit: _cannot, resolved: _none, ...cannot } = web;
    const driver = await open(fileOf([finding()]), {
      worktrees: [{ repo: 'acme/web', base: 'origin/main', manager: { ...cannot } }],
    });
    await driver.drive();
    assert.equal(recorded(driver), undefined);
    assert.equal(lensSteps().length, 6);
  });

  it('takes stock in full when the resolution fails, and fails nothing else', async () => {
    web = fakeWorktrees({
      root: 'web-attempts',
      baseTip: () => TIP,
      resolveCommit: () => {
        throw new Error('git could not read the clone');
      },
    });
    const driver = await open(fileOf([finding()]));
    await driver.drive();
    assert.equal(recorded(driver), undefined);
    assert.equal(lensSteps().length, 6);
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
  });

  it('takes stock in full when the findings file cannot be read, and fails nothing else', async () => {
    const driver = await open(undefined, {
      stocktake: {
        orderText: async () => 'acme/web\n',
        earlierText: async () => {
          throw new Error('the audits branch could not be opened');
        },
      },
    });
    await driver.drive();
    assert.equal(recorded(driver), undefined);
    assert.equal(lensSteps().length, 6);
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
  });
});
