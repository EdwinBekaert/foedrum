// Which rounds merge the base at their start (ADR 0502): a route with a cause does, a failed
// check's round only when that check merges the base itself, never a round with no route. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type mergeRouteOf, startsWithMerge } from '../../src/engine/base-merge.ts';

type Route = NonNullable<ReturnType<typeof mergeRouteOf>>;

const tip = 'e'.repeat(40);
const mergesGreen = (stepId: string): boolean => stepId === 'green';

describe('startsWithMerge: a failed check merges the base at the start of its round only when the check merges it itself (ADR 0502)', () => {
  it("merges for a failed check of a step that merges the base, green's", () => {
    assert.equal(startsWithMerge({ from: 'green', why: 'failed' }, mergesGreen), true);
  });

  it("does not merge for a failed check of a step that does not, a red proof's", () => {
    assert.equal(startsWithMerge({ from: 'red', why: 'failed' }, mergesGreen), false);
  });

  it('merges for a check of any step whose failure names a conflict', () => {
    const route: Route = { from: 'red', why: 'failed', cause: { kind: 'conflict', tip } };
    assert.equal(startsWithMerge(route, mergesGreen), true);
  });

  it("merges for a pull request's route, whatever step it comes from", () => {
    const route: Route = {
      from: 'open',
      why: 'pull_request',
      pullRequest: 'https://github.com/o/r/pull/1',
      head: tip,
      cause: 'conflict',
      tip,
    };
    assert.equal(startsWithMerge(route, mergesGreen), true);
  });

  it('does not merge for no route, whatever steps merge the base', () => {
    assert.equal(
      startsWithMerge(undefined, () => true),
      false,
    );
  });
});
