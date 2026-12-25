// How a reason names the check of a reading that is no named check: the repository's setup and a
// Brewery's literal command, by the line as it ran.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkOf } from '../../src/engine/status-comment.ts';
import type { GravityReading } from '../../src/schemas/events.ts';

const failed = (more: { setup?: true; command: string }): GravityReading => ({
  result: 'exited',
  exitCode: 1,
  tail: '',
  durationMs: 1,
  ...more,
});

describe('the name of the check a reading is of', () => {
  it("names the repository's setup by its command: regression test", () => {
    assert.equal(checkOf(failed({ setup: true, command: 'npm ci' })), 'the setup "npm ci"');
  });

  it('names a literal command by the command alone: regression test', () => {
    assert.equal(checkOf(failed({ command: 'make test' })), 'the check "make test"');
  });
});
