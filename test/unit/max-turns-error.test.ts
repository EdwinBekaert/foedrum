// How claude's own stop at its --max-turns is read: its reader types an error result out of turns
// when it starts with claude's terminal reason `max_turns`, or its subtype `error_max_turns` when
// it has none, and nothing else is claude's turn limit; settleAttempt marks that fact.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readClaudeStream } from '../../src/brewers/claude-stream.ts';
import {
  type AttemptFacts,
  type AttemptLimits,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { initLine, resultLine, streamSession } from '../helpers/claude-stream-lines.ts';

const resumable: AttemptLimits = {
  outDoc: { file: 'plan.md', schema: OutDocFrontmatter },
  maxTurns: 100,
  resumable: true,
};
/** What the reader makes of an error result that holds `fields`. */
const readResult = (fields: Record<string, unknown>) => {
  const reader = readClaudeStream({ sessionId: streamSession(1), tools: ['Read'] }, new Date(0));
  const result = resultLine({ is_error: true, ...fields });
  for (const line of [initLine(['Read']), result]) reader.read(line, new Date(0));
  return reader.facts();
};
const exited = (read: ReturnType<typeof readResult>): AttemptFacts => ({
  ...read,
  exit: { kind: 'exited', code: 1 },
  outDoc: undefined,
  sessionStarted: true,
});
/** The facts of a run whose error result says `error`: its terminal reason, then words. */
const stopped = (error: string): AttemptFacts => {
  const [reason = '', said] = error.split(': ', 2);
  return exited(readResult({ terminal_reason: reason, result: said ?? '' }));
};
const isMarked = (facts: AttemptFacts): boolean => {
  const ending = settleAttempt(facts, resumable);
  return facts.outOfTurns === true && ending.kind === 'failed' && ending.overran === 'turns';
};
const marked = (error: string): boolean => isMarked(stopped(error));

describe('settleAttempt: the forms of claude’s stop at --max-turns (ADR 0457)', () => {
  it('marks a stop whose terminal reason is max_turns, with or without what claude said', () => {
    assert.equal(marked('max_turns: Reached maximum number of turns (1)'), true);
    assert.equal(marked('max_turns'), true);
  });

  it('marks a stop that has no terminal reason, by its subtype', () => {
    for (const result of ['Reached maximum number of turns (1)', undefined]) {
      const facts = exited(readResult({ subtype: 'error_max_turns', result }));
      assert.equal(isMarked(facts), true, result);
    }
  });

  it('marks no other error, though it mentions max_turns or starts like it', () => {
    for (const error of [
      'api_error: max_turns',
      'max_turns_exceeded: too many',
      'max_turnstile: x',
      'error_max_turns2',
      'overloaded_error',
    ]) {
      const facts = stopped(error);
      assert.equal(facts.outOfTurns, undefined, error);
      assert.deepEqual(
        settleAttempt(facts, resumable),
        { kind: 'failed', retryable: true, reason: `claude reported an error: ${error}` },
        error,
      );
    }
  });
});
