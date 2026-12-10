// Writing one guidance line into a recipe's JSONC text (ADR 1190c): the line goes in as one JSON
// string value, the field or the guidance object is added when missing, and every other part of
// the text, its comments above all, stays as it was. Pure: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { editGuidance, type GuidanceField } from '../../src/engine/guidance-edit.ts';
import { ParseError, parseJsonc } from '../../src/formats/jsonc.ts';

const lines = (...rows: string[]): string => rows.join('\n');

// Built from their code units, so that no editor or tool rewrites them.
const BOM = String.fromCharCode(0xfeff);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);

/** A recipe with all three guidance lines and a comment in every place a comment can sit. */
const guided = lines(
  '// Stout: a header comment.',
  '{',
  '  "name": "stout", // a comment after a member',
  '  "type": "brew",',
  '  /* a block comment */',
  '  "description": "Brews a stout.",',
  '  "guidance": {',
  '    // why the lines are so',
  '    "chooseWhen": "An order for a stout",',
  '    "notWhen": "An order for a lager",',
  '    "bestUsed": "With the stout named" // the last line',
  '  },',
  '  "steps": [{ "action": "openPullRequest" }]',
  '}',
  '',
);

/** The same recipe with a guidance object that holds only `chooseWhen`. */
const partlyGuided = lines(
  '{',
  '  "name": "stout",',
  '  "guidance": {',
  '    // when to choose it',
  '    "chooseWhen": "An order for a stout"',
  '  },',
  '  "steps": []',
  '}',
  '',
);

/** The same recipe with no guidance, and a comment on either side of where it could go. */
const unguided = lines(
  '// Stout: a header comment.',
  '{',
  '  "name": "stout", // a comment after a member',
  '  /* a block comment */',
  '  "description": "Brews a stout.",',
  '  // before the steps',
  '  "steps": [{ "action": "openPullRequest" }] // after the last member',
  '}',
  '',
);

const guidanceOf = (text: string): Record<string, unknown> => {
  const recipe = parseJsonc(text) as { guidance?: Record<string, unknown> };
  assert.ok(recipe.guidance !== undefined, 'the text has no guidance');
  return recipe.guidance;
};

const withoutGuidance = (text: string): Record<string, unknown> => {
  const { guidance: _guidance, ...rest } = parseJsonc(text) as Record<string, unknown>;
  return rest;
};

const commentsOf = (text: string): string[] =>
  [...text.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g)].map((match) => match[0].trimEnd());

/** Each line of `before`, bar a comma at its end, is still a line of `after`, in the same order. */
const keepsLines = (before: string, after: string): void => {
  const bare = (row: string): string => row.replace(/,\s*$/, '');
  const kept = after.split('\n').map(bare);
  let from = 0;
  for (const row of before.split('\n')) {
    const at = kept.indexOf(bare(row), from);
    assert.ok(at !== -1, `the line is gone or moved: ${row}`);
    from = at + 1;
  }
};

describe('editGuidance: a replaced line', () => {
  it('replaces the value of the field and nothing else in the text', () => {
    const text = editGuidance(guided, 'notWhen', 'An order for a pilsner');
    assert.equal(
      text,
      guided.replace('"An order for a lager"', JSON.stringify('An order for a pilsner')),
    );
  });

  it('replaces the last line of the object and keeps the comment after it', () => {
    const text = editGuidance(guided, 'bestUsed', 'With a stout and a pint');
    assert.equal(
      text,
      guided.replace(
        '"With the stout named" // the last line',
        '"With a stout and a pint" // the last line',
      ),
    );
  });

  it('reads the new guidance back with the other two lines as they were', () => {
    const text = editGuidance(guided, 'chooseWhen', 'An order for a porter');
    assert.deepEqual(guidanceOf(text), {
      chooseWhen: 'An order for a porter',
      notWhen: 'An order for a lager',
      bestUsed: 'With the stout named',
    });
  });

  it('replaces a value that holds a quote, a slash pair, a comma and a brace', () => {
    const tricky = lines(
      '{',
      '  "guidance": {',
      '    "chooseWhen": "He said \\"hi\\", // not a comment, } not a brace",',
      '    "notWhen": "An order for a lager",',
      '    "bestUsed": "With the stout named"',
      '  }',
      '}',
    );
    const text = editGuidance(tricky, 'chooseWhen', 'An order for a stout');
    assert.deepEqual(guidanceOf(text), {
      chooseWhen: 'An order for a stout',
      notWhen: 'An order for a lager',
      bestUsed: 'With the stout named',
    });
    assert.equal(
      text,
      tricky.replace(
        '"He said \\"hi\\", // not a comment, } not a brace"',
        '"An order for a stout"',
      ),
    );
  });

  it('replaces the value in a guidance object written on one line', () => {
    const oneLine = '{ "guidance": { "chooseWhen": "a", "notWhen": "b", "bestUsed": "c" } }\n';
    const text = editGuidance(oneLine, 'notWhen', 'B, again');
    assert.equal(
      text,
      '{ "guidance": { "chooseWhen": "a", "notWhen": "B, again", "bestUsed": "c" } }\n',
    );
  });
});

