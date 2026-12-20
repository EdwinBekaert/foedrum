// The text of the issue a stocktake's order opens as: held for a person to refine, whether or not
// the plan marked it ready, with the reason its entry gives or else the one that every such order
// shares (docs/design/recipes/defaults.md). Pure: the body is built from the batch and the plan's entry.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { bodyOf, heldEntry } from '../../src/engine/plan-issues.ts';
import type { PlannedSubOrder } from '../../src/schemas/plan.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const entry = (more: Partial<PlannedSubOrder> = {}): PlannedSubOrder => ({
  id: 'guard',
  title: 'Guard the wait',
  repo: 'acme/api',
  size: { lines: 30, mechanism: 'one guard' },
  doneWhen: ['the wait ends'],
  touches: [{ path: 'src/wait.ts' }],
  dependencies: [],
  recipe: 'tdd',
  why: 'a test can pin it',
  ready: true,
  ...more,
});

const batch = fold(findingsStopEvents()).batches.get('b1');
assert.ok(batch !== undefined);

const bodyOfHeld = (more: Partial<PlannedSubOrder> = {}): string =>
  bodyOf(batch, 100, 'walk-through', heldEntry(entry(more)), 0);

describe("the body of a stocktake's held order (ADR 1881b)", () => {
  it('tells an order the plan marked ready that a person refines it first, from a stocktake’s walk-through', () => {
    assert.match(
      bodyOfHeld(),
      /- Not ready: it came from a stocktake's walk-through: refine it, add its recipe label and take needs-refinement off/,
    );
    assert.doesNotMatch(bodyOf(batch, 100, 'walk-through', entry(), 0), /Not ready/);
  });

  it('keeps the reason of an order the plan marked not ready, and adds no second one', () => {
    const body = bodyOfHeld({ ready: false, refinement: 'the flags are open' });
    assert.match(body, /- Not ready: the flags are open/);
    assert.doesNotMatch(body, /walk-through/);
    assert.equal(body.split('\n').filter((text) => text.startsWith('- Not ready')).length, 1);
  });

  it('still names the recipe the plan proposes, for the person who gives it its label', () => {
    assert.match(bodyOfHeld(), /- Recipe `tdd`: a test can pin it/);
  });
});
