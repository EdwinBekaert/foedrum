// What the engine files of a Finer's out doc: the test findings of a done one, none when it left
// the key out; and no issue of a batch it does not have.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { filedIssues } from '../../src/engine/pre-existing-issues.ts';
import { testFindingsOf } from '../../src/schemas/out-doc.ts';
import { onTap } from '../helpers/claimed-orders.ts';
import { eventBuilders } from '../helpers/events.ts';

describe('filedIssues', () => {
  it('names none for a batch the state does not have', () => {
    assert.deepStrictEqual(filedIssues(fold([]), '12-1'), []);
  });

  it('names none for a merged batch whose step never succeeded', () => {
    const batchId = '12-1';
    const pullRequest = 'https://github.com/acme/web/pull/31';
    const state = fold([
      eventBuilders['batch.ordered']({ batchId }),
      eventBuilders['step.scheduled']({ batchId, stepId: 'fine' }),
      eventBuilders['step.started']({ batchId, stepId: 'fine' }),
      eventBuilders['step.finished']({
        batchId,
        stepId: 'fine',
        outcome: { kind: 'failed', retryable: true, reason: 'the run broke' },
      }),
      onTap(batchId, pullRequest),
      eventBuilders['pull_request.ended']({ batchId, pullRequest, state: 'merged' }),
    ]);
    assert.deepStrictEqual(filedIssues(state, batchId), []);
  });
});

describe('testFindingsOf', () => {
  const done = { status: 'done', summary: 'Fined', assumptions: [], unchanged: 'Already small' };

  it('gives none for a done Finer that left testFindings out', () => {
    assert.deepStrictEqual(testFindingsOf(done), []);
  });

  it('gives none for a Finer that was not done, whatever it reports', () => {
    const testFindings = [{ file: 'test/a.test.ts', why: 'It cannot fail' }];
    const blocked = { ...done, status: 'blocked', blockerKind: 'environment', testFindings };
    assert.deepStrictEqual(testFindingsOf(blocked), []);
  });
});