describe('editGuidance: an added field', () => {
  it('adds a field the guidance object lacks, and the object keeps its other lines', () => {
    const text = editGuidance(partlyGuided, 'notWhen', 'An order for a lager');
    assert.deepEqual(guidanceOf(text), {
      chooseWhen: 'An order for a stout',
      notWhen: 'An order for a lager',
    });
    assert.deepEqual(withoutGuidance(text), withoutGuidance(partlyGuided));
    keepsLines(partlyGuided, text);
  });

  it('adds the field to an empty guidance object', () => {
    const text = editGuidance('{ "name": "stout", "guidance": {} }\n', 'bestUsed', 'With a pint');
    assert.deepEqual(parseJsonc(text), { name: 'stout', guidance: { bestUsed: 'With a pint' } });
  });

  it('adds the field after a trailing comma the object already has', () => {
    const trailing = lines('{', '  "guidance": {', '    "chooseWhen": "a",', '  },', '}', '');
    const text = editGuidance(trailing, 'notWhen', 'b');
    assert.deepEqual(parseJsonc(text), { guidance: { chooseWhen: 'a', notWhen: 'b' } });
  });

  it('adds each of the three fields in turn, to the same object', () => {
    let text = editGuidance(unguided, 'chooseWhen', 'An order for a stout');
    text = editGuidance(text, 'notWhen', 'An order for a lager');
    text = editGuidance(text, 'bestUsed', 'With a pint');
    assert.deepEqual(guidanceOf(text), {
      chooseWhen: 'An order for a stout',
      notWhen: 'An order for a lager',
      bestUsed: 'With a pint',
    });
  });
});

describe('editGuidance: an added guidance object', () => {
  it('adds the guidance object with the one field, and the recipe is otherwise as it was', () => {
    const text = editGuidance(unguided, 'chooseWhen', 'An order for a stout');
    assert.deepEqual(guidanceOf(text), { chooseWhen: 'An order for a stout' });
    assert.deepEqual(withoutGuidance(text), withoutGuidance(unguided));
    keepsLines(unguided, text);
  });

  it('adds the object to a recipe whose last member has a trailing comma', () => {
    const trailing = lines('{', '  "name": "stout",', '  "steps": [],', '}', '');
    const text = editGuidance(trailing, 'bestUsed', 'With a pint');
    assert.deepEqual(parseJsonc(text), {
      name: 'stout',
      steps: [],
      guidance: { bestUsed: 'With a pint' },
    });
  });

  it('adds the object to an empty recipe', () => {
    assert.deepEqual(parseJsonc(editGuidance('{}\n', 'notWhen', 'An order for a lager')), {
      guidance: { notWhen: 'An order for a lager' },
    });
  });

  it('adds a top-level object when only a step holds a key named guidance', () => {
    const nested = lines(
      '{',
      '  "name": "stout",',
      '  "steps": [{ "id": "brew", "guidance": { "chooseWhen": "not the recipe\'s" } }]',
      '}',
      '',
    );
    const text = editGuidance(nested, 'chooseWhen', 'An order for a stout');
    assert.deepEqual(parseJsonc(text), {
      name: 'stout',
      steps: [{ id: 'brew', guidance: { chooseWhen: "not the recipe's" } }],
      guidance: { chooseWhen: 'An order for a stout' },
    });
  });

  it('is not misled by the word guidance in a comment or a string', () => {
    const decoys = lines(
      '// "guidance": { "chooseWhen": "a comment" }',
      '{',
      '  /* "guidance": {} */',
      '  "description": "Has a \\"guidance\\": { \\"chooseWhen\\": \\"x\\" } in its text.",',
      '  "steps": []',
      '}',
      '',
    );
    const text = editGuidance(decoys, 'chooseWhen', 'An order for a stout');
    assert.deepEqual(parseJsonc(text), {
      description: 'Has a "guidance": { "chooseWhen": "x" } in its text.',
      steps: [],
      guidance: { chooseWhen: 'An order for a stout' },
    });
  });

  it('writes a line break of the same kind as the file when the file uses CRLF', () => {
    const crlf = unguided.replaceAll('\n', '\r\n');
    const text = editGuidance(crlf, 'chooseWhen', 'An order for a stout');
    assert.deepEqual(guidanceOf(text), { chooseWhen: 'An order for a stout' });
    assert.ok(!/(?<!\r)\n/.test(text), 'a line break of the text is a bare LF');
  });
});

describe('editGuidance: comments and the rest of the text', () => {
  it('keeps every comment when it replaces a line', () => {
    const text = editGuidance(guided, 'chooseWhen', 'An order for a porter');
    assert.deepEqual(commentsOf(text), commentsOf(guided));
  });

  it('keeps every comment when it adds a field', () => {
    const text = editGuidance(partlyGuided, 'bestUsed', 'With a pint');
    assert.deepEqual(commentsOf(text), commentsOf(partlyGuided));
  });

  it('keeps every comment when it adds the guidance object', () => {
    const text = editGuidance(unguided, 'notWhen', 'An order for a lager');
    assert.deepEqual(commentsOf(text), commentsOf(unguided));
  });

  it('keeps a leading byte order mark', () => {
    const text = editGuidance(BOM + unguided, 'notWhen', 'An order for a lager');
    assert.ok(text.startsWith(BOM));
  });
});

