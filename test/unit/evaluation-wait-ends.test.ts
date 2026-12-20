// A batch that waits for the evaluation of its lens text, once that evaluation ended without a
// merge: the wait ends and the pull request holds the text as the batch wrote it. The openPullRequest
// action and the Brewery's evaluation host are the real ones; the repository is a map of each
// commit's files, which the host's restore writes a new commit to; the evaluation batch is folded
// from events. No process starts.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { evaluationHost } from '../../src/engine/evaluation-host.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { State } from '../../src/engine/fold.ts';
import { pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewingToOpen, OPENING_ACTION } from '../helpers/brewing-to-open.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { fakeIssues } from '../helpers/fake-evaluation-issues.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { CORRECTNESS } from '../helpers/text-comparison.ts';

const CODE = 'src/engine/route.ts';
/** Where the waiter's change starts, as `brewingToOpen` records it. */
const START = 'd'.repeat(40);
const EVALUATION_URL = 'https://github.com/acme/api/pull/10';
const WAITS = 'the order waits for its evaluation issue #31 to be closed';

type Files = Record<string, string>;

/** The batch `batchId` of the evaluation issue 31, ordered and brewing its first step. */
const brewing = (batchId = '31-1'): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 31 } }),
  recipeChosenBy.label({ batchId, recipe: 'split-batch' }),
  eventBuilders['step.scheduled']({ batchId, stepId: 'write' }),
  eventBuilders['step.started']({ batchId, stepId: 'write' }),
];

const onTap = (): Event[] => [
  ...brewing(),
  eventBuilders['step.finished']({ batchId: '31-1', stepId: 'write' }),
  eventBuilders['step.scheduled']({ batchId: '31-1', stepId: 'open-pull-request' }),
  eventBuilders['step.started']({ batchId: '31-1', stepId: 'open-pull-request' }),
  eventBuilders['step.finished']({
    batchId: '31-1',
    stepId: 'open-pull-request',
    outcome: { kind: 'succeeded', output: { pullRequest: EVALUATION_URL } },
  }),
  eventBuilders['batch.on_tap']({ batchId: '31-1', pullRequests: [EVALUATION_URL] }),
];

const ended = (state: 'merged' | 'closed'): Event =>
  eventBuilders['pull_request.ended']({ batchId: '31-1', pullRequest: EVALUATION_URL, state });

const cancelled = (batchId = '31-1'): Event => eventBuilders['batch.cancelled']({ batchId });

const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** The lens file as a commit holds it: not at all where `text` is null. */
const lens = (text: string | null): Files => (text === null ? {} : { [CORRECTNESS]: text });

/**
 * The waiter: batch 12-1, whose change takes the lens text from `before` to `after` (null where the
 * file is absent, which `undefined` would turn into the default text) and changes code, with every
 * call of the action and the host played as the driver plays them.
 */
