// What the Brewery does for `evaluate`: reads the old and the new text of the batch's
// text files from the clone, opens the evaluation issue, takes the text off the branch, and tells
// whether the order still waits. The batch's state is folded from events; the clone, the code host
// and the command log are fakes, so no process starts.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { changesKey, evaluateKey } from '../../src/engine/evaluate-effects.ts';
import { evaluationHost } from '../../src/engine/evaluation-host.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Blocker } from '../../src/engine/issue-claims.ts';
import type { FileAt } from '../../src/engine/look-before-merging.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { brewingToOpen } from '../helpers/brewing-to-open.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { type FakeIssuesOptions, fakeIssues } from '../helpers/fake-evaluation-issues.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { ACCEPTANCE, CORRECTNESS } from '../helpers/text-comparison.ts';

const CODE = 'src/engine/route.ts';
const REVISION = 'refs/heads/foedrum/12-1/implement/1';
/** Where the change starts, and the tip of the task tree: two commits the clone tells apart. */
const SINCE = 'e'.repeat(40);
const now = new Date('2026-12-15T09:00:00.000Z');
const stores: EventStore[] = [];

const scanned = eventBuilders['effect.applied']({
  key: effectKey.encode(changesKey('12-1', REVISION)),
  result: { since: SINCE, commit: FAKE_COMMIT, files: [CORRECTNESS, ACCEPTANCE, CODE] },
});

interface Options {
  issues?: FakeIssuesOptions;
  /** The text of each file at a commit, by `<commit>:<path>`; none for a file the commit lacks. */
  files?: Record<string, FileAt>;
  blockers?: Blocker[];
  /** The batch's folded state; the one that read the change's files by default. */
  state?: ReturnType<typeof brewingToOpen>;
  /** The Brewery's repositories, `owner/name`, in order; `acme/api` alone by default. */
  repos?: string[];
}

const harness = ({
  issues,
  files = {},
  blockers = [],
  state,
  repos = ['acme/api'],
}: Options = {}) => {
  const fake = fakeIssues(issues);
  const store = openSqliteEventStore(':memory:');
  stores.push(store);
  const log = createCommandLog({
    store,
    recipes: fakeRecipes({ 'split-batch': fakeRecipe({ steps: ['plan'] }) }),
  });
  const restored: unknown[][] = [];
  const asked: number[] = [];
  const folded = state ?? brewingToOpen(scanned);
  const host = evaluationHost({
    state: () => folded,
    repositories: repos.map((repo) => ({
      repo,
      base: 'main',
      push: fakeBranchPush({ fileAt: async (at, path) => files[`${at}:${path}`] }),
    })),
    brewery: 'acme/brewery',
    issues: fake.issues,
    log,
    blockers: async (issue) => {
      asked.push(issue);
      return blockers;
    },
    restore: async (...args) => {
      restored.push(args);
      fake.events.push('restore');
    },
    now: () => now,
  });
  return { host, restored, asked, ...fake };
};

const request = (wait: boolean, textFiles = [CORRECTNESS]) => ({
  batchId: '12-1',
  textFiles,
  wait,
});

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

describe('handing the text of a mixed change to the Brewery', () => {
  const lens = {
    [`${SINCE}:${CORRECTNESS}`]: { text: 'Old lens text.' },
    [`${FAKE_COMMIT}:${CORRECTNESS}`]: { text: 'New lens text.' },
  };

  it('opens one issue with the old text read at where the change starts and the new at its tip', async () => {
    const { host, opened } = harness({ files: lens });
    assert.deepEqual(await host.run(request(false)), { issue: 31 });
    assert.equal(opened.length, 1);
    const body = opened[0]?.body ?? '';
    assert.ok(body.includes('Old lens text.') && body.includes('New lens text.'));
    // The code of the change is no text to evaluate, though the change holds it.
    assert.ok(!body.includes(CODE));
  });

  it('marks the issue with the effect that handed the text over, so a repeat finds it', async () => {
    const { host, opened } = harness({ files: lens });
    await host.run(request(false));
    const marker = effectMarker(effectKey.encode(evaluateKey('12-1', REVISION)));
    assert.ok(opened[0]?.body.endsWith(marker), opened[0]?.body);
  });

  it('gives the search for the issue the time the batch was ordered', async () => {
    const orderedAt = '2026-12-15T07:00:00.000Z';
    const folded = brewingToOpen(scanned);
    const batches = [...folded.batches].map(
      ([id, batch]) => [id, { ...batch, orderedAt }] as const,
    );
    const { host, searched } = harness({
      files: lens,
      state: { ...folded, batches: new Map(batches) },
    });
    await host.run(request(false));
    assert.deepEqual(searched, [orderedAt]);
  });

  it('puts the files back as the commit the change starts from has them, for the task tree it read', async () => {
    const { host, restored } = harness({ files: lens });
    await host.run(request(false, [CORRECTNESS, ACCEPTANCE]));
    assert.equal(restored.length, 1);
    const [repo, revision, base, paths, message] = restored[0] ?? [];
    assert.deepEqual(
      [repo, revision, base, paths],
      ['acme/api', REVISION, SINCE, [CORRECTNESS, ACCEPTANCE]],
    );
    assert.equal(
      String(message),
      'Put the text a model reads back as the base has it, for its evaluation',
    );
  });

  it('blocks the order, which is the batch’s own issue, when the order waits', async () => {
    const { host, events } = harness({ files: lens });
    await host.run(request(true));
    assert.ok(events.includes('block 12 by 9031'), events.join(' | '));
  });

  it('says a file the base lacks is new', async () => {
    const files = { [`${FAKE_COMMIT}:${CORRECTNESS}`]: { text: 'Brand new.' } };
    const { host, opened } = harness({ files });
    await host.run(request(false));
    assert.match(opened[0]?.body ?? '', /\(new file\)/);
  });

  it('gives a file the batch deleted an empty new text', async () => {
    const files = { [`${SINCE}:${CORRECTNESS}`]: { text: 'Old lens text.' } };
    const { host, opened } = harness({ files });
    await host.run(request(false));
    assert.ok(opened[0]?.body.includes('New text:\n\n```\n\n```'), opened[0]?.body);
  });

  it('opens no issue and changes nothing when a file cannot be read', async () => {
    const files = { [`${FAKE_COMMIT}:${CORRECTNESS}`]: { unread: 'it is larger than 1 MiB' } };
    const { host, opened, restored } = harness({ files });
    await assert.rejects(host.run(request(false)), /cannot be read.*larger than 1 MiB/);
    assert.deepEqual([opened.length, restored.length], [0, 0]);
  });

  it('refuses a batch that was never ordered', async () => {
    const { host } = harness({ files: lens });
    await assert.rejects(host.run({ ...request(false), batchId: '99-1' }), /never ordered/);
  });

  it('refuses a claimed batch whose Brewery issue is not recorded: no issue can hold its order', async () => {
    const state = brewingToOpen(scanned);
    const batch = state.batches.get('12-1');
    assert.ok(batch !== undefined);
    const claimed = { ...state, batches: new Map([['12-1', { ...batch, repo: 'acme/api' }]]) };
    const { host, opened } = harness({ files: lens, state: claimed });
    await assert.rejects(host.run(request(true)), /no Brewery issue/);
    assert.equal(opened.length, 0);
  });
});

