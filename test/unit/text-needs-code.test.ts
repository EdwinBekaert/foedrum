// Which changed text needs the code of the same change: a brewer or recipe file the change adds,
// a brewer file that declares an input the base's brewer schema refuses, and a recipe file with a
// top-level field the base's recipe schema does not list can merge only with the change that adds
// the file or makes the schema accept it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FileAt } from '../../src/engine/look-before-merging.ts';
import { textNeedingCode } from '../../src/engine/text-needs-code.ts';
import { recipeText } from '../helpers/brewery-files.ts';

const SINCE = 'a'.repeat(40);
const COMMIT = 'b'.repeat(40);
const SCHEMA = 'schemas/brewer.json';
const RECIPE_SCHEMA = 'schemas/recipe.json';

const schemaWith = (pattern: string): string =>
  JSON.stringify({
    oneOf: [{ properties: { inputs: { items: { properties: { from: { pattern } } } } } }],
  });
/** What the base's schema accepts: `order`, `plan` and a step. */
const BASE = schemaWith('^(?:order|plan|step:(.+))$');

/** A recipe schema as the base has it: the top-level fields it lists, and no other. */
const recipeSchemaWith = (...fields: string[]): string =>
  JSON.stringify({
    type: 'object',
    properties: Object.fromEntries(fields.map((field) => [field, { type: 'string' }])),
    additionalProperties: false,
  });
const RECIPE_FIELDS = ['$schema', 'name', 'type', 'description', 'guidance', 'steps'];
/** What the base's recipe schema lists: every field a recipe has but `guest`. */
const RECIPE_BASE = recipeSchemaWith(...RECIPE_FIELDS);
/** The recipe schema of the change: the base's and `guest`. */
const RECIPE_TIP = recipeSchemaWith(...RECIPE_FIELDS, 'guest');

const brewer = (...from: string[]): string =>
  `---\n${JSON.stringify({ inputs: from.map((each, at) => ({ name: `input${at}`, from: each })) })}\n---\n# Brewer\n`;

const STEPS = [{ brewer: 'taster' }];
const recipe = (fields: Record<string, unknown> = {}): string =>
  recipeText('guest-tasting', STEPS, fields);

type Options = {
  /** The paths the change adds: absent at the base. Every other path of the tip is there too. */
  added?: readonly string[];
  /** Files only the base has: the ones the change deletes. */
  before?: Record<string, FileAt>;
  recipeSchema?: FileAt | 'missing';
};

/**
 * The files at the tip, and the schemas at the base; every read is recorded. A file of the tip the
 * change does not add is at the base too, with the same text.
 */
const repository = (
  tip: Record<string, FileAt>,
  base: FileAt | 'missing' = { text: BASE },
  { added = [], before = {}, recipeSchema = { text: RECIPE_BASE } }: Options = {},
) => {
  const reads: string[] = [];
  const fileAt = async (at: string, path: string): Promise<FileAt> => {
    reads.push(`${at === SINCE ? 'base' : 'tip'}:${path}`);
    if (at !== SINCE) return tip[path];
    if (path === SCHEMA) return base === 'missing' ? undefined : base;
    if (path === RECIPE_SCHEMA) return recipeSchema === 'missing' ? undefined : recipeSchema;
    return added.includes(path) ? undefined : { ...tip, ...before }[path];
  };
  return { fileAt, reads };
};

const A = 'defaults/brewers/a.md';
const B = 'defaults/brewers/b.md';
const R = 'defaults/recipes/guest-tasting.jsonc';
const R2 = 'defaults/recipes/other.jsonc';