const waiter = ({
  before = 'Old lens text.',
  after = 'New lens text.',
}: {
  before?: string | null;
  after?: string | null;
} = {}) => {
  const commits: Record<string, Files> = {
    [START]: { ...lens(before), [CODE]: 'old code' },
    [FAKE_COMMIT]: { ...lens(after), [CODE]: 'new code' },
  };
  let tip = FAKE_COMMIT;
  let made = 0;
  /** The state of the evaluation's Brewery issue, and whether the next restore of `after` fails. */
  const world = { issue: 'open' as 'open' | 'closed', refuseOwnText: false };
  /** The abort signal every effect is applied with. */
  const { signal } = new AbortController();
  /** The signal of each restore that brought back the text as the batch wrote it. */
  const ownTextSignals: (AbortSignal | undefined)[] = [];
  /** The files of each commit that was pushed. */
  const pushed: Files[] = [];
  const opened: string[] = [];
  let folded: State = brewingToOpen();
  const store = openSqliteEventStore(':memory:');
  stores.push(store);
  const push = fakeBranchPush({
    commit: async () => tip,
    fileAt: async (at, path) => {
      const text = commits[at]?.[path];
      return text === undefined ? undefined : { text };
    },
    touchedFiles: async () => [CORRECTNESS, CODE],
    push: async (commit) => {
      pushed.push({ ...commits[commit] });
    },
  });
  const repositories = [{ repo: 'acme/api', base: 'main', push }];
  const evaluation = evaluationHost({
    state: () => folded,
    repositories,
    brewery: 'acme/brewery',
    issues: fakeIssues().issues,
    log: createCommandLog({
      store,
      recipes: fakeRecipes({ 'split-batch': fakeRecipe({ steps: ['write'] }) }),
    }),
    blockers: async () => [{ repo: 'acme/brewery', number: 31, state: world.issue }],
    restore: async (_repo, _revision, base, paths, _message, restoring) => {
      const from = commits[base];
      assert.ok(from !== undefined, `no commit ${base} to restore from`);
      if (from[CORRECTNESS] === after) ownTextSignals.push(restoring);
      if (world.refuseOwnText && from[CORRECTNESS] === after) {
        world.refuseOwnText = false;
        throw new Error('git could not write the commit');
      }
      const next = { ...commits[tip] };
      for (const path of paths) {
        const text = from[path];
        if (text === undefined) delete next[path];
        else next[path] = text;
      }
      made += 1;
      tip = String(made).padStart(40, '0');
      commits[tip] = next;
    },
    now: () => new Date('2026-12-19T12:00:00.000Z'),
  });
  const actions = pullRequestActions({
    brewery: 'acme/brewery',
    repositories,
    host: {
      find: async () => [],
      open: async (_repo, request) => {
        opened.push(request.head);
        return 'https://github.com/acme/api/pull/9';
      },
      body: async () => '',
      update: async () => {},
    },
    orderTitle: async () => 'Improve the lens and the router',
    visibility: () => 'public',
    evaluation,
  });
  const events: Event[] = [];
  /** Finds or applies each due key until none is left or none gets further. */
  const settle = async (...more: Event[]) => {
    events.push(...more);
    for (let pass = 0; pass < 10; pass++) {
      folded = brewingToOpen(...events);
      const due = actions
        .due(folded, OPENING_ACTION)
        .filter((key) => !folded.effects.has(effectKey.encode(key)));
      let progress = false;
      for (const key of due) {
        const encoded = effectKey.encode(key);
        try {
          const found = await actions.target.find(encoded);
          const result =
            found === undefined ? await actions.target.apply(encoded, signal) : found.result;
          events.push(eventBuilders['effect.applied']({ key: encoded, result }));
          folded = brewingToOpen(...events);
          progress = true;
        } catch {
          // Tried again on the driver's next pass.
        }
      }
      if (!progress) break;
    }
    return actions.ending(brewingToOpen(...events), OPENING_ACTION);
  };
  /** Stops at the two questions, answers evaluate and wait, and hands the lens text over. */
  const handOver = async () => {
    const stopped = await settle();
    assert.ok(stopped.kind === 'needs_input', JSON.stringify(stopped));
    const [evaluate, wait] = stopped.questions;
    const held = await settle(
      eventBuilders['input.received']({
        batchId: '12-1',
        stepId: 'open-pull-request',
        answers: [
          { q: evaluate?.q ?? '', answer: 'evaluate' },
          { q: wait?.q ?? '', answer: 'yes' },
        ],
      }),
    );
    assert.deepEqual(held, { kind: 'failed', retryable: true, reason: WAITS });
    assert.deepEqual(pushed, []);
  };
  return { settle, handOver, world, pushed, opened, signal, ownTextSignals };
};

const succeeded = {
  kind: 'succeeded',
  output: { pullRequest: 'https://github.com/acme/api/pull/9' },
};

const OWN = { [CORRECTNESS]: 'New lens text.', [CODE]: 'new code' };

