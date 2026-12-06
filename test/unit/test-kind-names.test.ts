// The name of a test kind (#1175, ADR 0430), as the test map lists it and checks.kinds of
// foedrum.jsonc gives it a command: one name form for both, so each finds the other.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { TestMap } from '../../src/schemas/test-map.ts';
import { breweryConfig, repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';

const mapWith = (kind: string) => ({
  derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
  modules: [
    {
      name: 'api',
      code: ['src/**'],
      tests: { paths: ['test/unit/**'] },
      testReport: { format: 'tap', path: 'tap.txt' },
      coverage: 'none',
      kinds: [
        {
          kind,
          paths: ['test/integration/**/*.test.ts'],
          coverage: { format: 'lcov', path: '.foedrum/tmp/kind.lcov' },
        },
      ],
    },
  ],
});

const configWith = (kind: string) =>
  breweryConfig({
    repositories: {
      'acme/web': repositoryConfig({
        checks: repositoryChecks({ test: 'npm test', kinds: { [kind]: 'node --test {files}' } }),
      }),
    },
  });

const goodNames = ['integration', 'e2e', 'E2E', '3d', 'slow.net', 'slow_net', 'slow-net'];
const badNames = ['.it', '-it', '_it', 'in tegration', 'it\nx', 'it/x', ''];

describe('the name of a test kind (#1175)', () => {
  it('is accepted by the test map and by checks.kinds when it starts with a letter or a digit and goes on with letters, digits, dots, underscores or dashes', () => {
    for (const name of goodNames) {
      assert.equal(TestMap.safeParse(mapWith(name)).success, true, name);
      assert.equal(BreweryConfig.safeParse(configWith(name)).success, true, name);
    }
  });

  it('is refused in the test map when it starts with a dot, a dash or an underscore, holds a space, a line break or a slash, or is empty, pointing at the kind', () => {
    for (const name of badNames) {
      const result = TestMap.safeParse(mapWith(name));
      assert.equal(result.success, false, JSON.stringify(name));
      assert.deepEqual(
        result.error?.issues.map(({ path }) => path),
        [['modules', 0, 'kinds', 0, 'kind']],
        JSON.stringify(name),
      );
    }
  });

  it('is refused in checks.kinds when it starts with a dot, a dash or an underscore, holds a space, a line break or a slash, or is empty', () => {
    for (const name of badNames) {
      const result = BreweryConfig.safeParse(configWith(name));
      assert.equal(result.success, false, JSON.stringify(name));
      assert.ok(
        result.error?.issues.every(
          ({ path }) => path.slice(0, 4).join('/') === 'repositories/acme/web/checks/kinds',
        ),
        JSON.stringify(result.error?.issues),
      );
    }
  });
});
