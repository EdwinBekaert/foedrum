// The merge brief's "Changed since" line of a review round names the reviews its retry took on
// beside the review that sent the round back (ADR 0534): the command log is the real one on a store
// in memory, a batch brews through a fake recipe to On tap, and a fake code host takes the comment.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type MergeBriefHost, mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { AskedReview, HeadCheck } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const url = 'https://github.com/acme/web/pull/12';
const now = new Date('2026-10-26T09:00:00.000Z');
const head = 'a'.repeat(40);
const fixed = 'f'.repeat(40);
const OPEN = 'open';
const recipes = fakeRecipes({
  bare: fakeRecipe({
    steps: ['implement', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'implement' } },
    pullRequests: [],
  }),
  tasted: fakeRecipe({
    steps: ['implement', 'taste', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'implement' }, taste: { findings: 'implement' } },
    pullRequests: [],
  }),
});
const done: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};
const crashed: Ending = { kind: 'failed', retryable: true, reason: 'claude crashed' };
const passed: HeadCheck = { name: 'ci/test', kind: 'check_run', conclusion: 'success' };
const asked = (id: number, by: string): AskedReview => ({ id, by, body: 'Name it.', comments: [] });

describe('the merge brief names the reviews a round took on (#1378, ADR 0534)', () => {
  let store: EventStore;
  let log: CommandLog;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const ledger = (key: Parameters<typeof effectKey.encode>[0], result: unknown): void =>
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
    });
  /** The latest scheduled attempt of `stepId`, started and ended with `ending`. */
  const run = (stepId: string, ending: Ending = done): void => {
    const attempts = log.state().batches.get('web-7')?.steps.get(stepId)?.attempts;
    const ref = { batchId: 'web-7', stepId, attempt: Math.max(...(attempts?.keys() ?? [])) };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    accept({ kind: 'finish', ...ref, ending });
  };
  /** The action's attempt: `round`'s push at `commit` recorded, and the pull request opened. */
  const open = (round: number, commit: string): void => {
    const attempts = log.state().batches.get('web-7')?.steps.get(OPEN)?.attempts;
    const ref = { batchId: 'web-7', stepId: OPEN, attempt: Math.max(...(attempts?.keys() ?? [])) };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    ledger(pushKey('web-7', round), { branch: 'foedrum/web-7/acme.web', commit, from: 'start' });
    if (round === 1) ledger(pullRequestKey('web-7'), url);
    accept({ kind: 'finish', ...ref, ending: done });
  };
  const read = (reviews: AskedReview[]): void =>
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.reviews_read']({
        batchId: 'web-7',
        pullRequest: url,
        reviews,
      }),
    });

  /** Review 81 sent the batch back, and review 95 is recorded while the round's Cellarman runs. */
  const sentBack = (recipe: 'bare' | 'tasted' = 'bare'): void => {
    accept({ kind: 'order', batchId: 'web-7', order: { issue: 7 } });
    accept({ kind: 'route', batchId: 'web-7', recipe, reason: 'label', source: 'label' });
    run('implement');
    if (recipe === 'tasted') run('taste');
    open(1, head);
    read([asked(81, 'ann')]);
    accept({
      kind: 'fix_pull_request',
      batchId: 'web-7',
      pullRequest: url,
      head,
      cause: { kind: 'review', reviews: [81] },
    });
    read([asked(95, 'bob')]);
  };
  const pushedRound = (): void => {
    open(2, fixed);
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId: 'web-7',
        pullRequest: url,
        head: fixed,
        checks: [passed],
      }),
    });
  };

  /** The merge brief the batch's effects post, the latest comment. */
  const brief = async (): Promise<string> => {
    const comments: string[] = [];
    const host: MergeBriefHost = {
      find: async () => undefined,
      create: async (_repo, _number, body) => comments.push(body),
      title: async () => 'Add a --json flag',
      hidden: async () => 'shown',
      hide: async () => 'hidden',
    };
    const effects = mergeBriefEffects({ host, recipes, redProof: () => undefined });
    for (const key of effects.due(log.state(), 'web-7')) {
      const encoded = effectKey.encode(key);
      const result = await effects.target.apply(encoded);
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: encoded, result }),
      });
    }
    return comments.at(-1) ?? '';
  };
  const round2 =
    /Round 2: reviews 81, 95 asked for changes on `aaaaaaaa`, and it pushed `ffffffff`\./;

  it('says a round that took review 95 on asked for changes with review 81', async () => {
    sentBack();
    // The round's Cellarman crashes, and its retry takes review 95 on.
    run('implement', crashed);
    run('implement');
    pushedRound();
    assert.match(await brief(), round2);
  });

  it('says it of a round whose findings round took review 95 on', async () => {
    sentBack('tasted');
    run('implement');
    // A Taster's findings send the Cellarman back before the push: its round takes review 95 on.
    run('taste', { kind: 'blocked', blockerKind: 'findings', summary: 'Too bitter' });
    run('implement');
    run('taste');
    pushedRound();
    assert.match(await brief(), round2);
  });
});
