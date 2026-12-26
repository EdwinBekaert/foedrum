// What the texts about a round that `send-back` started call its note and who typed it: the merge
// brief, the reply on the pull request and why a batch is Stuck. The command log is the real one on
// a store in memory, the recipes and the code host are fakes: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeLane } from '../../src/cli/status.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type MergeBriefHost, mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { reviewReplyEffects } from '../../src/engine/review-reply.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { SEND_BACK_IDS } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { sendBackRecipes } from '../helpers/barkeeper-issues.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  firstHead,
  fixPullRequest,
  OPEN as OPEN_STEP,
  openedOnTap,
  pushed,
  secondHead,
  step,
} from '../helpers/open-pull-request.ts';

const url = 'https://github.com/acme/web/pull/12';
const now = new Date('2026-10-26T09:00:00.000Z');
const head = 'a'.repeat(40);
const fixed = 'f'.repeat(40);
const OPEN = 'open';
// A posted text may name who typed a note by the command's `by` (ada) or by gh's login: these
// tests pin the note and the Barkeeper around the name, not which of the two names it is.
const login = 'octocat';
const recipes = fakeRecipes({
  bare: fakeRecipe({
    steps: ['implement', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'implement' } },
    pullRequests: [],
  }),
});

describe('the texts of a round a note of the Barkeeper sent back', () => {
  it('name the send-back note, and the Barkeeper in the reply', async () => {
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
      via: 'once',
      barkeeperReason: 'the order names the flag',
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

    const threads = {
      find: async () => assert.fail('a note has no thread'),
      reply: async () => assert.fail('a note has no thread'),
      resolve: async () => assert.fail('a note has no thread'),
    };
    const wired = { host, threads, login };
    const replies = reviewReplyEffects(wired);
    for (const key of replies.due(log.state(), 'web-7')) {
      await replies.target.apply(effectKey.encode(key));
    }
    assert.match(
      comments.at(-1) ?? '',
      /remarks of send-back note 1 by (?:ada|octocat), typed by the Barkeeper:\n\n- the change as a whole: open/,
    );
  });

  it('name the Barkeeper in why the batch is Stuck once its rounds are used up', () => {
    const once = sendBackRecipes(undefined, 1);
    const store = openSqliteEventStore(':memory:');
    append(store, openedOnTap());
    const log = createCommandLog({ store, recipes: once });
    const sendBack = (note: string): void => {
      const by = { by: 'ada', via: 'once' as const, barkeeperReason: 'the order names the flag' };
      const command = { batchId: 'b1', pullRequest: fixPullRequest, note, ...by };
      const decision = log.issue({ kind: 'send-back', ...command }, now);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    const goesBack = (note: number): void => {
      const cause = { kind: 'review' as const, reviews: [SEND_BACK_IDS + note] };
      const command = { batchId: 'b1', pullRequest: fixPullRequest, head: firstHead, cause };
      const decision = log.issue({ kind: 'fix_pull_request', ...command }, now);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };

    sendBack('One.');
    goesBack(1);
    append(store, [
      ...step('b1', 'plan', 2),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: OPEN_STEP,
        attempt: 2,
        deadlineAt: '2026-10-27T09:00:00.000Z',
      }),
      pushed('b1', secondHead, 2),
      ...step('b1', OPEN_STEP, 2, { pullRequest: fixPullRequest }),
      eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest] }),
    ]);
    sendBack('Two.');
    const cause = { kind: 'review' as const, reviews: [SEND_BACK_IDS + 2] };
    const command = { batchId: 'b1', pullRequest: fixPullRequest, head: secondHead, cause };
    log.issue({ kind: 'fix_pull_request', ...command }, now);

    const batch = log.state().batches.get('b1');
    const lane = batch?.lane;
    assert.ok(batch && lane?.kind === 'stuck' && lane.reason.kind === 'pull_request_failed');
    assert.equal(lane.reason.cause?.kind, 'review');
    assert.deepEqual(
      lane.reason.cause?.kind === 'review' && lane.reason.cause.reviews.map(({ id }) => id),
      [SEND_BACK_IDS + 2],
    );
    assert.match(
      describeLane(batch, '100').detail,
      /after 1 round: send-back note 2 by ada, typed by the Barkeeper/,
    );
    assert.match(
      renderStatus(batch, undefined, { login }),
      /after 1 round: send-back note 2 by (?:ada|octocat), typed by the Barkeeper/,
    );
  });
});
