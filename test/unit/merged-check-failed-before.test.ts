// The route input of a failing merged-tree check names a repeat only for the same check: another
// check that failed on that head and tip still leaves the round its one finding.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { fold } from '../../src/engine/fold.ts';
import { eventBuilders } from '../helpers/events.ts';
import { approved, attempt, ordered } from '../helpers/lens-events.ts';

const pullRequest = 'https://github.com/acme/api/pull/12';
const head = 'c'.repeat(40);
const tip = 'e'.repeat(40);

const failedCheck = (check: 'lint' | 'test') =>
  eventBuilders['pull_request.base_checked']({
    batchId: '12-1',
    pullRequest,
    branch: 'main',
    tip,
    head,
    failed: {
      result: 'exited',
      durationMs: 0,
      check,
      command: `npm run ${check}`,
      exitCode: 1,
      tail: `${check} failed`,
    },
  });

describe('the route input of a merged-tree check', () => {
  it('says nothing of an earlier failure when another check failed on that head and tip', () => {
    const batch = fold([
      ...ordered('12-1', 12, 'nip'),
      ...attempt('12-1', 'implement', 1, approved()),
      ...attempt('12-1', 'open-pull-request', 1, approved()),
      failedCheck('lint'),
      failedCheck('test'),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'implement',
        attempt: 2,
        deadlineAt: '2026-10-22T13:00:00.000Z',
        route: {
          from: 'open-pull-request',
          why: 'pull_request',
          pullRequest,
          head,
          cause: 'merged_check',
          tip,
        },
      }),
    ]).batches.get('12-1');
    assert.ok(batch);
    const route = routeOf(batch, { batchId: '12-1', stepId: 'implement', attempt: 2 }, () => '');
    assert.match(route?.text ?? '', /test failed/);
    assert.doesNotMatch(route?.text ?? '', /failed before/);
  });
});
