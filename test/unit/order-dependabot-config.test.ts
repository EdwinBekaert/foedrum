// `orderDependabot` (ADR 1880): an optional boolean in a repository's entry of foedrum.jsonc, beside
// `sensitivePaths`, whose description says it is true unless the entry says otherwise. Pure: it
// parses plain data and the JSON Schema the config writes, no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { writeJsonSchemas } from '../../src/schemas/json-schema.ts';
import { breweryConfig, repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const checks = repositoryChecks({ test: 'npm test' });

const config = (repository: Record<string, unknown>) =>
  breweryConfig({
    permissionCeiling: ['Bash(npm *)'],
    repositories: { 'acme/web': repositoryConfig({ checks, ...repository }) },
  });

const accepted = (value: unknown): boolean => BreweryConfig.safeParse(value).success;

describe('BreweryConfig: orderDependabot (ADR 1880)', () => {
  it('takes a boolean in a repository, kept as written, and refuses anything else', () => {
    for (const orderDependabot of [true, false]) {
      const parsed = BreweryConfig.safeParse(config({ orderDependabot }));
      assert.equal(parsed.success, true, String(orderDependabot));
      const repository: Record<string, unknown> | undefined = parsed.data?.repositories['acme/web'];
      assert.equal(repository?.orderDependabot, orderDependabot);
    }
    for (const orderDependabot of ['false', 'yes', 0, 1, null, [], {}]) {
      assert.equal(accepted(config({ orderDependabot })), false, JSON.stringify(orderDependabot));
    }
  });

  it('names its own repository only: the Brewery level takes no orderDependabot', () => {
    assert.equal(accepted(config({ orderDependabot: false })), true);
    assert.equal(accepted({ ...config({}), orderDependabot: false }), false);
  });

  describe('in the JSON Schema of foedrum.jsonc', () => {
    const dir = makeTempDir('order-dependabot-schema');
    after(() => dir.remove());
    writeJsonSchemas(dir.path);
    const schema = JSON.parse(readFileSync(join(dir.path, 'foedrum.json'), 'utf8')) as {
      properties?: {
        repositories?: {
          additionalProperties?: {
            properties?: Record<string, { type?: string; description?: string }>;
            required?: string[];
          };
        };
      };
    };
    const repository = schema.properties?.repositories?.additionalProperties;

    it('is an optional boolean of a repository, described with its default, in the style of keepAwake', () => {
      assert.equal(repository?.properties?.orderDependabot?.type, 'boolean');
      assert.match(repository?.properties?.orderDependabot?.description ?? '', /default true/);
      assert.ok(!repository?.required?.includes('orderDependabot'));
    });
  });
});
