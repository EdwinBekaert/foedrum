// What claude's stream reader makes of the blocks and messages it does not count.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readClaudeStream, type StreamReader } from '../../src/brewers/claude/stream.ts';
import {
  assistantLine,
  initLine,
  streamSession,
  toolResultLine,
  toolUse,
} from '../helpers/claude-stream-lines.ts';

const userLine = (content: unknown): string =>
  JSON.stringify({
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
    session_id: streamSession(1),
  });

const readerOf = (...after: string[]): StreamReader => {
  const reader = readClaudeStream(
    { sessionId: streamSession(1), tools: ['Read', 'Write', 'Bash'] },
    new Date(0),
  );
  for (const line of [initLine(), ...after]) reader.read(line, new Date(1000));
  return reader;
};

const write = assistantLine('msg_1', [toolUse('toolu_1', 'Write', { file_path: 'a.txt' })]);

describe('the blocks claude’s stream reader passes over', () => {
  it('reads only the text blocks of a failed call’s message', () => {
    const content = [
      { type: 'thinking', text: 'not said to anyone' },
      { type: 'text', text: 'Credit balance is too low' },
    ];
    const reader = readerOf(assistantLine('msg_1', content, { error: 'billing_error' }));
    assert.deepEqual(reader.facts().outOfTokens, { kind: 'credit' });
  });

  it('counts no edit and no tool error for a user message that is one string', () => {
    const reader = readerOf(write, userLine('go on'), toolResultLine('toolu_1'));
    assert.equal(reader.receipt().edits, 1);
    assert.deepEqual(reader.receipt().toolErrors, []);
  });

  it('counts the tool result beside a block that is none', () => {
    const content = [
      { type: 'text', text: 'a note' },
      { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' },
    ];
    const reader = readerOf(write, userLine(content));
    assert.equal(reader.receipt().edits, 1);
    assert.deepEqual(reader.receipt().toolErrors, []);
  });

  it('counts no edit for the result of a call it never saw', () => {
    const reader = readerOf(write, toolResultLine('toolu_unseen'));
    assert.equal(reader.receipt().edits, 0);
  });
});
