// The answers parseJobs refuses beyond those ci-ok-core.test.ts covers, each beside an answer with
// the same jobs list that it accepts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseJobs } from '../../scripts/ci-ok/core.ts';
import { apiJobRan, runJob } from '../helpers/ci-run.ts';

const job = runJob(5, 'check (ubuntu-latest)', 'success');
const answer = { jobs: [apiJobRan(5, 'check (ubuntu-latest)', 'success')] };

describe('parseJobs refusals', () => {
  it('refuses an answer that is not an object', () => {
    assert.throws(() => parseJobs('Not Found'), /jobs/);
    assert.deepEqual(parseJobs(answer), [job]);
  });

  it('refuses an answer whose jobs is not a list', () => {
    assert.throws(() => parseJobs({ jobs: 'none' }), /jobs/);
    assert.deepEqual(parseJobs(answer), [job]);
  });
});
