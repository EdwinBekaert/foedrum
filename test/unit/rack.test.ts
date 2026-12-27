import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { lstat, readdir, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { stuckOptions } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { evaluateKey } from '../../src/engine/evaluate-effects.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { claimEffectsDue } from '../../src/engine/issue-claims.ts';
import type { ProofShelf } from '../../src/engine/proof.ts';
import { type ArchiveShelf, rackActions, withRack } from '../../src/engine/rack.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { batchOf } from '../../src/engine/state-branch.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TemporaryFilesIo } from '../../src/workspace/old-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { learnedBatch, learningRecipe } from '../helpers/learned-batch.ts';
import { endedAs } from '../helpers/pull-request-ledger.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const day = 24 * hour;
const now = new Date('2026-11-12T12:00:00.000Z');
const brewery = 'acme/brewery';
const recipes = fakeRecipes({
  rack: fakeRecipe({
    steps: ['approval', 'archive', 'delete-archives', 'delete-temporary'],
    actions: {
      approval: 'gate',
      archive: 'archive',
      'delete-archives': 'deleteArchives',
      'delete-temporary': 'deleteTemporary',
    },
    olderThan: { 'delete-archives': 180 * day, 'delete-temporary': 2 * day },
    pullRequests: [],
  }),
  // A cleanup recipe of the Brewery's own.
  sweep: fakeRecipe({ steps: ['archive'], actions: { archive: 'archive' }, pullRequests: [] }),
  repitch: learningRecipe,
});

const ordered = (batchId: string, issue: number, parentBatchId?: string): Event[] => [
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue },
    routeBy: '2026-12-31T00:00:00.000Z',
    ...(parentBatchId === undefined ? {} : { parentBatchId }),
  }),
  recipeChosenBy.label({ batchId, recipe: 'rack', reason: 'label' }),
];
const at = (batchId: string, stepId: string): Event[] => [
  eventBuilders['step.scheduled']({
    batchId,
    stepId,
    attempt: 1,
    deadlineAt: '2026-11-12T13:00:00.000Z',
  }),
  eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', batchId, stepId, attempt: 1 }),
];
/**
 * A batch on tap with no pull request: a rack batch, finished once its issue is closed, whose close
 * the driver applied when it ran.
 */
const onTap = (batchId: string, issue: number, parentBatchId?: string): Event[] => [
  ...ordered(batchId, issue, parentBatchId),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
  eventBuilders['effect.applied']({ key: JSON.stringify([batchId, 'close.comment']), result: 1 }),
  eventBuilders['effect.applied']({ key: JSON.stringify([batchId, 'close.issue']), result: null }),
];
const brewing = (batchId: string, issue: number, parentBatchId?: string): Event[] => [
  ...ordered(batchId, issue, parentBatchId),
  ...at(batchId, 'archive'),
];
/** `onTap`'s batch after one attempt whose deadline was `ago` milliseconds before now. */
const ranOnTap = (batchId: string, issue: number, ago: number): Event[] => {
  const ref = { batchId, stepId: 'archive', attempt: 1 };
  const deadlineAt = new Date(now.getTime() - ago).toISOString();
  const before = ordered(batchId, issue);
  return [
    ...before,
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'succeeded', output: null },
    }),
    ...onTap(batchId, issue).slice(before.length),
  ];
};
const pullRequest = 'https://github.com/acme/api/pull/3';
/** The result of the status comment's revision that shows a batch ended, under `status.1`. */
const shownResult = { comment: 1, digest: '0123456789abcdef' };
const cancelled = (batchId: string, issue: number, repo?: string): Event[] => [
  eventBuilders['batch.ordered']({
    batchId,
    order: repo === undefined ? { issue } : { issue, repo },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  eventBuilders['batch.cancelled']({
    at: '2026-10-15T12:00:00.000Z',
    batchId,
    by: 'ada',
    via: 'terminal',
  }),
];
/** A batch on tap with one pull request, merged when `merged`. */
const opened = (batchId: string, issue: number, merged: boolean): Event[] => [
  ...ordered(batchId, issue),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [pullRequest] }),
  ...(merged
    ? [eventBuilders['pull_request.ended']({ batchId, pullRequest, state: 'merged' })]
    : []),
];
/** The release effects of the claimed, cancelled batch `batchId` of acme/api#`issue`, applied. */
const released = (batchId: string, issue: number): Event[] =>
  claimEffectsDue(
    {
      batchId,
      repo: 'acme/api',
      issue,
      lane: { kind: 'cancelled', by: 'ada', via: 'terminal' },
      intakeLabel: 'foedrum:brew',
    },
    { brewery: 'acme/api', login: '' },
    () => 'open',
  ).map(({ key }) => eventBuilders['effect.applied']({ key: effectKey.encode(key), result: null }));

