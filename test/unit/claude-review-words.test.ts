// The command line of a review's claude session holds only flags the claude object lists, so the
// guard over src/ and defaults/ knows each of them.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { reviewSessionRun } from '../../src/brewers/review-session.ts';

describe("the flags of a review's claude session", () => {
  it('are all listed by the claude object, the one for the shape of its answer included', () => {
    const { args } = reviewSessionRun({
      model: 'claude-haiku-5-5',
      effort: 'low',
      settingsFile: resolve('review.json'),
      sessionId: '00000000-0000-4000-8000-000000000001',
    });
    const flags = args.filter((arg) => arg.startsWith('--'));
    assert.ok(flags.includes('--json-schema'), `${flags}`);
    const listed = claudeAgent.words().flags;
    assert.deepEqual(
      flags.filter((flag) => !listed.includes(flag)),
      [],
    );
    const answer = JSON.parse(args[args.indexOf('--json-schema') + 1] ?? '') as { type?: string };
    assert.equal(answer.type, 'object');
  });
});