describe('textNeedingCode', () => {
  it('names a brewer file whose input the base refuses, and not one whose inputs it accepts', async () => {
    const { fileAt } = repository({
      [A]: { text: brewer('order', 'step:plan') },
      [B]: { text: brewer('order', 'earlier-findings') },
    });
    assert.deepEqual(await textNeedingCode([A, B], SINCE, COMMIT, fileAt), [B]);
  });

  it('keeps the order of the files, whichever ones need the code', async () => {
    const { fileAt } = repository({
      [A]: { text: brewer('changed-files') },
      [B]: { text: brewer('order') },
      'defaults/brewers/c.md': { text: brewer('earlier-findings') },
    });
    const files = [A, B, 'defaults/brewers/c.md'];
    assert.deepEqual(await textNeedingCode(files, SINCE, COMMIT, fileAt), [
      A,
      'defaults/brewers/c.md',
    ]);
  });

  it('reads the pattern whole: a name that only starts like an accepted one is refused', async () => {
    const { fileAt } = repository({ [A]: { text: brewer('plan-entry') } });
    assert.deepEqual(await textNeedingCode([A], SINCE, COMMIT, fileAt), [A]);
  });

  it('reads nothing when no changed file is a brewer file', async () => {
    const { fileAt, reads } = repository({});
    const files = ['defaults/lenses/diff/correctness.md', 'defaults/brewers/deep/x.md', 'src/a.ts'];
    assert.deepEqual(await textNeedingCode(files, SINCE, COMMIT, fileAt), []);
    assert.deepEqual(reads, []);
  });

  it('names nothing for a brewer file with no inputs, a deleted one or one it cannot read', async () => {
    const { fileAt } = repository(
      {
        [A]: { text: `---\n{ "name": "a" }\n---\n` },
        [B]: { unread: 'too large' },
      },
      { text: BASE },
      { before: { 'defaults/brewers/gone.md': { text: brewer('earlier-findings') } } },
    );
    const files = [A, B, 'defaults/brewers/gone.md'];
    assert.deepEqual(await textNeedingCode(files, SINCE, COMMIT, fileAt), []);
  });

  it('names nothing for a brewer file whose frontmatter it cannot parse', async () => {
    const { fileAt } = repository({ [A]: { text: 'no frontmatter at all' } });
    assert.deepEqual(await textNeedingCode([A], SINCE, COMMIT, fileAt), []);
  });

  for (const [name, base] of [
    ['has no brewer schema', 'missing'],
    ['has a brewer schema it cannot read', { unread: 'too large' }],
    ['has a brewer schema that is no JSON', { text: 'not json' }],
    ['has a brewer schema with no pattern for the sources', { text: '{"oneOf":[{}]}' }],
  ] as const) {
    it(`names nothing when the base ${name}: it says nothing of a file it cannot compare with`, async () => {
      const { fileAt } = repository({ [A]: { text: brewer('earlier-findings') } }, base);
      assert.deepEqual(await textNeedingCode([A], SINCE, COMMIT, fileAt), []);
    });
  }
});

describe('textNeedingCode: a file the change adds', () => {
  it('a brewer file added by its change needs the code of its change', async () => {
    const { fileAt } = repository({ [A]: { text: brewer('order', 'plan') } }, undefined, {
      added: [A],
    });
    assert.deepEqual(await textNeedingCode([A], SINCE, COMMIT, fileAt), [A]);
  });

  it('a recipe added by its change needs the code of its change', async () => {
    // Every field it has is one the base's recipe schema lists.
    const { fileAt } = repository({ [R]: { text: recipe() } }, undefined, { added: [R] });
    assert.deepEqual(await textNeedingCode([R], SINCE, COMMIT, fileAt), [R]);
  });

  it('a new recipe whose field the base’s recipe schema lacks needs the code of its change', async () => {
    // #375: no recipe file at the base, and no `guest` in its recipe schema.
    const { fileAt } = repository(
      { [R]: { text: recipe({ guest: true }) }, [RECIPE_SCHEMA]: { text: RECIPE_TIP } },
      undefined,
      { added: [R] },
    );
    assert.deepEqual(await textNeedingCode([R], SINCE, COMMIT, fileAt), [R]);
  });

  it('names a file the change adds beside a file that already existed, in the order of the files', async () => {
    const { fileAt } = repository(
      {
        [A]: { text: brewer('order') },
        [R]: { text: recipe() },
        [B]: { text: brewer('plan') },
        [R2]: { text: recipe() },
      },
      undefined,
      { added: [R, B] },
    );
    assert.deepEqual(await textNeedingCode([A, R, B, R2], SINCE, COMMIT, fileAt), [R, B]);
  });

  it('names a recipe the change adds when the base has no recipe schema to compare it with', async () => {
    // Absence at the base needs no schema: it is the other way a file needs its change.
    const { fileAt } = repository({ [R]: { text: recipe() } }, undefined, {
      added: [R],
      recipeSchema: 'missing',
    });
    assert.deepEqual(await textNeedingCode([R], SINCE, COMMIT, fileAt), [R]);
  });

  it('names a brewer the change adds when the base has no brewer schema to compare it with', async () => {
    const { fileAt } = repository({ [A]: { text: brewer('order') } }, 'missing', { added: [A] });
    assert.deepEqual(await textNeedingCode([A], SINCE, COMMIT, fileAt), [A]);
  });
});

describe('textNeedingCode: a file the change adds that its tip cannot give', () => {
  // The file is absent at the base, which alone would name it: what the tip holds of it decides.
  it('names no added recipe whose tip text it cannot read', async () => {
    const { fileAt } = repository({ [R]: { unread: 'too large' } }, undefined, { added: [R] });
    assert.deepEqual(await textNeedingCode([R], SINCE, COMMIT, fileAt), []);
  });

  it('names no added recipe whose tip text it cannot parse', async () => {
    const { fileAt } = repository({ [R]: { text: '{ "guest": true,' } }, undefined, {
      added: [R],
    });
    assert.deepEqual(await textNeedingCode([R], SINCE, COMMIT, fileAt), []);
  });

  it('names no added brewer file whose tip text it cannot read', async () => {
    const { fileAt } = repository({ [A]: { unread: 'too large' } }, undefined, { added: [A] });
    assert.deepEqual(await textNeedingCode([A], SINCE, COMMIT, fileAt), []);
  });

  it('names no added brewer file whose frontmatter it cannot parse', async () => {
    const { fileAt } = repository({ [A]: { text: 'no frontmatter at all' } }, undefined, {
      added: [A],
    });
    assert.deepEqual(await textNeedingCode([A], SINCE, COMMIT, fileAt), []);
  });

  it('names no added file the tip lacks, and still names the one it holds beside it', async () => {
    const { fileAt } = repository({ [B]: { text: brewer('order') } }, undefined, {
      added: [R, B],
    });
    assert.deepEqual(await textNeedingCode([R, B], SINCE, COMMIT, fileAt), [B]);
  });
});