/** The rack batch that runs `stepId`, issue 20. */
const racking = (stepId: string): Event[] => [...ordered('20-1', 20), ...at('20-1', stepId)];

/** A shelf that keeps what it was asked. */
const fakeShelf = (
  ids: () => readonly string[],
  dates: readonly string[] = [],
  waiting: () => void = () => {},
) => {
  const shelved: { batchIds: readonly string[]; date: string; known: string[] }[] = [];
  const dropped: string[][] = [];
  const shelf: ArchiveShelf = {
    shelve: async (batchIds, date, known) => {
      // As the state branch's shelve waits for its writer lock.
      await Promise.resolve();
      waiting();
      shelved.push({ batchIds, date, known: ids().filter(known).sort() });
    },
    dates: async () => [...dates],
    drop: async (gone) => {
      dropped.push([...gone]);
    },
  };
  return { shelf, shelved, dropped };
};

/** Runs the rack step `stepId` over `events`, its issues' states as `closed` names them. */
const run = async (
  stepId: string,
  events: readonly Event[],
  closed: readonly number[],
  options: {
    dates?: readonly string[];
    temporary?: string;
    /** The file system calls the delete of temporary files makes. */
    files?: TemporaryFilesIo;
    /** An issue's state by `<repo>#<n>`, over what `closed` says. */
    states?: Readonly<Record<string, 'open' | 'closed' | 'gone'>>;
    /** What happens while issue `issue` is read: a write to the store, or a failed read. */
    reading?: (store: EventStore, issue: number) => void;
    /** What happens while the shelf waits for its lock: a write to the store. */
    shelving?: (store: EventStore) => void;
    /** How far the clock moves at each issue read, in milliseconds. */
    readMs?: number;
    /** The proof branch cannot be reached: its drop fails. */
    proofFails?: true;
  } = {},
) => {
  const store = openSqliteEventStore(':memory:');
  store.withTransaction((tx) => {
    for (const event of [...events, ...racking(stepId)]) tx.append(event);
  });
  const state = () => fold(store.eventsAfter(0).map(({ event }) => event));
  const { shelf, shelved, dropped } = fakeShelf(
    () => [...new Set(store.eventsAfter(0).flatMap(({ event }) => batchOf(event) ?? []))],
    options.dates,
    () => options.shelving?.(store),
  );
  // The deletes of the archive's folders and of the proof's, in the order they were asked, by date.
  const order: string[] = [];
  const dropArchive = shelf.drop;
  shelf.drop = async (gone) => {
    order.push(`archive ${gone.join(',')}`);
    await dropArchive(gone);
  };
  const proof: ProofShelf = {
    drop: async (dates) => {
      order.push(`proof ${dates.join(',')}`);
      if (options.proofFails === true) throw new Error('the proof branch cannot be reached');
    },
  };
  const reads: string[] = [];
  // How many batches each forget took.
  const forgets: number[] = [];
  let elapsed = 0;
  const actions = rackActions({
    brewery,
    recipes,
    state,
    store: {
      forget: (batchIds) => {
        forgets.push(batchIds.length);
        store.forget(batchIds);
      },
    },
    shelf,
    proof,
    issueState: async (repo, issue) => {
      reads.push(`${repo}#${issue}`);
      elapsed += options.readMs ?? 0;
      options.reading?.(store, issue);
      return options.states?.[`${repo}#${issue}`] ?? (closed.includes(issue) ? 'closed' : 'open');
    },
    temporary: options.temporary ?? join('nowhere', '.foedrum', 'tmp'),
    ...(options.files === undefined ? {} : { files: options.files }),
    clock: () => new Date(now.getTime() + elapsed),
  });
  const ref: AttemptRef = { batchId: '20-1', stepId, attempt: 1 };
  let failed: unknown;
  for (const key of actions.due(state(), ref)) {
    try {
      const result = await actions.target.apply(effectKey.encode(key));
      store.withTransaction((tx) => tx.recordEffect(key, result));
    } catch (error) {
      failed = error;
    }
  }
  const ending = actions.ending(state(), ref);
  const batches = [...new Set(store.eventsAfter(0).map(({ event }) => batchOf(event)))];
  store.close();
  return { batches, shelved, dropped, reads, ending, failed, forgets, order };
};

