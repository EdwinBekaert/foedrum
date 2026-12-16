// When a pull request ended (#1733): the event carries the time the intake read the end, the fold
// keeps the latest, and `recordEndsOf` stamps the event with its clock.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { type PullRequestEnded, recordEndsOf } from '../../src/engine/intake.ts';
import type { PullRequestState } from '../../src/engine/issue-claims.ts';
import { claimed, onTap } from '../helpers/claimed-orders.ts';
import { eventBuilders } from '../helpers/events.ts';
import { endedAs } from '../helpers/pull-request-ledger.ts';

const first = 'https://github.com/acme/web/pull/31';
const second = 'https://github.com/acme/web/pull/32';

describe('the fold of pull_request.ended', () => {
  it('keeps no end time while no pull request ended', () => {
    const state = fold([...claimed('web-8', 8, 20), onTap('web-8', first)]);
    assert.equal(state.batches.get('web-8')?.pullRequestEndedAt, undefined);
  });

  it('keeps the time of the latest end, not the first', () => {
    const state = fold([
      ...claimed('web-8', 8, 20),
      onTap('web-8', first, second),
      endedAs('web-8', first, 'merged', '2026-12-01T10:00:00.000Z'),
      endedAs('web-8', second, 'closed', '2026-12-02T11:30:00.000Z'),
    ]);
    assert.equal(state.batches.get('web-8')?.pullRequestEndedAt, '2026-12-02T11:30:00.000Z');
  });
});

describe('recordEndsOf', () => {
  it('records each end that is merged or closed at the time of its clock, and an open pull request not at all', async () => {
    const state = fold([...claimed('web-8', 8, 20), onTap('web-8', first, second)]);
    const batch = state.batches.get('web-8');
    assert.ok(batch !== undefined);
    const answers: Record<string, PullRequestState> = { [first]: 'merged', [second]: 'open' };
    const recorded: PullRequestEnded[] = [];
    const stamps = [new Date('2026-12-03T09:00:00.000Z'), new Date('2026-12-03T09:00:05.000Z')];
    await recordEndsOf(
      batch,
      [first, second],
      {
        tracker: { pullRequest: async (url) => answers[url] ?? 'open' },
        record: (event) => recorded.push(event),
        failed: () => assert.fail('no read fails'),
        clock: () => stamps.shift() ?? assert.fail('the clock is read once per end'),
      },
      new AbortController().signal,
    );
    assert.deepEqual(recorded, [
      eventBuilders['pull_request.ended']({
        batchId: 'web-8',
        pullRequest: first,
        state: 'merged',
        at: '2026-12-03T09:00:00.000Z',
      }),
    ]);
  });
});