describe('textNeedingCode: a recipe file the base had', () => {
  it('a recipe whose top-level field the base’s recipe schema lacks needs the code of its change', async () => {
    // The base's schema is read at the base: the tip's lists `guest`, and must not decide.
    const { fileAt, reads } = repository({
      [R]: { text: recipe({ guest: true }) },
      [RECIPE_SCHEMA]: { text: RECIPE_TIP },
    });
    assert.deepEqual(await textNeedingCode([R], SINCE, COMMIT, fileAt), [R]);
    assert.ok(reads.includes(`base:${RECIPE_SCHEMA}`), reads.join(', '));
  });

  it('names the recipe files whose field the base lacks, and not the others, in the order of the files', async () => {
    const { fileAt } = repository({
      [R]: { text: recipe({ guest: true }) },
      [R2]: { text: recipe() },
      'defaults/recipes/third.jsonc': { text: recipe({ concurrency: 2 }) },
    });
    const files = [R, R2, 'defaults/recipes/third.jsonc'];
    assert.deepEqual(await textNeedingCode(files, SINCE, COMMIT, fileAt), [
      R,
      'defaults/recipes/third.jsonc',
    ]);
  });

  it('names a recipe with a comment header for its field `guest` alone, not for the `$schema` the base lists', async () => {
    const withSchema = recipe({ $schema: '../../schemas/recipe.json', guest: true });
    const { fileAt } = repository({ [R]: { text: withSchema } });
    assert.deepEqual(await textNeedingCode([R], SINCE, COMMIT, fileAt), [R]);
  });

  it('names a recipe and a brewer file whose own schemas refuse them, each by its own schema', async () => {
    const { fileAt } = repository({
      [A]: { text: brewer('earlier-findings') },
      [R]: { text: recipe({ guest: true }) },
    });
    assert.deepEqual(await textNeedingCode([A, R], SINCE, COMMIT, fileAt), [A, R]);
  });
});

describe('textNeedingCode: regression tests for text that needs nothing of its change', () => {
  it('a recipe the base had, whose fields the base accepts, is not needing', async () => {
    const withSchema = recipe({ $schema: '../../schemas/recipe.json' });
    const { fileAt } = repository({ [R]: { text: withSchema }, [R2]: { text: recipe() } });
    assert.deepEqual(await textNeedingCode([R, R2], SINCE, COMMIT, fileAt), []);
  });

  it('a recipe the base had is not needing for a field of a step the base lacks: only the top level counts', async () => {
    const stepped = recipeText('guest-tasting', [{ brewer: 'taster', brandNew: true }]);
    const { fileAt } = repository({ [R]: { text: stepped } });
    assert.deepEqual(await textNeedingCode([R], SINCE, COMMIT, fileAt), []);
  });

  it('reads nothing when no changed file is a brewer or recipe file', async () => {
    const { fileAt, reads } = repository({});
    const files = [
      'defaults/recipes/deep/x.jsonc',
      'defaults/recipes/a.json',
      'defaults/recipes/a.md',
      'defaults/models.jsonc',
      'schemas/recipe.json',
    ];
    assert.deepEqual(await textNeedingCode(files, SINCE, COMMIT, fileAt), []);
    assert.deepEqual(reads, []);
  });

  it('names nothing for a recipe it cannot read, one it cannot parse, or one the change deletes', async () => {
    const { fileAt } = repository(
      {
        [R]: { unread: 'too large' },
        [R2]: { text: '{ "guest": true,' },
      },
      { text: BASE },
      { before: { 'defaults/recipes/gone.jsonc': { text: recipe({ guest: true }) } } },
    );
    const files = [R, R2, 'defaults/recipes/gone.jsonc'];
    assert.deepEqual(await textNeedingCode(files, SINCE, COMMIT, fileAt), []);
  });

  for (const [name, recipeSchema] of [
    ['has no recipe schema', 'missing'],
    ['has a recipe schema it cannot read', { unread: 'too large' }],
    ['has a recipe schema that is no JSON', { text: 'not json' }],
    ['has a recipe schema that lists no fields', { text: '{"type":"object"}' }],
  ] as const) {
    it(`names no recipe the base had when the base ${name}: it says nothing of a file it cannot compare with`, async () => {
      const { fileAt } = repository({ [R]: { text: recipe({ guest: true }) } }, undefined, {
        recipeSchema,
      });
      assert.deepEqual(await textNeedingCode([R], SINCE, COMMIT, fileAt), []);
    });
  }
});
