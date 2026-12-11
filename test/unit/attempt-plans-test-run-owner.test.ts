// The owner a brewer's test runs hold their check slot under (ADR 1788): one path segment made of
// the attempt's step, batch and number, so two attempts never share a lock file.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { testRunOwner } from '../../src/engine/test-run-slots.ts';
import { PathSafeId } from '../../src/schemas/ids.ts';

describe('testRunOwner (ADR 1788)', () => {
  it('names the attempt by its step, batch and number', () => {
    assert.equal(
      testRunOwner({ batchId: '91-1', stepId: 'implement', attempt: 3 }),
      'implement-91-1-3',
    );
  });

  it('names two attempts that differ in one part by two owners', () => {
    const base = { batchId: '91-1', stepId: 'implement', attempt: 3 };
    const owners = [
      testRunOwner(base),
      testRunOwner({ ...base, attempt: 4 }),
      testRunOwner({ ...base, batchId: '92-1' }),
      testRunOwner({ ...base, stepId: 'gauge' }),
    ];
    assert.equal(new Set(owners).size, 4);
  });

  it('gives one path segment a lock file may carry', () => {
    const owner = testRunOwner({ batchId: '91-1', stepId: 'implement', attempt: 3 });
    assert.ok(PathSafeId.safeParse(owner).success, owner);
  });
});
