// The stand-in runner of serve's tests ends an attempt whose plan cannot be made as the real runner
// does, so a test of serve never sees an ending serve would not meet.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defaultLimits } from '../helpers/brewing.ts';
import { unreachableOutcome } from '../helpers/failed-attempt.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe("the serve fixture's planning runner, when the plan cannot be made", () => {
  const f = serveFixture();
  const endingFor = async (reason: string) => {
    const runner = f.planningRunner(() => Promise.reject(new Error(reason)));
    const ref = { batchId: '12-1', stepId: 'brew', attempt: 1 };
    return (await runner.start({ ref, limits: defaultLimits }).ended).ending;
  };

  it('ends as GitHub not reached, which a retry passes, on a brief GitHub error (ADR 2131)', async () => {
    const reason = 'GitHub did not answer within 30000 ms';
    assert.deepEqual(
      await endingFor(reason),
      unreachableOutcome(`the brewer could not start: ${reason}`),
    );
  });

  it('ends failed, not retryable, on any other error', async () => {
    assert.deepEqual(await endingFor('the input "order" was not read'), {
      kind: 'failed',
      retryable: false,
      reason: 'the brewer could not start: the input "order" was not read',
    });
  });
});
