// What `foedrum status` and its watch board say of a batch on tap whose order is paused: the pause
// holds the fix round its pull request would start (`fixHeld`), so the row shows the pause, and,
// while a red check or a review asks for a round, that the round waits for it (#2042). Pure: the
// events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boardRow, statusRow } from '../../src/cli/status.ts';
import { fold, pauseOf, type State } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { reviewsRead } from '../helpers/answered-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  openedOnTap,
} from '../helpers/open-pull-request.ts';

const now = new Date('2026-12-19T19:00:00.000Z');
/** The pause of #100, the order `openedOnTap` brews. */
const paused = eventBuilders['order.paused']({
  order: { issue: 100 },
  by: 'ann',
  via: 'terminal',
  why: 'end of the day',
});
/**
 * b1 paused while it brews, as in the report (a pause is refused once every batch of the order is
 * on tap), then on tap with its pull request, and `more` after.
 */
const onTap = (...more: Event[]): State => {
  const opened = openedOnTap('b1');
  return fold([...opened.slice(0, -1), paused, ...opened.slice(-1), ...more]);
};
const batchOf = (state: State) => state.batches.get('b1') ?? assert.fail('b1 is ordered');
/** The last cell of b1's row in `foedrum status`: what it does and waits for. */
const detailOf = (state: State): string =>
  statusRow(state, batchOf(state), new Map(), now)[3] ?? '';
const waits = 'fix round waits: paused, `foedrum continue #100` lets it run';

describe('a batch on tap under a pause of its order (#2042)', () => {
  it('shows the pause on its row of foedrum status, beside the pull request it waits on', () => {
    const detail = detailOf(onTap());
    assert.ok(detail.includes(fixPullRequest), detail);
    assert.match(detail, /paused by ann: end of the day/);
  });

  it('shows the pause on its row of the watch board', () => {
    const state = onTap();
    assert.equal(boardRow(state, batchOf(state), now).paused, 'paused by ann: end of the day');
  });

  it('says its fix round waits on the pause while a check on its pull request failed', () => {
    const detail = detailOf(onTap(checksFinished('b1', firstHead)));
    assert.ok(detail.includes(waits), detail);
  });

  it('says its fix round waits on the pause while a review asks for changes', () => {
    const detail = detailOf(onTap(reviewsRead()));
    assert.ok(detail.includes(waits), detail);
  });

  it('says nothing of a fix round waiting once the order is continued: regression test', () => {
    const continued = eventBuilders['order.continued']({
      order: { issue: 100 },
      by: 'ann',
      via: 'terminal',
    });
    const detail = detailOf(onTap(checksFinished('b1', firstHead), continued));
    assert.ok(detail.includes(fixPullRequest), detail);
    assert.doesNotMatch(detail, /fix round waits|paused/);
  });

  it('keeps pauseOf passing over the batch on tap, which runs nothing: regression test', () => {
    const state = onTap();
    assert.notEqual(state.pauses.orders.size, 0);
    assert.equal(pauseOf(state, batchOf(state)), undefined);
  });
});