describe('handing the text over in a Brewery of two repositories', () => {
  const lens = {
    [`${SINCE}:${CORRECTNESS}`]: { text: 'Old lens text.' },
    [`${FAKE_COMMIT}:${CORRECTNESS}`]: { text: 'New lens text.' },
  };
  /** Batch 12-1 is the sub-order 12 of the Brewery, built in acme/api, the second repository. */
  const inSecond = () => {
    const state = brewingToOpen(scanned);
    const subOrder = {
      issue: 12,
      repo: 'acme/api',
      order: 10,
      batchIds: ['12-1'],
      cancelled: false,
    };
    return { ...state, subOrders: new Map([[12, subOrder]]) };
  };
  const repos = ['acme/web', 'acme/api'];

  it('names the repository the text came from in the issue, as owner/name', async () => {
    const { host, opened } = harness({ files: lens, repos, state: inSecond() });
    await host.run(request(false));
    const body = opened[0]?.body ?? '';
    assert.ok(body.includes('acme/api'), body);
    assert.ok(body.includes('New lens text.'), body);
    assert.ok(!body.includes('acme/web'), body);
  });

  it('puts the files back in the repository of the batch, not the first one listed (regression test)', async () => {
    const { host, restored } = harness({ files: lens, repos, state: inSecond() });
    await host.run(request(false));
    const [repo, revision] = restored[0] ?? [];
    assert.deepEqual([repo, revision], ['acme/api', REVISION]);
  });
});

describe('a batch whose task tree is no attempt branch', () => {
  /** A rewind's commit: no branch to put the text back on, so the restore could never succeed. */
  const REWOUND = 'f'.repeat(40);
  const rewoundState = () => {
    const state = brewingToOpen(
      eventBuilders['effect.applied']({
        key: effectKey.encode(changesKey('12-1', REWOUND)),
        result: { since: SINCE, commit: FAKE_COMMIT, files: [CORRECTNESS, ACCEPTANCE, CODE] },
      }),
    );
    const batch = state.batches.get('12-1');
    assert.ok(batch !== undefined);
    const taskTree = { kind: 'rewound', shas: { 'acme/api': REWOUND } } as const;
    return { ...state, batches: new Map([['12-1', { ...batch, taskTree }]]) };
  };

  it('opens no issue and restores nothing: the text could not be taken off that task tree', async () => {
    const files = {
      [`${SINCE}:${CORRECTNESS}`]: { text: 'Old lens text.' },
      [`${FAKE_COMMIT}:${CORRECTNESS}`]: { text: 'New lens text.' },
    };
    const { host, opened, restored } = harness({ files, state: rewoundState() });
    await assert.rejects(host.run(request(true)), /is no attempt branch/);
    assert.deepEqual([opened.length, restored.length], [0, 0]);
  });
});

describe('whether the order still waits for its evaluation issue', () => {
  const link = (repo: string, number: number, state: 'open' | 'closed'): Blocker => ({
    repo,
    number,
    state,
  });

  it('holds while the evaluation issue is among the blockers of the order’s own issue and open', async () => {
    const { host, asked } = harness({ blockers: [link('acme/brewery', 31, 'open')] });
    assert.equal(await host.open('12-1', 31), true);
    assert.deepEqual(asked, [12]);
  });

  it('goes on once the evaluation issue is closed', async () => {
    const { host } = harness({ blockers: [link('acme/brewery', 31, 'closed')] });
    assert.equal(await host.open('12-1', 31), false);
  });

  it('reads the Brewery’s name as GitHub does, without its case', async () => {
    const { host } = harness({ blockers: [link('Acme/Brewery', 31, 'open')] });
    assert.equal(await host.open('12-1', 31), true);
  });

  it('is not held by an open issue of that number in another repository', async () => {
    const { host } = harness({ blockers: [link('acme/api', 31, 'open')] });
    assert.equal(await host.open('12-1', 31), false);
  });
});