describe('rack (ADR 0383)', () => {
  it('rack moves a finished batch to the archive and out of the store', async () => {
    const ran = await run('archive', [...onTap('6-1', 6), ...onTap('6-2', 6)], [6]);
    assert.deepStrictEqual(ran.batches, ['20-1']);
    assert.deepStrictEqual(ran.shelved, [
      { batchIds: ['6-1', '6-2'], date: '2026-11-12', known: ['20-1'] },
    ]);
    assert.deepStrictEqual(ran.reads, [`${brewery}#6`]);
    // Its out doc is what its effect did.
    assert.deepStrictEqual(ran.ending, { kind: 'succeeded', output: { archived: ['6-1', '6-2'] } });
  });

  it('rack leaves a batch that has not finished', async () => {
    // 7's issue is still open; 8 brews; 9 is archived beside them.
    const events = [...onTap('7-1', 7), ...brewing('8-1', 8), ...onTap('9-1', 9)];
    const ran = await run('archive', events, [8, 9]);
    assert.deepStrictEqual(ran.batches, ['7-1', '8-1', '20-1']);
    assert.deepStrictEqual(ran.shelved, [
      { batchIds: ['9-1'], date: '2026-11-12', known: ['20-1', '7-1', '8-1'] },
    ]);
    assert.ok(!ran.reads.includes(`${brewery}#8`), 'a batch that brews needs no read');
  });

  // A learning batch's attempt old enough that only its pull requests can keep it.
  const long = new Date(now.getTime() - 40 * day).toISOString();

  it('keeps a learning batch whose issue is closed while a pull request it opened is open, and archives one whose all ended', async () => {
    const web = 'https://github.com/acme/web/pull/3';
    const api = 'https://github.com/acme/api/pull/8';
    const lib = 'https://github.com/acme/lib/pull/5';
    const events = [
      ...learnedBatch('7-1', 7, [web, api], long),
      endedAs('7-1', web, 'merged', long),
      ...learnedBatch('9-1', 9, [lib], long),
      endedAs('9-1', lib, 'closed', long),
      // Its status comment showed it ended.
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: '9-1', effect: 'status.1' }),
        result: shownResult,
      }),
    ];
    const ran = await run('archive', events, [7, 9]);
    assert.deepStrictEqual(ran.batches, ['7-1', '20-1']);
    assert.deepStrictEqual(ran.shelved, [
      { batchIds: ['9-1'], date: '2026-11-12', known: ['20-1', '7-1'] },
    ]);
  });

  it('archives a learning batch whose write step opened no pull request, once its issue is closed: regression test', async () => {
    const events = [
      ...learnedBatch('9-1', 9, [], long),
      ...['close.comment', 'close.issue'].map((effect) =>
        eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId: '9-1', effect }),
          result: null,
        }),
      ),
    ];
    const ran = await run('archive', events, [9]);
    assert.deepStrictEqual(ran.batches, ['20-1']);
    assert.deepStrictEqual(ran.shelved[0]?.batchIds, ['9-1']);
  });

  it('keeps a Stuck batch that opened no pull request though its issue is closed: it has not ended', async () => {
    const ref = { batchId: '6-1', stepId: 'archive', attempt: 1 };
    const reason = {
      kind: 'blocked',
      stepId: 'archive',
      blockerKind: 'environment',
      summary: 'the disk is full',
    } as const;
    const events = [
      ...ordered('6-1', 6),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: long }),
      eventBuilders['step.started']({ at: long, ...ref }),
      eventBuilders['step.finished']({
        at: long,
        ...ref,
        outcome: { kind: 'failed', retryable: false, reason: 'the disk is full' },
      }),
      eventBuilders['batch.stuck']({
        batchId: '6-1',
        reason,
        options: stuckOptions(reason),
        at: long,
      }),
      // A finished batch beside it, which goes.
      ...onTap('9-1', 9),
    ];
    const ran = await run('archive', events, [6, 9]);
    assert.deepStrictEqual(ran.batches, ['6-1', '20-1']);
    assert.deepStrictEqual(ran.shelved[0]?.batchIds, ['9-1']);
  });

  it('keeps a finished group whose newest attempt’s deadline is younger than 30 days (ADR 0419)', async () => {
    // 6-1's attempt is 40 days old, but 6-2's, of the same issue, only 29.
    const events = [...ranOnTap('6-1', 6, 40 * day), ...ranOnTap('6-2', 6, 29 * day)];
    const ran = await run('archive', events, [6]);
    assert.deepStrictEqual(ran.batches, ['6-1', '6-2', '20-1']);
    assert.deepStrictEqual(ran.reads, []);
  });

  it('keeps a finished batch whose later attempt is recent though its first is old (ADR 0419)', async () => {
    const attempt = (n: number, ago: number): Event[] => {
      const ref = { batchId: '6-1', stepId: 'archive', attempt: n };
      const deadlineAt = new Date(now.getTime() - ago).toISOString();
      return [
        eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
        eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          ...ref,
          outcome: { kind: 'succeeded', output: null },
        }),
      ];
    };
    const before = ordered('6-1', 6);
    const events = [
      ...before,
      ...attempt(1, 40 * day),
      ...attempt(2, 2 * day),
      ...onTap('6-1', 6).slice(before.length),
    ];
    const ran = await run('archive', events, [6]);
    assert.deepStrictEqual(ran.batches, ['6-1', '20-1']);
  });

  it('archives a finished group once its newest attempt’s deadline is 30 days old (ADR 0419): regression test', async () => {
    const events = [...ranOnTap('6-1', 6, 31 * day), ...ranOnTap('7-1', 7, 30 * day)];
    const ran = await run('archive', events, [6, 7]);
    assert.deepStrictEqual(ran.batches, ['20-1']);
    assert.deepStrictEqual(ran.shelved[0]?.batchIds, ['6-1', '7-1']);
  });

  it('rack archives a split order only with all its sub-orders', async () => {
    const decomposed = eventBuilders['order.decomposed']({
      batchId: '10-1',
      subOrders: [
        { issue: 11, repo: 'acme/api' },
        { issue: 12, repo: 'acme/api' },
      ],
      dependencies: [],
    });
    const order = [
      ...ordered('10-1', 10),
      decomposed,
      eventBuilders['batch.on_tap']({ batchId: '10-1', pullRequests: [] }),
    ];
    const waiting = await run(
      'archive',
      [...order, ...onTap('11-1', 11, '10-1'), ...brewing('12-1', 12, '10-1')],
      [10, 11, 12],
    );
    assert.deepStrictEqual(waiting.batches, ['10-1', '11-1', '12-1', '20-1']);
    // A run that archives nothing still moves what a crash left in batches/.
    assert.deepStrictEqual(
      waiting.shelved.map(({ batchIds }) => batchIds),
      [[]],
    );
    const done = await run(
      'archive',
      [...order, ...onTap('11-1', 11, '10-1'), ...onTap('12-1', 12, '10-1')],
      [10, 11, 12],
    );
    assert.deepStrictEqual(done.batches, ['20-1']);
    assert.deepStrictEqual(
      done.shelved.map(({ batchIds }) => batchIds),
      [['10-1', '11-1', '12-1']],
    );
  });

  it('keeps a finished batch of a cleanup recipe with another name until its close is applied', async () => {
    const swept = (batchId: string, issue: number): Event[] => [
      eventBuilders['batch.ordered']({
        batchId,
        order: { issue },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      recipeChosenBy.label({ batchId, recipe: 'sweep', reason: 'label' }),
      eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
    ];
    const events = [
      // Its issue's close is still due.
      ...swept('7-1', 7),
      // Its issue's close is applied: this one goes.
      ...swept('9-1', 9),
      eventBuilders['effect.applied']({ key: JSON.stringify(['9-1', 'close.comment']), result: 1 }),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['9-1', 'close.issue']),
        result: null,
      }),
    ];
    const ran = await run('archive', events, [7, 9]);
    assert.deepStrictEqual(ran.batches, ['7-1', '20-1']);
    assert.deepStrictEqual(ran.shelved[0]?.batchIds, ['9-1']);
  });

  it('leaves each batch one condition keeps: regression test', async () => {
    const events = [
      // On tap with an open pull request.
      ...opened('1-1', 1, false),
      // Cancelled, its comment not showing it yet.
      ...cancelled('2-1', 2),
      // Merged and shown, its issue's close still due.
      ...opened('3-1', 3, true),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['3-1', 'status.1']),
        result: shownResult,
      }),
      // Claimed and cancelled, its claim not released.
      ...cancelled('acme-4', 4, 'acme/api'),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['acme-4', 'status.1']),
        result: shownResult,
      }),
      // The same three with what each lacked: these go.
      ...opened('5-1', 5, true),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['5-1', 'status.1']),
        result: shownResult,
      }),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['5-1', 'close.comment']),
        result: null,
      }),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['5-1', 'close.issue']),
        result: null,
      }),
      ...cancelled('6-1', 6),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['6-1', 'status.1']),
        result: shownResult,
      }),
      ...cancelled('acme-7', 7, 'acme/api'),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['acme-7', 'status.1']),
        result: shownResult,
      }),
      ...released('acme-7', 7),
    ];
    const ran = await run('archive', events, [1, 2, 3, 4, 5, 6, 7]);
    assert.deepStrictEqual(ran.batches, ['1-1', '2-1', '3-1', 'acme-4', '20-1']);
    assert.deepStrictEqual(ran.shelved[0]?.batchIds, ['5-1', '6-1', 'acme-7']);
  });

  it('archives the batches of an issue together, an issue by its repository too: regression test', async () => {
    const events = [
      // 8's older batch is finished, its later one brews: neither goes.
      ...onTap('8-1', 8),
      ...brewing('8-2', 8),
      // Brewery issue 9 is finished; acme/api#9, another issue, has not ended its comment.
      ...onTap('9-1', 9),
      ...cancelled('acme-9', 9, 'acme/api'),
      // A claimed batch whose target issue is open stays; a deleted issue counts as closed.
      ...cancelled('acme-10', 10, 'acme/api'),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['acme-10', 'status.1']),
        result: shownResult,
      }),
      ...released('acme-10', 10),
      ...onTap('11-1', 11),
    ];
    const states = { 'acme/api#10': 'open', [`${brewery}#11`]: 'gone' } as const;
    const ran = await run('archive', events, [8, 9, 10], { states });
    assert.deepStrictEqual(ran.batches, ['8-1', '8-2', 'acme-9', 'acme-10', '20-1']);
    assert.deepStrictEqual(ran.shelved[0]?.batchIds, ['9-1', '11-1']);
  });

  it('rack reads a Brewery issue and a claimed issue with the same number apart', async () => {
    // Brewery issue 10 is closed; acme/api#10, read after it, is open: its batch stays.
    const events = [
      ...onTap('10-1', 10),
      ...cancelled('acme-10', 10, 'acme/api'),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['acme-10', 'status.1']),
        result: shownResult,
      }),
      ...released('acme-10', 10),
    ];
    const ran = await run('archive', events, [10], { states: { 'acme/api#10': 'open' } });
    assert.deepStrictEqual(ran.reads, [`${brewery}#10`, 'acme/api#10']);
    assert.deepStrictEqual(ran.batches, ['acme-10', '20-1']);
    assert.deepStrictEqual(ran.shelved[0]?.batchIds, ['10-1']);
  });

  describe('the origin batch of an evaluation issue', () => {
    const revision = 'refs/heads/foedrum/acme-12/implement/1';
    /**
     * The claimed batch of acme/api#12, finished and released, which handed its text to the Brewery
     * issue 31: `ownRepoOf` finds the repository of 31's batch through the handover it recorded.
     */
    const origin: Event[] = [
      ...cancelled('acme-12', 12, 'acme/api'),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['acme-12', 'status.1']),
        result: shownResult,
      }),
      ...released('acme-12', 12),
      eventBuilders['effect.applied']({
        key: effectKey.encode(evaluateKey('acme-12', revision)),
        result: { issue: 31 },
      }),
    ];

    it('stays while the batch of the evaluation issue it handed over still brews', async () => {
      const ran = await run('archive', [...origin, ...brewing('31-1', 31)], [12]);
      assert.deepStrictEqual(ran.batches, ['acme-12', '31-1', '20-1']);
      assert.deepStrictEqual(ran.shelved[0]?.batchIds, []);
    });

    it('stays while the evaluation issue it handed over is open, though its batch is finished', async () => {
      const ran = await run('archive', [...origin, ...onTap('31-1', 31)], [12]);
      assert.deepStrictEqual(ran.batches, ['acme-12', '31-1', '20-1']);
      assert.deepStrictEqual(ran.shelved[0]?.batchIds, []);
    });

    it('goes with the batch of its evaluation issue once both are finished and closed: regression test', async () => {
      const ran = await run('archive', [...origin, ...onTap('31-1', 31)], [12, 31]);
      assert.deepStrictEqual(ran.batches, ['20-1']);
      assert.deepStrictEqual(ran.shelved[0]?.batchIds, ['acme-12', '31-1']);
    });

    it('goes though a batch of another Brewery issue brews: regression test', async () => {
      const ran = await run('archive', [...origin, ...brewing('32-1', 32)], [12]);
      assert.deepStrictEqual(ran.batches, ['32-1', '20-1']);
      assert.deepStrictEqual(ran.shelved[0]?.batchIds, ['acme-12']);
    });
  });

  it('sends each action attempt to its own actions, and each effect to its own target: regression test', async () => {
    const both = fakeRecipes({
      ale: fakeRecipe({ steps: ['open'], actions: { open: 'openPullRequest' }, pullRequests: [] }),
      rack: fakeRecipe({ steps: ['archive'], actions: { archive: 'archive' }, pullRequests: [] }),
    });
    const fake = (name: string) => ({
      due: () => [{ batchId: name, effect: name }],
      target: { find: async () => undefined, apply: async () => name },
      ending: () => ({ kind: 'succeeded', output: name }) as const,
    });
    const actions = withRack(both, fake('open'), fake('rack'));
    const state = fold([
      ...ordered('1-1', 1),
      recipeChosenBy.label({ batchId: '1-1', recipe: 'ale', reason: 'l' }),
      ...at('1-1', 'open'),
      ...ordered('2-1', 2),
      ...at('2-1', 'archive'),
    ]);
    const open = { batchId: '1-1', stepId: 'open', attempt: 1 };
    const archive = { batchId: '2-1', stepId: 'archive', attempt: 1 };
    assert.deepStrictEqual(
      [actions.due(state, open), actions.due(state, archive)],
      [[{ batchId: 'open', effect: 'open' }], [{ batchId: 'rack', effect: 'rack' }]],
    );
    assert.equal(await actions.target.apply(JSON.stringify(['2-1', 'rack.archive'])), 'rack');
    assert.equal(await actions.target.apply(JSON.stringify(['1-1', 'push'])), 'open');
  });

  it('keeps the groups it archived before an issue could not be read, so each run gets further', async () => {
    const reading = (_store: EventStore, issue: number) => {
      if (issue === 7) throw new Error('GitHub did not answer');
    };
    const ran = await run('archive', [...onTap('6-1', 6), ...onTap('7-1', 7)], [6, 7], { reading });
    assert.match(String(ran.failed), /GitHub did not answer/);
    assert.deepStrictEqual(ran.batches, ['7-1', '20-1']);
  });

  it('forgets the groups it read in chunks, not one by one, so a long history costs few folds', async () => {
    const issues = Array.from({ length: 60 }, (_, i) => 100 + i);
    const events = issues.flatMap((issue) => onTap(`${issue}-1`, issue));
    const ran = await run('archive', events, issues);
    assert.deepStrictEqual(ran.forgets, [25, 25, 10]);
    assert.deepStrictEqual(ran.batches, ['20-1']);
  });

  it('forgets what it read once 20 s passed since the last forget, before a chunk is full', async () => {
    const events = [...onTap('6-1', 6), ...onTap('7-1', 7), ...onTap('8-1', 8)];
    const ran = await run('archive', events, [6, 7, 8], { readMs: 11_000 });
    assert.deepStrictEqual(ran.forgets, [2, 1]);
  });

  it('counts as known a batch ordered while the shelf waited for its lock, so its folder stays', async () => {
    const shelving = (store: EventStore) =>
      store.withTransaction((tx) => {
        for (const event of ordered('30-1', 30)) tx.append(event);
      });
    const ran = await run('archive', onTap('6-1', 6), [6], { shelving });
    assert.deepStrictEqual(ran.shelved[0]?.known, ['20-1', '30-1']);
  });

  it('leaves a group a batch joined while its issues were read', async () => {
    // Issue 7 is ordered again while rack reads it: 7-1 no longer goes alone.
    const reading = (store: EventStore, issue: number) => {
      if (issue !== 7) return;
      store.withTransaction((tx) => {
        for (const event of brewing('7-2', 7)) tx.append(event);
      });
    };
    const ran = await run('archive', [...onTap('6-1', 6), ...onTap('7-1', 7)], [6, 7], { reading });
    assert.deepStrictEqual(ran.batches, ['7-1', '20-1', '7-2']);
    assert.deepStrictEqual(ran.shelved[0]?.batchIds, ['6-1']);
  });

  it('rack deletes archive folders older than 180 days', async () => {
    // Its newest batch was archived at the end of its day: 2026-05-15's is 180 days old at midnight.
    const dates = ['2026-11-01', '2026-05-16', '2026-05-14', '2026-05-15'];
    const ran = await run('delete-archives', [], [], { dates });
    assert.deepStrictEqual(ran.dropped, [['2026-05-14', '2026-05-15']]);
  });

  describe('the proof branch (ADR 1879)', () => {
    const dates = ['2026-11-01', '2026-05-16', '2026-05-14', '2026-05-15'];

    it('rack deletes the proof folders of the batches whose archive folders it deletes', async () => {
      const ran = await run('delete-archives', [], [], { dates });
      // The same old dates as the archive's, once: the proof shelf finds each date's batches.
      assert.deepStrictEqual(
        ran.order.filter((line) => line.startsWith('proof ')),
        ['proof 2026-05-14,2026-05-15'],
      );
    });

    it('deletes the proof folders before the archive folders, so a crash leaves them to the next run', async () => {
      const ran = await run('delete-archives', [], [], { dates });
      assert.deepStrictEqual(ran.order, [
        'proof 2026-05-14,2026-05-15',
        'archive 2026-05-14,2026-05-15',
      ]);
    });

    it('keeps the archive folders when the proof branch cannot be reached, and says why', async () => {
      const ran = await run('delete-archives', [], [], { dates, proofFails: true });
      assert.deepStrictEqual(ran.dropped, []);
      assert.match(String(ran.failed), /the proof branch cannot be reached/);
    });

    it('touches the proof branch only when an archive folder is old enough to go', async () => {
      const ran = await run('delete-archives', [], [], { dates: ['2026-11-01', '2026-05-16'] });
      assert.deepStrictEqual(ran.order, []);
    });

    it('leaves the proof alone when rack only archives', async () => {
      const ran = await run('archive', onTap('6-1', 6), [6], { dates });
      assert.deepStrictEqual(ran.order, []);
    });
  });

  describe('temporary files', () => {
    let dir: TempDir;
    beforeEach(() => {
      dir = makeTempDir('rack');
    });
    afterEach(() => dir.remove());

    const file = (path: string, ageMs: number) => {
      const full = join(dir.path, path);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, 'x');
      const time = new Date(now.getTime() - ageMs);
      utimesSync(full, time, time);
      return full;
    };
    /** Node's file system calls, each after what `before` runs for its call and path. */
    const io = (
      before: Partial<Record<keyof TemporaryFilesIo, Record<string, () => Promise<void>>>>,
    ) => {
      const after = async <T>(
        call: keyof TemporaryFilesIo,
        path: string,
        real: () => Promise<T>,
      ) => {
        await before[call]?.[path]?.();
        return real();
      };
      const files: TemporaryFilesIo = {
        readdir: (path) => after('readdir', path, () => readdir(path, { withFileTypes: true })),
        lstat: (path) => after('lstat', path, () => lstat(path)),
        remove: (path) => after('remove', path, () => rm(path)),
        rmdir: (path) => after('rmdir', path, () => rmdir(path)),
      };
      return files;
    };
    const coded = (code: string) => () =>
      Promise.reject(Object.assign(new Error(`${code}: refused`), { code }));

    it('rack deletes temporary files older than 2 days', async () => {
      const old = file('old.txt', 3 * day);
      const recent = file('recent.txt', day);
      const nested = file(join('921', 'run.log'), 3 * day);
      const empty = join(dir.path, 'empty');
      mkdirSync(empty);
      const ran = await run('delete-temporary', [], [], { temporary: dir.path });
      // Its attempt's output says how many it deleted and how many it left.
      assert.deepStrictEqual(ran.ending, { kind: 'succeeded', output: { deleted: 2, left: 0 } });
      assert.equal(existsSync(old), false);
      assert.equal(existsSync(nested), false);
      assert.equal(existsSync(join(dir.path, '921')), false, 'a folder it emptied goes');
      assert.equal(existsSync(recent), true);
      assert.equal(existsSync(empty), true, 'a folder it did not empty stays');
    });

    it('deletes nothing, and ends, when the Brewery has no .foedrum/tmp yet (ADR 0383): regression test', async () => {
      const ran = await run('delete-temporary', [], [], { temporary: join(dir.path, 'none') });
      assert.deepStrictEqual(ran.ending, { kind: 'succeeded', output: { deleted: 0, left: 0 } });
    });

    it('deleteTemporary removes a folder it emptied through the injected rmdir', async () => {
      const emptied = join(dir.path, '921');
      file(join('921', 'run.log'), 3 * day);
      const removed: string[] = [];
      const files = io({
        rmdir: {
          [emptied]: async () => {
            removed.push(emptied);
          },
        },
      });
      const ran = await run('delete-temporary', [], [], { temporary: dir.path, files });
      assert.deepStrictEqual(ran.ending, { kind: 'succeeded', output: { deleted: 1, left: 0 } });
      assert.deepStrictEqual(removed, [emptied]);
      assert.equal(existsSync(emptied), false);
    });

    it('deleteTemporary skips a file that vanished and deletes the rest', async () => {
      const vanished = file('vanished.txt', 3 * day);
      const old = file('old.txt', 3 * day);
      const files = io({
        // Gone between the listing and its lstat, as another process deletes it.
        lstat: { [vanished]: () => rm(vanished) },
      });
      const ran = await run('delete-temporary', [], [], { temporary: dir.path, files });
      assert.equal(ran.failed, undefined);
      assert.deepStrictEqual(ran.ending, { kind: 'succeeded', output: { deleted: 1, left: 0 } });
      assert.equal(existsSync(old), false);
    });

    it('deleteTemporary skips a file that vanished before its delete', async () => {
      const vanished = file('vanished.txt', 3 * day);
      const old = file('old.txt', 3 * day);
      const files = io({
        // Gone between its lstat and its delete, as another process deletes it.
        remove: { [vanished]: () => rm(vanished) },
      });
      const ran = await run('delete-temporary', [], [], { temporary: dir.path, files });
      assert.deepStrictEqual(ran.ending, { kind: 'succeeded', output: { deleted: 1, left: 0 } });
      assert.equal(existsSync(old), false);
    });

    it('deleteTemporary skips a folder it cannot read and says how many it left', async () => {
      const locked = join(dir.path, 'locked');
      const inLocked = file(join('locked', 'old.txt'), 3 * day);
      const stale = file('stale.txt', 3 * day);
      const held = file('held.txt', 3 * day);
      const old = file('old.txt', 3 * day);
      const files = io({
        readdir: { [locked]: coded('EACCES') },
        lstat: { [stale]: coded('EACCES') },
        remove: { [held]: coded('EBUSY') },
      });
      const ran = await run('delete-temporary', [], [], { temporary: dir.path, files });
      assert.equal(ran.failed, undefined);
      assert.deepStrictEqual(ran.ending, { kind: 'succeeded', output: { deleted: 1, left: 3 } });
      assert.equal(existsSync(old), false);
      assert.equal(existsSync(inLocked), true);
      assert.equal(existsSync(stale), true);
      assert.equal(existsSync(held), true);
    });

    it('deleteTemporary deletes a read-only file: regression test', async () => {
      // A git object in a scratch clone is read-only; node's rm deletes it on every platform.
      const readOnly = file(join('clone', 'object'), 3 * day);
      chmodSync(readOnly, 0o444);
      const ran = await run('delete-temporary', [], [], { temporary: dir.path });
      assert.equal(ran.failed, undefined);
      assert.equal(existsSync(readOnly), false);
    });

    it('deleteTemporary never enters or deletes a folder that holds a .git entry', async () => {
      // A worktree has a .git file, a scratch clone a .git folder: whatever made them removes them.
      const worktree = file(join('worktree', 'old.txt'), 3 * day);
      file(join('worktree', '.git'), 3 * day);
      const clone = file(join('clone', 'old.txt'), 3 * day);
      file(join('clone', '.git', 'HEAD'), 3 * day);
      const old = file('old.txt', 3 * day);
      // Only an entry named .git counts.
      const ignore = file(join('other', '.gitignore'), 3 * day);
      const ran = await run('delete-temporary', [], [], { temporary: dir.path });
      assert.deepStrictEqual(ran.ending, { kind: 'succeeded', output: { deleted: 2, left: 0 } });
      assert.equal(existsSync(old), false);
      assert.equal(existsSync(ignore), false);
      assert.equal(existsSync(worktree), true);
      assert.equal(existsSync(join(dir.path, 'worktree', '.git')), true);
      assert.equal(existsSync(clone), true);
      assert.equal(existsSync(join(dir.path, 'clone', '.git', 'HEAD')), true);
    });

    it('never follows a link out of the temporary folder (ADR 0383): regression test', async () => {
      const outside = makeTempDir('rack-outside');
      try {
        const kept = join(outside.path, 'old.txt');
        writeFileSync(kept, 'x');
        const time = new Date(now.getTime() - 3 * day);
        utimesSync(kept, time, time);
        // A junction on Windows, a symbolic link elsewhere: neither needs a privilege.
        symlinkSync(outside.path, join(dir.path, 'link'), 'junction');
        await run('delete-temporary', [], [], { temporary: dir.path });
        assert.equal(existsSync(kept), true);
      } finally {
        outside.remove();
      }
    });
  });
});
