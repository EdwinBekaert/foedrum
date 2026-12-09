// Whether the fix round of a batch is over: it was sent back from a pull request, and every pull
// request it was sent back from has an end recorded (docs/design/intake/open-pull-requests.md).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { fixRoundEnded } from '../../src/engine/pull-request-fix.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  orderedWith,
  scheduled,
  step,
} from '../helpers/open-pull-request.ts';

const other = 'https://github.com/acme/web/pull/8';

const ended = (pullRequest: string, state: 'merged' | 'closed'): Event =>
  eventBuilders['pull_request.ended']({ batchId: 'b1', pullRequest, state });

/** The route of a round sent back from `pullRequest`. */
const routeFrom = (pullRequest: string) =>
  ({ from: OPEN, why: 'pull_request', pullRequest, head: firstHead }) as const;

/** `events` folded, and the predicate asked of batch b1. */
const roundEnded = (events: Event[]): boolean => {
  const batch = fold(events).batches.get('b1');
  assert.ok(batch, 'batch b1 is in the state');
  return fixRoundEnded(batch);
};

/** Batch b1 on tap with `pullRequests` after its first pass, brewing a round sent back from `from`. */
const sentBackFrom = (pullRequests: string[], from: string): Event[] => [
  ...orderedWith('b1', 'ale'),
  scheduled('b1', 'plan', 1),
  ...step('b1', 'plan', 1),
  eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests }),
  scheduled('b1', 'plan', 2, routeFrom(from)),
];

describe('fixRoundEnded', () => {
  it('is false for a batch that was never sent back from a pull request, whatever ended', () => {
    assert.equal(roundEnded([...openedOnTap(), ended(fixPullRequest, 'merged')]), false);
  });

  it('is false while the pull request the batch was sent back from has no end', () => {
    assert.equal(roundEnded(sentBackFrom([fixPullRequest], fixPullRequest)), false);
  });

  for (const state of ['merged', 'closed'] as const) {
    it(`is true once the pull request the batch was sent back from is recorded ${state}`, () => {
      const events = [
        ...sentBackFrom([fixPullRequest], fixPullRequest),
        ended(fixPullRequest, state),
      ];
      assert.equal(roundEnded(events), true);
    });
  }

  it('is false while one of two pull requests the batch was sent back from has no end', () => {
    const events = [
      ...sentBackFrom([fixPullRequest, other], fixPullRequest),
      ...step('b1', 'plan', 2),
      eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest, other] }),
      scheduled('b1', 'plan', 3, routeFrom(other)),
      ended(fixPullRequest, 'merged'),
    ];
    assert.equal(roundEnded(events), false);
  });

  it('is true once both pull requests the batch was sent back from have ended', () => {
    const events = [
      ...sentBackFrom([fixPullRequest, other], fixPullRequest),
      ...step('b1', 'plan', 2),
      eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest, other] }),
      scheduled('b1', 'plan', 3, routeFrom(other)),
      ended(fixPullRequest, 'merged'),
      ended(other, 'closed'),
    ];
    assert.equal(roundEnded(events), true);
  });

  it('is false when only a pull request the batch was not sent back from ended', () => {
    const events = [
      ...sentBackFrom([fixPullRequest, other], fixPullRequest),
      ended(other, 'merged'),
    ];
    assert.equal(roundEnded(events), false);
  });
});
