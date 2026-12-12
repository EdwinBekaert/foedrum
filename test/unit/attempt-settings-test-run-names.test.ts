// The two variables the driver gives a brewer's session for its test runs' slot (ADR 1788) are
// names the runner sets: an agent's settings `env` is applied over the session's, so it may not
// set them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BREWERY_DIR_VAR, TEST_RUN_OWNER_VAR } from '../../src/engine/test-run-slots.ts';
import { AgentSettings } from '../../src/schemas/attempt-settings.ts';

describe('an agent’s env and the variables of a test run’s slot (ADR 1788)', () => {
  for (const name of [BREWERY_DIR_VAR, TEST_RUN_OWNER_VAR]) {
    it(`refuses ${name}, in any case, at the name and with the runner as the reason`, () => {
      for (const spelled of [name, name.toLowerCase()]) {
        const result = AgentSettings.safeParse({ env: { [spelled]: 'x' } });
        assert.equal(result.success, false, `${spelled} was accepted`);
        const issue = result.error?.issues[0];
        assert.deepEqual(issue?.path, ['env', spelled]);
        assert.match(issue?.message ?? '', /runner/i, spelled);
      }
    });
  }

  it('accepts names that only look like them: regression test', () => {
    const env = { FOEDRUM_BREWERY_DIRS: 'x', FOEDRUM_TEST_RUN: 'x' };
    assert.equal(AgentSettings.safeParse({ env }).success, true);
  });
});