describe('a waiter whose evaluation ended without a merge', () => {
  it('goes on after its evaluation’s pull request was closed without merging, and does not wait again', async () => {
    const { settle, handOver, opened } = waiter();
    await handOver();
    // The Brewery issue stays open: only a merge closes it.
    assert.deepEqual(await settle(...onTap(), ended('closed')), succeeded);
    assert.deepEqual(await settle(), succeeded);
    assert.equal(opened.length, 1);
  });

  it('goes on once the evaluation batch is cancelled', async () => {
    const { settle, handOver, opened } = waiter();
    await handOver();
    assert.deepEqual(await settle(...brewing(), cancelled()), succeeded);
    assert.equal(opened.length, 1);
  });

  for (const [name, before, after] of [
    ['a lens file the batch changed', 'Old lens text.', 'New lens text.'],
    ['a lens file the batch added', null, 'New lens text.'],
    ['the deletion of a lens file', 'Old lens text.', null],
  ] as const) {
    it(`pushes ${name} as the batch wrote it after the evaluation’s pull request was closed`, async () => {
      const { settle, handOver, pushed } = waiter({ before, after });
      await handOver();
      await settle(...onTap(), ended('closed'));
      assert.deepEqual(pushed, [{ ...lens(after), [CODE]: 'new code' }]);
    });
  }

  it('pushes the text as the batch wrote it after the evaluation batch was cancelled', async () => {
    const { settle, handOver, pushed } = waiter();
    await handOver();
    await settle(...brewing(), cancelled());
    assert.deepEqual(pushed, [OWN]);
  });

  it('pushes the text as the batch wrote it when the cancelled evaluation’s issue was closed by hand', async () => {
    const { settle, handOver, world, pushed } = waiter();
    await handOver();
    world.issue = 'closed';
    await settle(...brewing(), cancelled());
    assert.deepEqual(pushed, [OWN]);
  });

  it('puts the batch’s text back under the abort signal of the wait’s effect', async () => {
    const { settle, handOver, signal, ownTextSignals } = waiter();
    await handOver();
    await settle(...onTap(), ended('closed'));
    assert.equal(ownTextSignals.length, 1);
    assert.equal(ownTextSignals[0], signal);
  });

  it('pushes nothing without the batch’s text when bringing it back fails once', async () => {
    const { settle, handOver, world, pushed } = waiter();
    await handOver();
    world.refuseOwnText = true;
    await settle(...onTap(), ended('closed'));
    assert.deepEqual(await settle(), succeeded);
    assert.deepEqual(pushed, [OWN]);
  });
});

describe('a waiter whose evaluation has not ended without a merge', () => {
  const stillWaits = async (...events: Event[]) => {
    const { settle, handOver, pushed } = waiter();
    await handOver();
    assert.deepEqual(await settle(...events), { kind: 'failed', retryable: true, reason: WAITS });
    assert.deepEqual(pushed, []);
  };

  it('still waits while the evaluation’s pull request is open: regression test', async () => {
    await stillWaits(...onTap());
  });

  it('still waits while a later batch of the evaluation issue brews after a cancelled one: regression test', async () => {
    await stillWaits(...brewing(), cancelled(), ...brewing('31-2'));
  });

  it('still waits when a claimed issue of the evaluation issue’s number is cancelled: regression test', async () => {
    await stillWaits(
      ...brewing(),
      eventBuilders['batch.ordered']({
        batchId: 'api-31',
        order: { issue: 31, repo: 'acme/api' },
      }),
      cancelled('api-31'),
    );
  });

  it('keeps the text off the branch once the evaluation merged: regression test', async () => {
    const { settle, handOver, world, pushed } = waiter();
    await handOver();
    world.issue = 'closed';
    assert.deepEqual(await settle(...onTap(), ended('merged')), succeeded);
    assert.deepEqual(pushed, [{ [CORRECTNESS]: 'Old lens text.', [CODE]: 'new code' }]);
  });
});
