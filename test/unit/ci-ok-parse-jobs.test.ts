// The answers parseJobs refuses beyond those ci-ok-core.test.ts covers, each beside an answer with
// the same jobs list that it accepts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseJobs } from '../../scripts/ci-ok/core.ts';

const job = { name: 'check (ubuntu-latest)', conclusion: 'success', runner_id: 5 };

describe('parseJobs refusals', () => {
  it('refuses an answer that is not an object', () => {
    assert.throws(() => parseJobs('Not Found'), /jobs/);
    assert.deepEqual(parseJobs({ jobs: [job] }), [job]);
  });

  it('refuses an answer whose jobs is not a list', () => {
    assert.throws(() => parseJobs({ jobs: 'none' }), /jobs/);
    assert.deepEqual(parseJobs({ jobs: [job] }), [job]);
  });
});
