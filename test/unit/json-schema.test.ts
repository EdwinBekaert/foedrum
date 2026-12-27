import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import { writeJsonSchemas } from '../../src/schemas/json-schema.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const committed = join(import.meta.dirname, '..', '..', 'schemas');

const readAll = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map((name) => [name, readFileSync(join(dir, name), 'utf8')]),
  );

describe('writeJsonSchemas', () => {
  const first = makeTempDir('json-schema');
  const second = makeTempDir('json-schema');
  after(() => {
    first.remove();
    second.remove();
  });
  writeJsonSchemas(first.path);
  writeJsonSchemas(second.path);
  const generated = readAll(first.path);

  it('writes one JSON Schema file per schema', () => {
    assert.deepEqual(Object.keys(generated), [
      'brewer.json',
      'event.json',
      'foedrum.json',
      'house-yeast.json',
      'models.json',
      'mutants.json',
      'out-doc.json',
      'recipe.json',
      'step-outcome.json',
      'test-map.json',
    ]);
  });

  // Editors offer completion for a JSONC file through its "$schema".
  for (const [file, schema] of [
    ['config/foedrum.jsonc', 'foedrum.json'],
    ['config/models.jsonc', 'models.json'],
    ['recipes/tasting-loop.jsonc', 'recipe.json'],
  ] as const) {
    it(`lets ${file} name ${schema} as its $schema`, () => {
      const fixture = join(import.meta.dirname, '..', 'fixtures', ...file.split('/'));
      const { $schema } = parseJsonc(readFileSync(fixture, 'utf8')) as { $schema: string };
      assert.equal(resolve(dirname(fixture), $schema), join(committed, schema));
      const json = JSON.parse(generated[schema] ?? '{}') as {
        properties?: { $schema?: { type?: string } };
      };
      assert.equal(json.properties?.$schema?.type, 'string');
    });
  }

  it('describes the fields of foedrum.jsonc for editor tooltips', () => {
    const json = JSON.parse(generated['foedrum.json'] ?? '{}') as {
      properties?: Record<string, { description?: string }>;
    };
    for (const field of ['permissionCeiling', 'repositories']) {
      assert.ok(json.properties?.[field]?.description, field);
    }
  });

  it("describes the setting of each role and a schedule's after in foedrum.jsonc", () => {
    type Described = Record<string, { description?: string }>;
    const json = JSON.parse(generated['foedrum.json'] ?? '{}') as {
      properties?: Described & { schedules?: { items?: { properties?: Described } } };
    };
    for (const field of [
      'pullRequestRecipe',
      'barkeeperRecipe',
      'evaluationRecipe',
      'sanitizerBrewer',
    ]) {
      assert.ok(json.properties?.[field]?.description, field);
    }
    assert.ok(json.properties?.schedules?.items?.properties?.after?.description, 'after');
  });

  it("describes a repository's afterRules, which a repository may leave out (ADR 1190b)", () => {
    const json = JSON.parse(generated['foedrum.json'] ?? '{}') as {
      properties?: {
        repositories?: {
          additionalProperties?: {
            properties?: Record<string, { description?: string }>;
            required?: string[];
          };
        };
      };
    };
    const repository = json.properties?.repositories?.additionalProperties;
    assert.ok(repository?.properties?.afterRules?.description, 'a description of afterRules');
    assert.ok(!repository?.required?.includes('afterRules'));
  });

  it('describes a recipe step as exactly one kind of step', () => {
    assert.match(generated['recipe.json'] ?? '', /"oneOf"/);
  });

  it('defines a step as exactly one of its ten shapes, and every step list uses it', () => {
    const recipe = JSON.parse(generated['recipe.json'] ?? '{}') as {
      properties?: { steps?: { items?: { $ref?: string } } };
      $defs?: { step?: { oneOf?: unknown[]; anyOf?: unknown[] } };
    };
    assert.equal(recipe.$defs?.step?.oneOf?.length, 10);
    assert.equal(recipe.$defs?.step?.anyOf, undefined);
    assert.equal(recipe.properties?.steps?.items?.$ref, '#/$defs/step');
  });

  it('writes 2020-12 JSON Schemas as LF-terminated JSON', () => {
    for (const [name, text] of Object.entries(generated)) {
      assert.ok(text.endsWith('}\n') && !text.includes('\r'), name);
      const schema = JSON.parse(text) as { $schema?: string };
      assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema', name);
    }
  });

  it('describes the input form, so fields with a default are optional', () => {
    const outDoc = JSON.parse(generated['out-doc.json'] ?? '{}') as {
      oneOf?: { properties: Record<string, unknown>; required: string[] }[];
    };
    const done = outDoc.oneOf?.find((variant) =>
      JSON.stringify(variant.properties.status).includes('"done"'),
    );
    assert.ok(done, 'a variant for status done');
    assert.ok('assumptions' in done.properties);
    assert.deepEqual(done.required.sort(), ['status', 'summary']);
  });

  it('gives the key of effect.applied the shape of a canonical effect key', () => {
    const event = JSON.parse(generated['event.json'] ?? '{}') as {
      oneOf?: { properties?: { type: { const?: string }; key?: { pattern?: string } } }[];
    };
    const applied = event.oneOf?.find(
      (variant) => variant.properties?.type.const === 'effect.applied',
    );
    const pattern = applied?.properties?.key?.pattern;
    assert.ok(pattern, 'a pattern for the key of effect.applied');
    const key = new RegExp(pattern);
    for (const text of [
      '["b1","open-pr",1,"pull_request"]',
      JSON.stringify(['a"b', 'c\\d', 12, 'e\n']),
    ]) {
      assert.match(text, key);
    }
    for (const text of [
      'b1/open-pr/1/pr',
      '["b1","open-pr",0,"pr"]',
      '["b1","open-pr",1]',
      'x["b1","open-pr",1,"pr"]',
    ]) {
      assert.doesNotMatch(text, key);
    }
  });

  it('gives each session id of an event the shape of one path segment', () => {
    type Field = { pattern?: string };
    const event = JSON.parse(generated['event.json'] ?? '{}') as {
      oneOf?: {
        properties?: {
          type: { const?: string };
          sessionId?: Field;
          session?: { properties?: { id?: Field; resumes?: Field } };
        };
      }[];
    };
    const of = (type: string) =>
      event.oneOf?.find((variant) => variant.properties?.type.const === type)?.properties;
    const started = of('step.started')?.session?.properties;
    for (const [where, field] of [
      ['the id of step.started', started?.id],
      ['the resumes of step.started', started?.resumes],
      ['the sessionId of attempt.session', of('attempt.session')?.sessionId],
    ] as const) {
      assert.ok(field?.pattern, `a pattern for ${where}`);
      const id = new RegExp(field.pattern);
      // A pattern holds no flag of its regex, so both cases of a UUID stand in it.
      assert.match('0F8E2C1A-7B3D-4E5F-9A6B-1C2D3E4F5A6B', id, where);
      assert.doesNotMatch('../x', id, where);
    }
  });

  it('is reproducible', () => {
    assert.deepEqual(readAll(second.path), generated);
  });

  it('matches the committed files in schemas/ (run npm run schemas after changing a schema)', () => {
    assert.deepEqual(readAll(committed), generated);
  });
});
