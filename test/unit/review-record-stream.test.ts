// What the record of a review reads in a user message of the session's stream: a block that is no
// tool result is passed over, and the results beside it still count.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { reviewEnd } from '../../src/engine/review-record.ts';
import { readFiles, reviewDone } from '../helpers/review-verdict.ts';

const stream = (events: unknown[]): string =>
  events.map((event) => JSON.stringify(event)).join('\n');

describe('the record of a review beside a user block that is no tool result', () => {
  const events = [
    { type: 'system', subtype: 'init', cwd: '/work' },
    {
      type: 'assistant',
      message: {
        id: 'm1',
        content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/work/a.js' } }],
      },
    },
    {
      type: 'user',
      message: {
        content: [
          { type: 'text', text: 'a note beside the result' },
          { type: 'tool_result', tool_use_id: 't1', content: 'the file' },
        ],
      },
    },
  ];

  it('counts the read of a result that stands after a text block', () => {
    const end = reviewEnd(
      reviewDone(readFiles('a.js'), ['a.js'], stream(events)),
      undefined,
      () => false,
    );
    assert.ok(end.kind === 'done');
    assert.deepEqual(end.read, ['a.js']);
    assert.equal(end.files[0]?.notShown, undefined);
  });

  it('counts no read of a call that only a text block answered', () => {
    const text = [
      events[0],
      events[1],
      { type: 'user', message: { content: [{ type: 'text', text: 'no result' }] } },
    ];
    const end = reviewEnd(
      reviewDone(readFiles('a.js'), ['a.js'], stream(text)),
      undefined,
      () => false,
    );
    assert.ok(end.kind === 'done');
    assert.deepEqual(end.read, []);
    assert.equal(end.files[0]?.notShown, true);
  });
});
