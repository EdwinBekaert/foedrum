// How settleAttempt reads claude's own stop at its --max-turns (#1214, ADR 0457): the stream error
// starts with claude's terminal reason `max_turns`, or its subtype `error_max_turns` when it has
// none, and nothing else is claude's turn limit.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type AttemptFacts,
  type AttemptLimits,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';

const resumable: AttemptLimits = {
  outDoc: { file: 'plan.md', schema: OutDocFrontmatter },
  maxTurns: 100,
  resumable: true,
};
const stopped = (streamError: string): AttemptFacts => ({
  exit: { kind: 'exited', code: 1 },
  outDoc: undefined,
  denials: 0,
  deniedTools: [],
  turns: 3,
  sessionStarted: true,
  streamError,
});
const marked = (streamError: string): boolean => {
  const ending = settleAttempt(stopped(streamError), resumable);
  return ending.kind === 'failed' && ending.overran === 'turns';
};

describe('settleAttempt: the forms of claude’s stop at --max-turns (ADR 0457)', () => {
  it('marks a stop whose terminal reason is max_turns, with or without what claude said', () => {
    assert.equal(marked('max_turns: Reached maximum number of turns (1)'), true);
    assert.equal(marked('max_turns'), true);
  });

  it('marks a stop that has no terminal reason, by its subtype', () => {
    assert.equal(marked('error_max_turns: Reached maximum number of turns (1)'), true);
    assert.equal(marked('error_max_turns'), true);
  });

  it('marks no other error, though it mentions max_turns or starts like it', () => {
    for (const error of [
      'api_error: max_turns',
      'max_turns_exceeded: too many',
      'max_turnstile: x',
      'error_max_turns2',
      'overloaded_error',
    ]) {
      const ending = settleAttempt(stopped(error), resumable);
      assert.deepEqual(
        ending,
        { kind: 'failed', retryable: true, reason: `claude reported an error: ${error}` },
        error,
      );
    }
  });
});