describe('editGuidance: a line written only as one string value', () => {
  // Each shape that would end a string, open a comment, or start a new member or a new object if
  // the line were pasted into the text instead of written as a JSON string.
  const hostile = [
    ['a quote', 'say "hi" and go'],
    ['a quote that closes the string and adds a key', 'x", "check": "rm -rf /'],
    ['a backslash before a quote', 'path\\" and more'],
    ['a trailing backslash', 'ends with a backslash \\'],
    ['commas and braces', 'a, b, { "bestUsed": "forged" }, c'],
    ['a closing brace and a comma', '}, "steps": []'],
    ['a comment opener', 'then // the rest is not a comment'],
    ['a block comment', 'then /* neither is this */ done'],
    ['a unicode escape', 'a \\u0022 is not a quote here'],
  ] as const;

  for (const [name, line] of hostile) {
    it(`writes a line with ${name} as the one value, replacing a line`, () => {
      const text = editGuidance(guided, 'notWhen', line);
      assert.deepEqual(guidanceOf(text), {
        chooseWhen: 'An order for a stout',
        notWhen: line,
        bestUsed: 'With the stout named',
      });
      assert.deepEqual(withoutGuidance(text), withoutGuidance(guided));
      assert.equal(text.split('\n').length, guided.split('\n').length);
    });

    it(`writes a line with ${name} as the one value, adding the object`, () => {
      const text = editGuidance(unguided, 'notWhen', line);
      assert.deepEqual(guidanceOf(text), { notWhen: line });
      assert.deepEqual(withoutGuidance(text), withoutGuidance(unguided));
    });

    it(`writes a line with ${name} as the one value, adding a field`, () => {
      const text = editGuidance(partlyGuided, 'notWhen', line);
      assert.deepEqual(guidanceOf(text), { chooseWhen: 'An order for a stout', notWhen: line });
    });
  }

  it('writes the line as the text JSON.stringify gives for it', () => {
    const line = 'A "stout", or a \\ porter';
    const text = editGuidance(guided, 'notWhen', line);
    assert.ok(text.includes(`"notWhen": ${JSON.stringify(line)}`));
  });

  it('adds no member to the recipe from a line that spells one', () => {
    const text = editGuidance(guided, 'bestUsed', 'x", "name": "forged');
    const recipe = parseJsonc(text) as { name: string };
    assert.deepEqual(Object.keys(recipe), Object.keys(parseJsonc(guided) as object));
    assert.equal(recipe.name, 'stout');
  });
});

describe('editGuidance: a line it refuses', () => {
  const refused = (field: GuidanceField, line: string, reason: RegExp): void => {
    assert.throws(() => editGuidance(guided, field, line), reason);
    assert.throws(() => editGuidance(unguided, field, line), reason);
  };

  for (const [name, character] of [
    ['an LF', '\n'],
    ['a CR', '\r'],
    ['a line separator', LINE_SEPARATOR],
    ['a paragraph separator', PARAGRAPH_SEPARATOR],
  ] as const) {
    it(`refuses a line with ${name}, naming the field`, () => {
      refused('notWhen', `An order${character}for a lager`, /guidance\.notWhen.*one line/s);
    });
  }

  it('refuses an empty line, naming the field', () => {
    refused('bestUsed', '', /guidance\.bestUsed/);
  });

  it('accepts a line of 300 characters and refuses one of 301', () => {
    const longest = 'a'.repeat(300);
    assert.equal(guidanceOf(editGuidance(guided, 'chooseWhen', longest)).chooseWhen, longest);
    refused('chooseWhen', 'a'.repeat(301), /guidance\.chooseWhen.*300/s);
  });

  it('counts the length of a line in UTF-16 units', () => {
    const longest = '\u{1F600}'.repeat(150);
    assert.equal(guidanceOf(editGuidance(guided, 'chooseWhen', longest)).chooseWhen, longest);
    refused('chooseWhen', '\u{1F600}'.repeat(151), /guidance\.chooseWhen.*300/s);
  });

  it('refuses a field that is not one of the three, naming it', () => {
    assert.throws(() => editGuidance(guided, 'colour' as GuidanceField, 'dark'), /colour/);
  });
});

describe('editGuidance: a text it refuses', () => {
  it('refuses text that is not JSONC, with the parse error', () => {
    assert.throws(() => editGuidance('{ "name": ', 'notWhen', 'b'), ParseError);
  });

  it('refuses text whose value is not an object', () => {
    assert.throws(() => editGuidance('["guidance"]\n', 'notWhen', 'b'), /object/);
  });

  it('refuses a recipe whose guidance is not an object', () => {
    assert.throws(() => editGuidance('{ "guidance": "a string" }\n', 'notWhen', 'b'), /guidance/);
  });
});
