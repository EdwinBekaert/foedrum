// A repository's afterRules reaches serve's setup from foedrum.jsonc, where the learning action reads
// it (ADR 1190b, ADR 1190f).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

const repositoriesOf = (web: Record<string, unknown>) => {
  const result = serveSetup(
    serveInputs({ files: { ...serveInputs().files, config: config({}, web) } }),
  );
  assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  return result.kind === 'ready' ? result.setup.repositories : assert.fail();
};

describe("serveSetup: a repository's afterRules", () => {
  it('reaches the repository of the setup', () => {
    const afterRules = { command: 'npm run rules:write', timeout: '5m' };
    assert.deepStrictEqual(repositoriesOf({ afterRules })[0]?.afterRules, afterRules);
  });

  it('is absent from a repository that names none', () => {
    assert.equal('afterRules' in (repositoriesOf({})[0] ?? {}), false);
  });
});
