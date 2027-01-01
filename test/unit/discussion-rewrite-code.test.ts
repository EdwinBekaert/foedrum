// What a rewrite takes a ticket to have had: what GitHub acted on, not what stood in code or in a
// hidden comment.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { harmless } from '../../src/engine/talk-text.ts';
import {
  discussing,
  issueOf,
  removeBreweries,
  talkBrewery,
  ticket,
} from '../helpers/discussion.ts';

afterEach(removeBreweries);

const typed = (text: string): string => text.replaceAll('\r\n', '\n');

describe('what a ticket held only where GitHub acts on nothing', () => {
  const old = [
    '- [ ] add `@types/node`',
    '',
    '- ```ts',
    '  @Component()',
    '  ```',
    '',
    'Then:',
    '',
    '    @decorated',
    '',
    '<!-- ask @hidden, which fixes #3 -->',
    'See #3.',
    '',
    '~~~',
    '@unclosed',
  ].join('\r\n');

  it('stays there as it was', () => {
    assert.equal(harmless(typed(old), old), typed(old));
  });

  it('is made harmless anywhere else', () => {
    assert.equal(
      harmless('@types/node @Component @decorated @hidden fixes #3 @unclosed', old),
      'types/node Component decorated hidden #3 unclosed',
    );
  });

  it('keeps a closing keyword before an address that a full stop followed', () => {
    const had = 'Closes https://github.com/a/b/issues/3.';
    const now = 'Closes https://github.com/a/b/issues/3';
    assert.equal(harmless(now, had), now);
  });

  it('keeps a team mention the ticket had where a full stop now follows it', () => {
    assert.equal(harmless('Ask @acme/api.', 'By @acme/api today'), 'Ask @acme/api.');
  });

  it('is made harmless in a later list item that a backtick of an earlier one seems to hold', () => {
    const had = 'Run `npm i @types/node`.';
    assert.equal(harmless('- a ` b\n- @types/node ` c', had), '- a ` b\n- types/node ` c');
    assert.equal(
      harmless('1. a ` b\n2. ` x ` @types/node ` c', had),
      '1. a ` b\n2. ` x ` types/node ` c',
    );
    assert.equal(harmless('- a ` b\n- c\n\n`@types/node`', had), '- a ` b\n- c\n\n`@types/node`');
  });

  it('reads the title apart from the text, so a backtick in it pairs with none of the text', async () => {
    const made = talkBrewery({
      issues: [ticket(12, { title: 'The ` mark', body: 'Run `npm i @types/node`.' })],
    });
    await discussing(made, '#12', async (talk) => {
      assert.equal((await talk('read')).exitCode, 0);
      assert.equal((await talk('rewrite', 'Ask @types/node today')).exitCode, 0);
    });
    assert.equal(issueOf(made, 'acme/brewery', 12).body, 'Ask types/node today');
  });
});
