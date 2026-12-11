// A repository names the step of its CI jobs that runs its tests, `checks.ciTestStep` in foedrum.jsonc
// (#1758, amends ADR 0530): the schema takes it, and serve's setup carries it to the repository.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig, repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';

/** The name `acme/web` gives its CI test step in a parsed foedrum.jsonc, whatever the schema's type says of it. */
const ciTestStepOf = (parsedConfig: BreweryConfig | undefined): string | undefined =>
  (parsedConfig?.repositories['acme/web']?.checks as { ciTestStep?: string } | undefined)
    ?.ciTestStep;

const parsed = (ciTestStep: unknown) =>
  BreweryConfig.safeParse(
    breweryConfig({
      repositories: {
        'acme/web': repositoryConfig({
          checks: repositoryChecks({ test: 'npm test', ciTestStep }),
        }),
      },
    }),
  );

describe('checks.ciTestStep of a repository (#1758)', () => {
  it('names the step of the CI jobs that runs the tests, and the schema keeps it', () => {
    const result = parsed('Test');
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
    assert.equal(ciTestStepOf(result.data), 'Test');
  });

  /** Whether foedrum.jsonc is refused at the key `ciTestStep` itself, not for a key it does not know. */
  const refusedAtKey = (ciTestStep: unknown): boolean => {
    const result = parsed(ciTestStep);
    return !result.success && result.error.issues.some(({ path }) => path.at(-1) === 'ciTestStep');
  };

  it('refuses a name that is empty or only white space', () => {
    assert.equal(refusedAtKey(''), true);
    assert.equal(refusedAtKey('   '), true);
  });

  it('refuses a name that is no text', () => {
    assert.equal(refusedAtKey(3), true);
  });

  it('is left out by a repository that names none: regression test', () => {
    const result = BreweryConfig.safeParse(breweryConfig());
    assert.equal(result.success, true);
    assert.equal(ciTestStepOf(result.data), undefined);
  });

  describe("in serve's setup", () => {
    const setupWith = (web: Record<string, unknown>) => {
      const inputs = serveInputs();
      const result = serveSetup(
        serveInputs({ files: { ...inputs.files, config: config({}, web), local: local() } }),
      );
      assert.equal(
        result.kind,
        'ready',
        result.kind === 'refused' ? result.problems.join('\n') : '',
      );
      return result.kind === 'ready' ? result.setup : assert.fail();
    };

    it('carries the name to the repository', () => {
      const setup = setupWith({
        checks: repositoryChecks({ test: 'npm test', ciTestStep: 'Test' }),
      });
      assert.equal(setup.repositories.find(({ repo }) => repo === 'acme/web')?.ciTestStep, 'Test');
    });

    it('gives a repository that names none no step: regression test', () => {
      const setup = setupWith({});
      assert.equal(
        setup.repositories.find(({ repo }) => repo === 'acme/web')?.ciTestStep,
        undefined,
      );
    });
  });
});
