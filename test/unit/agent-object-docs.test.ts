// What the glossary and the record say of the agent's object.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const DOCS = join(import.meta.dirname, '..', '..', 'docs');
const read = (...path: string[]): string => readFileSync(join(DOCS, ...path), 'utf8');

/** The record of this change, whole; fails while it is not written. */
const record = (): string => {
  const file = readdirSync(join(DOCS, 'adr')).find((name) => /^1600h-.+\.md$/.test(name));
  assert.ok(file !== undefined, 'docs/adr/1600h-<slug>.md is not written');
  return read('adr', file);
};

describe('the documents of the agent object', () => {
  it('gives the agent object and the named agent their glossary entries', () => {
    const glossary = read('glossary.md');
    assert.match(glossary, /^\| \*\*Agent object\*\* \|/m);
    assert.match(glossary, /^\| \*\*Named agent\*\* \|/m);
  });

  it('lists the members of the object in the record', () => {
    const text = record();
    assert.match(text, /^# 1600h\. /);
    const members = [
      'name',
      'permissions',
      'login',
      'lastingRefusal',
      'refusedKey',
      'runTask',
      'continueTask',
      'read',
      'openSession',
      'sessionId',
      'takesSessionId',
      'hasSession',
      'insideSession',
      'sessionVariables',
      'canServe',
      'cannot',
      'modelNote',
      'ownFolders',
      'install',
      'words',
    ];
    assert.deepEqual(
      members.filter((member) => !new RegExp(`\`${member}\\b`).test(text)),
      [],
    );
  });

  it('names the two real runs after the merge in the record', () => {
    assert.match(record(), /two real runs/i);
  });

  it('says in the record what comes later: tell, canServe before a step, the messages and the panel', () => {
    const text = record();
    for (const later of [/`tell\b/, /#1599\b/, /#2229\b/, /#2230\b/]) {
      assert.match(text, later);
    }
  });
});
