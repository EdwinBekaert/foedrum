// Where editGuidance writes a new member and how it lays it out (ADR 1190c): the shapes of text
// that guidance-edit.test.ts does not reach, with the exact text each gives.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { editGuidance } from '../../src/engine/guidance-edit.ts';

const lines = (...rows: string[]): string => rows.join('\n');

describe('editGuidance: the layout of a new member', () => {
  it('skips number, boolean and null values to find where guidance is', () => {
    const text = '{ "retries": 3, "ok": true, "none": null, "ratio": -1.5e3, "steps": [] }\n';
    assert.equal(
      editGuidance(text, 'chooseWhen', 'a'),
      '{ "guidance": { "chooseWhen": "a" }, "retries": 3, "ok": true, "none": null, "ratio": -1.5e3, "steps": [] }\n',
    );
  });

  it('writes the first member after the brace when the object is on one line', () => {
    assert.equal(
      editGuidance('{ "name": "stout" }\n', 'notWhen', 'b'),
      '{ "guidance": { "notWhen": "b" }, "name": "stout" }\n',
    );
    assert.equal(
      editGuidance('{ "guidance": { "chooseWhen": "a" } }\n', 'notWhen', 'b'),
      '{ "guidance": { "notWhen": "b", "chooseWhen": "a" } }\n',
    );
  });

  it('writes the only member of an empty object laid out over lines on a line of its own', () => {
    assert.equal(
      editGuidance('{\n}\n', 'notWhen', 'b'),
      lines('{', '  "guidance": {', '    "notWhen": "b"', '  }', '}', ''),
    );
    assert.equal(
      editGuidance(lines('{', '    "guidance": {', '    }', '}', ''), 'notWhen', 'b'),
      lines('{', '    "guidance": {', '      "notWhen": "b"', '    }', '}', ''),
    );
  });

  it('indents a new member as the first member of the object is', () => {
    assert.equal(
      editGuidance(lines('{', '    "name": "stout"', '}', ''), 'bestUsed', 'c'),
      lines(
        '{',
        '    "guidance": {',
        '      "bestUsed": "c"',
        '    },',
        '    "name": "stout"',
        '}',
        '',
      ),
    );
  });
});

describe('editGuidance: which member it finds', () => {
  it('finds a guidance member whose name is written with an escape', () => {
    const text = '{ "guid\\u0061nce": { "notWhen": "a" } }\n';
    assert.equal(editGuidance(text, 'notWhen', 'b'), '{ "guid\\u0061nce": { "notWhen": "b" } }\n');
  });

  it('writes to the last of two members of the same name, as the parser reads it', () => {
    const text = '{ "guidance": { "notWhen": "a", "notWhen": "b" } }\n';
    assert.equal(
      editGuidance(text, 'notWhen', 'c'),
      '{ "guidance": { "notWhen": "a", "notWhen": "c" } }\n',
    );
    const twice = '{ "guidance": { "chooseWhen": "a" }, "guidance": { "chooseWhen": "b" } }\n';
    assert.equal(
      editGuidance(twice, 'chooseWhen', 'c'),
      '{ "guidance": { "chooseWhen": "a" }, "guidance": { "chooseWhen": "c" } }\n',
    );
  });
});

describe('editGuidance: what it refuses', () => {
  it('refuses a field that only the prototype of the schema holds', () => {
    assert.throws(
      () => editGuidance('{}\n', 'constructor' as 'chooseWhen', 'a'),
      /Unknown guidance field "constructor"/,
    );
  });

  it('refuses a recipe whose guidance is null', () => {
    assert.throws(
      () => editGuidance('{ "guidance": null }\n', 'notWhen', 'b'),
      /guidance of a recipe must be a JSON object/,
    );
  });
});
