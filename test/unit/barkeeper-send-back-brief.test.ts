// The merge brief's "Changed since" line of a round that `send-back` started names its note, not the
// id the note has among the reviews: the command log is the real one on a store in memory, a batch
// brews through a fake recipe to On tap, and a fake code host takes the comment.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type MergeBriefHost, mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { SEND_BACK_IDS } from '../../src/schemas/events.ts';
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
});

describe('the merge brief of a round a note sent back', () => {
  it('names the send-back note', async () => {
    const log = createCommandLog({ store: openSqliteEventStore(':memory:'), recipes });
    const accept = (command: Parameters<typeof log.issue>[0]): void => {
      const decision = log.issue(command, now);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    const ledger = (key: Parameters<typeof effectKey.encode>[0], result: unknown): void =>
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
      });
    /** The latest attempt of `stepId`, started. */
    const started = (stepId: string) => {
      const attempts = log.state().batches.get('web-7')?.steps.get(stepId)?.attempts;
      const ref = { batchId: 'web-7', stepId, attempt: Math.max(...(attempts?.keys() ?? [])) };
      const at = '2026-10-15T12:00:00.000Z';
      accept({ kind: 'record', event: eventBuilders['step.started']({ at, ...ref }) });
      return ref;
    };
    const finish = (ref: ReturnType<typeof started>): void => {
      const output = { status: 'done' as const, summary: 'Done', assumptions: [] };
      accept({ kind: 'finish', ...ref, ending: { kind: 'succeeded', output } });
    };
    const open = (round: number, commit: string): void => {
      const ref = started(OPEN);
      ledger(pushKey('web-7', round), { branch: 'foedrum/web-7/acme.web', commit, from: 'start' });
      if (round === 1) ledger(pullRequestKey('web-7'), url);
      finish(ref);
    };

    accept({ kind: 'order', batchId: 'web-7', order: { issue: 7 } });
    accept({ kind: 'route', batchId: 'web-7', recipe: 'bare', reason: 'label', source: 'label' });
    finish(started('implement'));
    open(1, head);
    accept({
      kind: 'send-back',
      batchId: 'web-7',
      pullRequest: url,
      note: 'Name it.',
      by: 'ada',
      via: 'terminal',
    });
    const review = { kind: 'review' as const, reviews: [SEND_BACK_IDS + 1] };
    accept({ kind: 'fix_pull_request', batchId: 'web-7', pullRequest: url, head, cause: review });
    finish(started('implement'));
    open(2, fixed);
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId: 'web-7',
        pullRequest: url,
        head: fixed,
        checks: [{ name: 'ci/test', kind: 'check_run', conclusion: 'success' }],
      }),
    });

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
      await effects.target.apply(effectKey.encode(key));
    }

    assert.match(
      comments.at(-1) ?? '',
      /Round 2: send-back note 1 asked for changes on `aaaaaaaa`, and it pushed `ffffffff`\./,
    );
  });
});
